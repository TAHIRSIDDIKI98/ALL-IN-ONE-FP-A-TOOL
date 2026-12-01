import Decimal from 'decimal.js';
import {
  add,
  allocate,
  div,
  money,
  mul,
  round,
  serialize,
  sub,
  ZeroAllocationWeightsError,
  type AllocationBucket,
} from '../money/index.js';

export type DimensionType = 'project' | 'customer' | 'product';
export type AllocationMethod =
  | 'revenue_share'
  | 'headcount_share'
  | 'equal_weight'
  | 'fixed_pct';

export interface DimensionSliceInput {
  readonly dimensionValue: string;
  readonly revenue: string;
  readonly directCost: string;
  readonly headcountWeight?: string | undefined;
  readonly fixedPctWeight?: string | undefined;
}

export interface ResolvedAllocationRuleInput {
  readonly ruleKey: string;
  readonly dimensionType: DimensionType;
  readonly sourceAccountPattern: string;
  readonly allocationMethod: AllocationMethod;
  readonly poolAmount: string;
  readonly active?: boolean | undefined;
}

export interface DimensionProfitabilityRow {
  readonly dimensionValue: string;
  readonly revenue: string;
  readonly directCost: string;
  readonly grossContribution: string;
  readonly grossMarginPct: string | null;
  readonly grossMarginDisplay: string;
  readonly allocatedOverhead: string;
  readonly allocatedByRule: Readonly<Record<string, string>>;
  readonly netContribution: string;
  readonly netMarginPct: string | null;
  readonly netMarginDisplay: string;
  readonly rank: number;
}

export interface ProfitabilityPoolTieOut {
  readonly ruleKey: string;
  readonly sourceAccountPattern: string;
  readonly allocationMethod: AllocationMethod;
  readonly poolAmount: string;
  readonly allocatedTotal: string;
  readonly tieOutDelta: string;
  readonly tieOutValid: boolean;
}

export interface ProfitabilityReport {
  readonly dimensionType: DimensionType;
  readonly currencyScale: 0 | 2 | 3;
  readonly totalRevenue: string;
  readonly totalDirectCost: string;
  readonly totalGrossContribution: string;
  readonly totalPoolAmount: string;
  readonly totalAllocatedOverhead: string;
  readonly totalNetContribution: string;
  readonly allocationTieOutDelta: string;
  readonly tieOutValid: boolean;
  readonly glOverheadPoolTotal: string | null;
  readonly unallocatedGlOverhead: string | null;
  readonly poolBreakdowns: readonly ProfitabilityPoolTieOut[];
  readonly rows: readonly DimensionProfitabilityRow[];
}

export class ProfitabilityCoreError extends Error {
  readonly code: 'ALLOCATION_ZERO_WEIGHTS' | 'VALIDATION_FAILED';
  readonly status: number;

  constructor(
    code: 'ALLOCATION_ZERO_WEIGHTS' | 'VALIDATION_FAILED',
    message: string,
    status = 422,
  ) {
    super(message);
    this.code = code;
    this.status = status;
    Object.setPrototypeOf(this, ProfitabilityCoreError.prototype);
  }
}

export function matchAccountToPattern(
  accountCode: string,
  statementLineKey: string,
  pattern: string,
): boolean {
  const cleanPattern = pattern.trim();
  if (!cleanPattern) return false;
  if (cleanPattern === '*') return true;
  if (cleanPattern.endsWith('*')) {
    const prefix = cleanPattern.slice(0, -1);
    return accountCode.startsWith(prefix) || statementLineKey.startsWith(prefix);
  }
  return accountCode === cleanPattern || statementLineKey === cleanPattern;
}

function formatScaled(value: Decimal, scale: 0 | 2 | 3): string {
  return serialize(round(value, scale, 'HALF_UP'), scale);
}

function validateCurrencyScale(scale: number): 0 | 2 | 3 {
  if (scale !== 0 && scale !== 2 && scale !== 3) {
    throw new ProfitabilityCoreError(
      'VALIDATION_FAILED',
      `Unsupported currencyScale: ${String(scale)} (expected 0, 2, or 3).`,
    );
  }
  return scale;
}

function formatMarginPct(
  numerator: Decimal,
  revenue: Decimal,
): { readonly pct: string | null; readonly display: string } {
  if (revenue.lte(0)) {
    return { pct: null, display: 'n/m' };
  }
  const ratio = div(mul(numerator, '100'), revenue, 2, 'HALF_UP');
  if (ratio === null) {
    return { pct: null, display: 'n/m' };
  }
  const text = serialize(ratio, 2);
  return { pct: text, display: `${text}%` };
}

function resolveSliceWeight(
  slice: DimensionSliceInput,
  method: AllocationMethod,
): Decimal {
  switch (method) {
    case 'revenue_share': {
      const rev = money(slice.revenue);
      return rev.isNegative() ? new Decimal(0) : rev;
    }
    case 'headcount_share': {
      const w = slice.headcountWeight !== undefined ? money(slice.headcountWeight) : new Decimal(0);
      if (w.isNegative()) {
        throw new ProfitabilityCoreError(
          'VALIDATION_FAILED',
          `Headcount weight cannot be negative for "${slice.dimensionValue}".`,
        );
      }
      return w;
    }
    case 'fixed_pct': {
      const w = slice.fixedPctWeight !== undefined ? money(slice.fixedPctWeight) : new Decimal(0);
      if (w.isNegative()) {
        throw new ProfitabilityCoreError(
          'VALIDATION_FAILED',
          `Fixed allocation weight cannot be negative for "${slice.dimensionValue}".`,
        );
      }
      return w;
    }
    case 'equal_weight':
      return new Decimal(1);
  }
}

export function evaluateDimensionalProfitability(params: {
  readonly dimensionType: DimensionType;
  readonly currencyScale: 0 | 2 | 3;
  readonly slices: readonly DimensionSliceInput[];
  readonly rules: readonly ResolvedAllocationRuleInput[];
  readonly glOverheadPoolTotal?: string | null | undefined;
}): ProfitabilityReport {
  const scale = validateCurrencyScale(params.currencyScale);

  const seenSlices = new Set<string>();
  const normalizedSlices = params.slices.map((s) => {
    const dimVal = s.dimensionValue.trim();
    if (!dimVal) {
      throw new ProfitabilityCoreError('VALIDATION_FAILED', 'Slice dimensionValue cannot be empty.');
    }
    if (seenSlices.has(dimVal)) {
      throw new ProfitabilityCoreError(
        'VALIDATION_FAILED',
        `Duplicate dimension slice "${dimVal}".`,
      );
    }
    seenSlices.add(dimVal);

    let revDec: Decimal;
    let directDec: Decimal;
    try {
      revDec = round(money(s.revenue), scale, 'HALF_UP');
      directDec = round(money(s.directCost), scale, 'HALF_UP');
    } catch (err) {
      throw new ProfitabilityCoreError(
        'VALIDATION_FAILED',
        err instanceof Error ? err.message : 'Invalid slice decimal value.',
      );
    }
    if (directDec.isNegative()) {
      throw new ProfitabilityCoreError(
        'VALIDATION_FAILED',
        `Direct cost cannot be negative for "${dimVal}".`,
      );
    }
    return {
      raw: s,
      dimensionValue: dimVal,
      revenue: revDec,
      directCost: directDec,
    };
  });

  const activeRules = params.rules.filter(
    (r) => r.active !== false && r.dimensionType === params.dimensionType,
  );
  const seenRuleKeys = new Set<string>();
  for (const r of activeRules) {
    const rk = r.ruleKey.trim();
    if (!rk) {
      throw new ProfitabilityCoreError('VALIDATION_FAILED', 'Rule key cannot be empty.');
    }
    if (seenRuleKeys.has(rk)) {
      throw new ProfitabilityCoreError('VALIDATION_FAILED', `Duplicate active rule key "${rk}".`);
    }
    seenRuleKeys.add(rk);
  }

  const perSliceByRule: Map<string, Record<string, Decimal>> = new Map();
  for (const s of normalizedSlices) {
    perSliceByRule.set(s.dimensionValue, {});
  }

  const poolBreakdowns: ProfitabilityPoolTieOut[] = [];
  let sumPools = new Decimal(0);
  let sumAllocated = new Decimal(0);

  for (const rule of activeRules) {
    const rk = rule.ruleKey.trim();
    let poolRounded: Decimal;
    try {
      poolRounded = round(money(rule.poolAmount), scale, 'HALF_UP');
    } catch (err) {
      throw new ProfitabilityCoreError(
        'VALIDATION_FAILED',
        err instanceof Error ? err.message : `Invalid pool amount on rule "${rk}".`,
      );
    }

    const buckets: AllocationBucket[] = normalizedSlices.map((s) => ({
      key: s.dimensionValue,
      weight: resolveSliceWeight(s.raw, rule.allocationMethod),
    }));

    let shares;
    try {
      shares = allocate(poolRounded, buckets, scale);
    } catch (err) {
      if (err instanceof ZeroAllocationWeightsError) {
        throw new ProfitabilityCoreError('ALLOCATION_ZERO_WEIGHTS', err.message, 422);
      }
      throw new ProfitabilityCoreError(
        'VALIDATION_FAILED',
        err instanceof Error ? err.message : `Allocation failed on rule "${rk}".`,
      );
    }

    let ruleAllocated = new Decimal(0);
    for (const share of shares) {
      ruleAllocated = add(ruleAllocated, share.amount);
      const mapEntry = perSliceByRule.get(share.key);
      if (mapEntry) {
        mapEntry[rk] = share.amount;
      }
    }

    const ruleDelta = sub(poolRounded, ruleAllocated);
    sumPools = add(sumPools, poolRounded);
    sumAllocated = add(sumAllocated, ruleAllocated);

    poolBreakdowns.push({
      ruleKey: rk,
      sourceAccountPattern: rule.sourceAccountPattern.trim(),
      allocationMethod: rule.allocationMethod,
      poolAmount: formatScaled(poolRounded, scale),
      allocatedTotal: formatScaled(ruleAllocated, scale),
      tieOutDelta: formatScaled(ruleDelta, scale),
      tieOutValid: ruleDelta.isZero(),
    });
  }

  let totalRevenue = new Decimal(0);
  let totalDirectCost = new Decimal(0);
  let totalGrossContribution = new Decimal(0);
  let totalNetContribution = new Decimal(0);

  const unsortedRows = normalizedSlices.map((s) => {
    const grossContribution = sub(s.revenue, s.directCost);
    const ruleMap = perSliceByRule.get(s.dimensionValue) ?? {};
    let sliceOverhead = new Decimal(0);
    const allocatedByRule: Record<string, string> = {};
    for (const [rk, amt] of Object.entries(ruleMap)) {
      sliceOverhead = add(sliceOverhead, amt);
      allocatedByRule[rk] = formatScaled(amt, scale);
    }
    const netContribution = sub(grossContribution, sliceOverhead);

    totalRevenue = add(totalRevenue, s.revenue);
    totalDirectCost = add(totalDirectCost, s.directCost);
    totalGrossContribution = add(totalGrossContribution, grossContribution);
    totalNetContribution = add(totalNetContribution, netContribution);

    const grossMargin = formatMarginPct(grossContribution, s.revenue);
    const netMargin = formatMarginPct(netContribution, s.revenue);

    return {
      dimensionValue: s.dimensionValue,
      revenue: formatScaled(s.revenue, scale),
      directCost: formatScaled(s.directCost, scale),
      grossContribution: formatScaled(grossContribution, scale),
      grossMarginPct: grossMargin.pct,
      grossMarginDisplay: grossMargin.display,
      allocatedOverhead: formatScaled(sliceOverhead, scale),
      allocatedByRule,
      netContribution: formatScaled(netContribution, scale),
      netMarginPct: netMargin.pct,
      netMarginDisplay: netMargin.display,
      _sortNet: netContribution,
    };
  });

  unsortedRows.sort((a, b) => {
    const cmp = b._sortNet.cmp(a._sortNet);
    if (cmp !== 0) return cmp;
    return a.dimensionValue.localeCompare(b.dimensionValue);
  });

  let rankSeq = new Decimal(0);
  const rows: DimensionProfitabilityRow[] = unsortedRows.map((row) => {
    rankSeq = add(rankSeq, new Decimal(1));
    const { _sortNet: _ignored, ...clean } = row;
    return {
      ...clean,
      rank: Number.parseInt(rankSeq.toFixed(0), 10),
    };
  });

  const tieOutDelta = sub(sumPools, sumAllocated);
  const glPool =
    params.glOverheadPoolTotal !== undefined && params.glOverheadPoolTotal !== null
      ? round(money(params.glOverheadPoolTotal), scale, 'HALF_UP')
      : null;
  const unallocatedGl = glPool !== null ? sub(glPool, sumAllocated) : null;

  return {
    dimensionType: params.dimensionType,
    currencyScale: scale,
    totalRevenue: formatScaled(totalRevenue, scale),
    totalDirectCost: formatScaled(totalDirectCost, scale),
    totalGrossContribution: formatScaled(totalGrossContribution, scale),
    totalPoolAmount: formatScaled(sumPools, scale),
    totalAllocatedOverhead: formatScaled(sumAllocated, scale),
    totalNetContribution: formatScaled(totalNetContribution, scale),
    allocationTieOutDelta: formatScaled(tieOutDelta, scale),
    tieOutValid: tieOutDelta.isZero(),
    glOverheadPoolTotal: glPool !== null ? formatScaled(glPool, scale) : null,
    unallocatedGlOverhead: unallocatedGl !== null ? formatScaled(unallocatedGl, scale) : null,
    poolBreakdowns,
    rows,
  };
}
