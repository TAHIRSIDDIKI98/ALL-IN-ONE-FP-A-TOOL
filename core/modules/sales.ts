import Decimal from 'decimal.js';
import { add, div, money, mul, round, serialize } from '../money/index.js';
import type { FixedDriverDefinition } from '../planning/index.js';
export interface CommissionTierInput {
  readonly id?: string | undefined;
  readonly tierCode: string;
  readonly minAttainmentPct: string;
  readonly maxAttainmentPct: string | null;
  readonly commissionRate: string;
}

export interface SalesQuotaInput {
  readonly id?: string | undefined;
  readonly companyId?: string | undefined;
  readonly repCode: string;
  readonly repName: string;
  readonly segment: string;
  readonly entityCode: string;
  readonly startPeriodCode: string;
  readonly rampMonths: number;
  readonly monthlyQuota: string;
  readonly attainmentRatio: string;
  readonly bookingsByPeriod?: Readonly<Record<string, string>> | undefined;
  readonly revenueAccountCode: string;
  readonly commissionAccountCode: string;
}

export interface RepPeriodProjection {
  readonly repCode: string;
  readonly repName: string;
  readonly periodCode: string;
  readonly rampFactor: string;
  readonly effectiveQuota: string;
  readonly projectedBookings: string;
  readonly attainmentPct: string | null;
  readonly attainmentDisplay: string;
  readonly commissionAccrual: string;
}

export interface SalesPlanComputation {
  readonly periods: readonly string[];
  readonly currencyScale: 0 | 2 | 3;
  readonly totalEffectiveQuota: string;
  readonly totalProjectedBookings: string;
  readonly totalCommissionAccrual: string;
  readonly blendedAttainmentPct: string | null;
  readonly blendedAttainmentDisplay: string;
  readonly totalsByPeriod: Readonly<
    Record<
      string,
      {
        readonly effectiveQuota: string;
        readonly projectedBookings: string;
        readonly commissionAccrual: string;
      }
    >
  >;
  readonly rows: readonly RepPeriodProjection[];
}

export class SalesCoreError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 422) {
    super(message);
    this.code = code;
    this.status = status;
    Object.setPrototypeOf(this, SalesCoreError.prototype);
  }
}

interface NormalizedTier {
  readonly tierCode: string;
  readonly minPct: Decimal;
  readonly maxPct: Decimal | null;
  readonly rate: Decimal;
}

function parsePeriodIndex(code: string): number {
  const m = /^P(\d{2})$/.exec(code.trim());
  if (!m) {
    throw new SalesCoreError('VALIDATION_FAILED', `Invalid period code "${code}".`);
  }
  return Number.parseInt(m[1]!, 10);
}

function validateScale(currencyDecimals: number): 0 | 2 | 3 {
  if (currencyDecimals !== 0 && currencyDecimals !== 2 && currencyDecimals !== 3) {
    throw new SalesCoreError(
      'VALIDATION_FAILED',
      `Unsupported currency decimals: ${String(currencyDecimals)} (expected 0, 2, or 3).`,
    );
  }
  return currencyDecimals;
}

/**
 * Validates that commission brackets start contiguously at 0.00%, have non-negative rates,
 * never invert or overlap, leave no gaps, and terminate cleanly with an open-ended top tier.
 */
export function validateCommissionTiers(
  tiers: readonly CommissionTierInput[],
): readonly NormalizedTier[] {
  if (tiers.length === 0) {
    throw new SalesCoreError(
      'VALIDATION_FAILED',
      'At least one commission tier bracket starting at 0.00% attainment is required.',
    );
  }

  const parsed: NormalizedTier[] = [];
  const seenCodes = new Set<string>();
  for (const raw of tiers) {
    const code = raw.tierCode.trim();
    if (!code) {
      throw new SalesCoreError('VALIDATION_FAILED', 'Commission tier code cannot be empty.');
    }
    if (seenCodes.has(code)) {
      throw new SalesCoreError('VALIDATION_FAILED', `Duplicate commission tier code "${code}".`);
    }
    seenCodes.add(code);

    const minPct = money(raw.minAttainmentPct);
    const maxPct = raw.maxAttainmentPct === null ? null : money(raw.maxAttainmentPct);
    const rate = money(raw.commissionRate);

    if (minPct.lt(0)) {
      throw new SalesCoreError(
        'VALIDATION_FAILED',
        `Commission tier "${code}": min attainment % cannot be negative.`,
      );
    }
    if (rate.lt(0) || rate.gt(money('1'))) {
      throw new SalesCoreError(
        'VALIDATION_FAILED',
        `Commission tier "${code}": commission rate must be between 0.00 and 1.00.`,
      );
    }
    if (maxPct !== null && maxPct.lte(minPct)) {
      throw new SalesCoreError(
        'VALIDATION_FAILED',
        `Commission tier "${code}": max attainment (${maxPct.toString()}) must exceed min attainment (${minPct.toString()}).`,
      );
    }

    parsed.push({ tierCode: code, minPct, maxPct, rate });
  }

  parsed.sort((a, b) => a.minPct.comparedTo(b.minPct));

  if (!parsed[0]!.minPct.isZero()) {
    throw new SalesCoreError(
      'VALIDATION_FAILED',
      'Commission tier ladder must start at minAttainmentPct = 0.00.',
    );
  }

  for (let idx = 0; idx < parsed.length; idx += 1) {
    const current = parsed[idx]!;
    const isLast = idx === parsed.length - 1;
    if (!isLast) {
      if (current.maxPct === null) {
        throw new SalesCoreError(
          'VALIDATION_FAILED',
          `Commission tier "${current.tierCode}": only the highest bracket may have open-ended maxAttainmentPct = null.`,
        );
      }
      const next = parsed[idx + 1]!;
      if (next.minPct.lt(current.maxPct)) {
        throw new SalesCoreError(
          'VALIDATION_FAILED',
          `Overlapping commission tiers between "${current.tierCode}" and "${next.tierCode}".`,
        );
      }
      if (!next.minPct.eq(current.maxPct)) {
        throw new SalesCoreError(
          'VALIDATION_FAILED',
          `Gap between commission tiers "${current.tierCode}" (ends ${current.maxPct.toString()}) and "${next.tierCode}" (starts ${next.minPct.toString()}).`,
        );
      }
    }
  }

  return parsed;
}

function computeProgressiveCommission(
  quotaAmount: Decimal,
  bookingsAmount: Decimal,
  tiers: readonly NormalizedTier[],
  scale: 0 | 2 | 3,
): Decimal {
  if (quotaAmount.lte(0) || bookingsAmount.lte(0)) {
    return money('0');
  }

  const hundred = money('100');
  let rawCommission = money('0');

  for (const tier of tiers) {
    const floorBookings = mul(quotaAmount, div(tier.minPct, hundred, 10, 'HALF_UP') ?? money('0'));
    if (bookingsAmount.lte(floorBookings)) {
      break;
    }
    const ceilingBookings =
      tier.maxPct === null
        ? bookingsAmount
        : mul(quotaAmount, div(tier.maxPct, hundred, 10, 'HALF_UP') ?? money('0'));
    const sliceTop = bookingsAmount.lt(ceilingBookings) ? bookingsAmount : ceilingBookings;
    if (sliceTop.gt(floorBookings)) {
      const sliceAmount = sliceTop.minus(floorBookings);
      rawCommission = add(rawCommission, mul(sliceAmount, tier.rate));
    }
  }

  return round(rawCommission, scale, 'HALF_UP');
}

/**
 * Evaluates rep capacity ramps, bookings projections, attainment %, and marginal tier commissions.
 */
export function computeSalesPlan(params: {
  readonly quotas: readonly SalesQuotaInput[];
  readonly tiers: readonly CommissionTierInput[];
  readonly periods: readonly string[];
  readonly currencyDecimals?: 0 | 2 | 3;
}): SalesPlanComputation {
  const scale = validateScale(params.currencyDecimals ?? 2);
  const periods = params.periods.map((p) => p.trim()).filter((p) => p.length > 0);
  if (periods.length === 0) {
    throw new SalesCoreError('VALIDATION_FAILED', 'At least one fiscal period is required.');
  }

  const periodSet = new Set<string>();
  for (const p of periods) {
    parsePeriodIndex(p);
    if (periodSet.has(p)) {
      throw new SalesCoreError('VALIDATION_FAILED', `Duplicate period "${p}" in sales schedule.`);
    }
    periodSet.add(p);
  }

  const normalizedTiers = validateCommissionTiers(params.tiers);
  const seenRepCodes = new Set<string>();
  for (const rep of params.quotas) {
    const repKey = rep.repCode.trim();
    if (!repKey) {
      throw new SalesCoreError('VALIDATION_FAILED', 'Sales rep code cannot be empty.');
    }
    if (seenRepCodes.has(repKey)) {
      throw new SalesCoreError('VALIDATION_FAILED', `Duplicate sales rep code "${repKey}".`);
    }
    seenRepCodes.add(repKey);

    parsePeriodIndex(rep.startPeriodCode);
    if (!Number.isInteger(rep.rampMonths) || rep.rampMonths < 0 || rep.rampMonths > 60) {
      throw new SalesCoreError(
        'VALIDATION_FAILED',
        `Rep "${repKey}": rampMonths must be an integer between 0 and 60.`,
      );
    }
    const baseQuota = money(rep.monthlyQuota);
    if (baseQuota.lt(0)) {
      throw new SalesCoreError(
        'VALIDATION_FAILED',
        `Rep "${repKey}": monthlyQuota cannot be negative.`,
      );
    }
    const ratio = money(rep.attainmentRatio ?? '1.0000');
    if (ratio.lt(0)) {
      throw new SalesCoreError(
        'VALIDATION_FAILED',
        `Rep "${repKey}": attainmentRatio cannot be negative.`,
      );
    }
    for (const [overridePeriod, bookingVal] of Object.entries(rep.bookingsByPeriod ?? {})) {
      parsePeriodIndex(overridePeriod);
      if (money(bookingVal).lt(0)) {
        throw new SalesCoreError(
          'VALIDATION_FAILED',
          `Rep "${repKey}": override booking in ${overridePeriod} cannot be negative.`,
        );
      }
    }
  }

  const periodTotals = new Map<
    string,
    { quota: Decimal; bookings: Decimal; commission: Decimal }
  >();
  for (const p of periods) {
    periodTotals.set(p, { quota: money('0'), bookings: money('0'), commission: money('0') });
  }

  const rows: RepPeriodProjection[] = [];
  let grandQuota = money('0');
  let grandBookings = money('0');
  let grandCommission = money('0');

  for (const rep of params.quotas) {
    const startIdx = parsePeriodIndex(rep.startPeriodCode);
    const monthlyQuotaDec = money(rep.monthlyQuota);
    const ratioDec = money(rep.attainmentRatio ?? '1.0000');

    for (const p of periods) {
      const pIdx = parsePeriodIndex(p);
      let activeMonth = 0;
      let rampFactor = money('0');

      if (pIdx >= startIdx) {
        activeMonth = pIdx - startIdx + 1;
        if (rep.rampMonths <= 0 || activeMonth >= rep.rampMonths) {
          rampFactor = money('1');
        } else {
          rampFactor = div(new Decimal(activeMonth), new Decimal(rep.rampMonths), 8, 'HALF_UP') ?? money('0');
        }
      }

      const effectiveQuota = round(mul(monthlyQuotaDec, rampFactor), scale, 'HALF_UP');
      const overrideBooking = rep.bookingsByPeriod?.[p];
      const projectedBookings =
        overrideBooking !== undefined
          ? round(money(overrideBooking), scale, 'HALF_UP')
          : round(mul(effectiveQuota, ratioDec), scale, 'HALF_UP');

      let attainmentPct: string | null = null;
      let attainmentDisplay = 'n/m';
      if (effectiveQuota.gt(0)) {
        const pct = mul(
          div(projectedBookings, effectiveQuota, 8, 'HALF_UP') ?? money('0'),
          money('100'),
        );
        attainmentPct = serialize(round(pct, 2, 'HALF_UP'), 2);
        attainmentDisplay = `${attainmentPct}%`;
      }

      const commissionAccrual = computeProgressiveCommission(
        effectiveQuota,
        projectedBookings,
        normalizedTiers,
        scale,
      );

      rows.push({
        repCode: rep.repCode,
        repName: rep.repName,
        periodCode: p,
        rampFactor: serialize(round(rampFactor, 4, 'HALF_UP'), 4),
        effectiveQuota: serialize(effectiveQuota, scale),
        projectedBookings: serialize(projectedBookings, scale),
        attainmentPct,
        attainmentDisplay,
        commissionAccrual: serialize(commissionAccrual, scale),
      });

      const pt = periodTotals.get(p)!;
      pt.quota = add(pt.quota, effectiveQuota);
      pt.bookings = add(pt.bookings, projectedBookings);
      pt.commission = add(pt.commission, commissionAccrual);

      grandQuota = add(grandQuota, effectiveQuota);
      grandBookings = add(grandBookings, projectedBookings);
      grandCommission = add(grandCommission, commissionAccrual);
    }
  }

  let blendedAttainmentPct: string | null = null;
  let blendedAttainmentDisplay = 'n/m';
  if (grandQuota.gt(0)) {
    const pct = mul(
      div(grandBookings, grandQuota, 8, 'HALF_UP') ?? money('0'),
      money('100'),
    );
    blendedAttainmentPct = serialize(round(pct, 2, 'HALF_UP'), 2);
    blendedAttainmentDisplay = `${blendedAttainmentPct}%`;
  }

  const serializedTotalsByPeriod: Record<
    string,
    {
      effectiveQuota: string;
      projectedBookings: string;
      commissionAccrual: string;
    }
  > = {};
  for (const p of periods) {
    const pt = periodTotals.get(p)!;
    serializedTotalsByPeriod[p] = {
      effectiveQuota: serialize(pt.quota, scale),
      projectedBookings: serialize(pt.bookings, scale),
      commissionAccrual: serialize(pt.commission, scale),
    };
  }

  return {
    periods,
    currencyScale: scale,
    totalEffectiveQuota: serialize(grandQuota, scale),
    totalProjectedBookings: serialize(grandBookings, scale),
    totalCommissionAccrual: serialize(grandCommission, scale),
    blendedAttainmentPct,
    blendedAttainmentDisplay,
    totalsByPeriod: serializedTotalsByPeriod,
    rows,
  };
}

/**
 * Compiles evaluated Sales quotas & commissions onto `/core/planning` FixedDriverDefinition[]
 * grouped by configured revenue & S&M commission accounts (§2.4 One-Engine Law).
 */
export function compileSalesToDrivers(
  quotas: readonly SalesQuotaInput[],
  tiers: readonly CommissionTierInput[],
  periods: readonly string[],
  currencyDecimals: 0 | 2 | 3 = 2,
  _scenarioId = 'default-scenario',
): {
  readonly computation: SalesPlanComputation;
  readonly drivers: readonly FixedDriverDefinition[];
} {
  const scale = validateScale(currencyDecimals);
  const computation = computeSalesPlan({
    quotas,
    tiers,
    periods,
    currencyDecimals: scale,
  });

  if (quotas.length === 0) {
    return { computation, drivers: [] };
  }

  const zeroStr = serialize(money('0'), scale);
  const revenueByAccount = new Map<string, Map<string, Decimal>>();
  const commissionByAccount = new Map<string, Map<string, Decimal>>();
  const repByCode = new Map(quotas.map((q) => [q.repCode, q]));

  for (const row of computation.rows) {
    const rep = repByCode.get(row.repCode)!;
    const revAcct = rep.revenueAccountCode;
    const commAcct = rep.commissionAccountCode;

    if (!revenueByAccount.has(revAcct)) {
      const m = new Map<string, Decimal>();
      for (const p of computation.periods) m.set(p, money('0'));
      revenueByAccount.set(revAcct, m);
    }
    if (!commissionByAccount.has(commAcct)) {
      const m = new Map<string, Decimal>();
      for (const p of computation.periods) m.set(p, money('0'));
      commissionByAccount.set(commAcct, m);
    }

    const revMap = revenueByAccount.get(revAcct)!;
    revMap.set(row.periodCode, add(revMap.get(row.periodCode)!, money(row.projectedBookings)));

    const commMap = commissionByAccount.get(commAcct)!;
    commMap.set(row.periodCode, add(commMap.get(row.periodCode)!, money(row.commissionAccrual)));
  }

  const drivers: FixedDriverDefinition[] = [];

  for (const [accountCode, pMap] of [...revenueByAccount.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    const overrides: Record<string, string> = {};
    for (const p of computation.periods) {
      overrides[p] = serialize(pMap.get(p) ?? money('0'), scale);
    }
    drivers.push({
      kind: 'fixed',
      driverKey: `sales-bookings-${accountCode}`,
      accountCode,
      assumptionLabel: 'Sales Quota Bookings Plan',
      amount: zeroStr,
      periodOverrides: overrides,
    });
  }

  for (const [accountCode, pMap] of [...commissionByAccount.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    const overrides: Record<string, string> = {};
    for (const p of computation.periods) {
      overrides[p] = serialize(pMap.get(p) ?? money('0'), scale);
    }
    drivers.push({
      kind: 'fixed',
      driverKey: `sales-commission-${accountCode}`,
      accountCode,
      assumptionLabel: 'Sales Commission Accrual (S&M)',
      amount: zeroStr,
      periodOverrides: overrides,
    });
  }

  return { computation, drivers };
}
