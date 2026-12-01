import Decimal from 'decimal.js';
import {
  add,
  div,
  sub,
  money,
  mul,
  round,
  serialize,
  type Money,
} from '../money/index.js';
import type { FixedDriverDefinition } from '../planning/index.js';

export type CapexMethod = 'straight_line' | 'double_declining';
export type AssetClass = 'it_hardware' | 'machinery' | 'leasehold' | 'software';

export interface CapexAssetInput {
  readonly id: string;
  readonly companyId: string;
  readonly assetCode: string;
  readonly description: string;
  readonly assetClass: AssetClass;
  readonly entityCode: string;
  readonly departmentCode: string | null;
  readonly inServicePeriodCode: string;
  readonly usefulLifeMonths: number;
  readonly method: CapexMethod;
  readonly costGross: string;
  readonly salvageValue: string;
  readonly accumDeprOpening: string;
  readonly disposalPeriodCode: string | null;
  readonly disposalProceeds: string | null;
}

export interface CapexScheduleLine {
  readonly periodCode: string;
  readonly costGross: string;
  readonly salvageValue: string;
  readonly openingNbv: string;
  readonly depreciationAmount: string;
  readonly accumDeprEnding: string;
  readonly nbvEnding: string;
  readonly capexCashOutflow: string;
  readonly disposalProceeds: string;
  readonly disposalGainLoss: string;
  readonly active: boolean;
}

export interface CapexAssetScheduleSummary {
  readonly assetId: string;
  readonly assetCode: string;
  readonly lines: readonly CapexScheduleLine[];
  readonly totalDepreciation: string;
  readonly finalNbv: string;
}

export class CapexCoreError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 422) {
    super(message);
    this.code = code;
    this.status = status;
    Object.setPrototypeOf(this, CapexCoreError.prototype);
  }
}

function parsePeriodIndex(code: string): number {
  const m = /^P(\d{2})$/.exec(code.trim());
  if (!m) throw new CapexCoreError('VALIDATION_FAILED', `Invalid period code: "${code}"`);
  return Number.parseInt(m[1]!, 10);
}

function validateCurrencyScale(currencyDecimals: number): 0 | 2 | 3 {
  if (currencyDecimals !== 0 && currencyDecimals !== 2 && currencyDecimals !== 3) {
    throw new CapexCoreError(
      'VALIDATION_FAILED',
      `Unsupported currency scale: ${String(currencyDecimals)} (expected 0, 2, or 3).`,
    );
  }
  return currencyDecimals;
}

/**
  * Computes the monthly depreciation schedule for a single CapEx asset across given periods (e.g. P01..P12).
  */
export function computeAssetDepreciationSchedule(
  asset: CapexAssetInput,
  periods: readonly string[],
  currencyDecimals = 2,
): CapexAssetScheduleSummary {
  const scale = validateCurrencyScale(currencyDecimals);
  const cost = money(asset.costGross);
  const salvage = money(asset.salvageValue);
  const openingAccum = money(asset.accumDeprOpening);

  if (cost.lt(0) || salvage.lt(0) || openingAccum.lt(0)) {
    throw new CapexCoreError(
      'VALIDATION_FAILED',
      `Asset "${asset.assetCode}": cost, salvage value, and opening accumulated depreciation must be non-negative.`,
    );
  }
  if (salvage.gt(cost)) {
    throw new CapexCoreError(
      'VALIDATION_FAILED',
      `Asset "${asset.assetCode}": salvage value cannot exceed gross cost.`,
    );
  }
  if (!Number.isInteger(asset.usefulLifeMonths) || asset.usefulLifeMonths < 1 || asset.usefulLifeMonths > 600) {
    throw new CapexCoreError(
      'VALIDATION_FAILED',
      `Asset "${asset.assetCode}": useful life months must be an integer between 1 and 600.`,
    );
  }
  if (asset.method !== 'straight_line' && asset.method !== 'double_declining') {
    throw new CapexCoreError(
      'VALIDATION_FAILED',
      `Asset "${asset.assetCode}": unsupported depreciation method.`,
    );
  }

  const usefulLife = asset.usefulLifeMonths;
  const inServiceIdx = parsePeriodIndex(asset.inServicePeriodCode);
  const disposalIdx = asset.disposalPeriodCode ? parsePeriodIndex(asset.disposalPeriodCode) : null;

  if (disposalIdx !== null && disposalIdx < inServiceIdx) {
    throw new CapexCoreError(
      'VALIDATION_FAILED',
      `Asset "${asset.assetCode}": disposal period cannot precede in-service period.`,
    );
  }

  const depreciableBase = sub(cost, salvage);
  if (openingAccum.gt(depreciableBase)) {
    throw new CapexCoreError(
      'VALIDATION_FAILED',
      `Asset "${asset.assetCode}": opening accumulated depreciation cannot exceed depreciable base.`,
    );
  }

  const lines: CapexScheduleLine[] = [];
  let currentNbv = sub(cost, openingAccum);
  let accumDepr = openingAccum;
  let totalDepr = money('0');
  let activeMonthCounter = 0;

  for (let idx = 0; idx < periods.length; idx++) {
    const periodCode = periods[idx]!;
    const pIdx = parsePeriodIndex(periodCode);
    const isInService = pIdx >= inServiceIdx;
    const isDisposed = disposalIdx !== null && pIdx > disposalIdx;
    const isDisposalMonth = disposalIdx !== null && pIdx === disposalIdx;

    if (!isInService || isDisposed) {
      const zero = serialize(money('0'), scale);
      lines.push({
        periodCode,
        costGross: serialize(isDisposed ? money('0') : cost, scale),
        salvageValue: serialize(salvage, scale),
        openingNbv: serialize(currentNbv, scale),
        depreciationAmount: zero,
        accumDeprEnding: serialize(isDisposed ? money('0') : accumDepr, scale),
        nbvEnding: serialize(currentNbv, scale),
        capexCashOutflow: zero,
        disposalProceeds: zero,
        disposalGainLoss: zero,
        active: false,
      });
      continue;
    }

    activeMonthCounter += 1;
    const isCashMonth = pIdx === inServiceIdx;
    const remainingMonths = usefulLife - activeMonthCounter + 1;
    let monthlyDepr = money('0');
    const isFinalUsefulMonth = activeMonthCounter === usefulLife;

    if (currentNbv.lte(salvage) || activeMonthCounter > usefulLife) {
      monthlyDepr = money('0');
    } else if (isFinalUsefulMonth) {
      monthlyDepr = sub(currentNbv, salvage);
    } else if (asset.method === 'straight_line') {
      const rawMonthly = div(depreciableBase, new Decimal(usefulLife), scale + 4, 'HALF_UP') ?? money('0');
      monthlyDepr = round(rawMonthly, scale, 'HALF_UP');
      const potentialNbv = sub(currentNbv, monthlyDepr);
      if (potentialNbv.lt(salvage)) {
        monthlyDepr = sub(currentNbv, salvage);
      }
    } else {
      const monthlyDdbRaw = mul(currentNbv, new Decimal(2).div(usefulLife));
      const ddbDepr = round(monthlyDdbRaw, scale, 'HALF_UP');
      const remSlRaw = div(sub(currentNbv, salvage), new Decimal(remainingMonths), scale + 4, 'HALF_UP') ?? money('0');
      const slDepr = round(remSlRaw, scale, 'HALF_UP');
      monthlyDepr = ddbDepr.gte(slDepr) ? ddbDepr : slDepr;
      const potentialNbv = sub(currentNbv, monthlyDepr);
      if (potentialNbv.lt(salvage)) {
        monthlyDepr = sub(currentNbv, salvage);
      }
    }

    const openingNbv = currentNbv;
    currentNbv = sub(currentNbv, monthlyDepr);
    accumDepr = add(accumDepr, monthlyDepr);
    totalDepr = add(totalDepr, monthlyDepr);

    let disposalProceedsVal = money('0');
    let disposalGainLossVal = money('0');
    let endingAccumForLine = accumDepr;
    if (isDisposalMonth) {
      disposalProceedsVal = money(asset.disposalProceeds ?? '0');
      disposalGainLossVal = sub(disposalProceedsVal, currentNbv);
      currentNbv = money('0');
      endingAccumForLine = money('0');
    }

    lines.push({
      periodCode,
      costGross: serialize(isDisposalMonth ? money('0') : cost, scale),
      salvageValue: serialize(salvage, scale),
      openingNbv: serialize(openingNbv, scale),
      depreciationAmount: serialize(monthlyDepr, scale),
      accumDeprEnding: serialize(endingAccumForLine, scale),
      nbvEnding: serialize(currentNbv, scale),
      capexCashOutflow: isCashMonth ? serialize(cost, scale) : serialize(money('0'), scale),
      disposalProceeds: serialize(disposalProceedsVal, scale),
      disposalGainLoss: serialize(disposalGainLossVal, scale),
      active: true,
    });
  }

  return {
    assetId: asset.id,
    assetCode: asset.assetCode,
    lines,
    totalDepreciation: serialize(totalDepr, scale),
    finalNbv: serialize(currentNbv, scale),
  };
}

/**
  * Compiles portfolio CapEx assets into `/core/planning` FixedDriverDefinition[] targeting
  * pl.da.depreciation, bs.asset.ppe_gross, bs.asset.ppe_accum_depr, and cf.investing.capex.
  */
export function compileCapexToDrivers(
  assets: readonly CapexAssetInput[],
  periods: readonly string[],
  currencyDecimals = 2,
  _scenarioId = 'default-scenario',
): readonly FixedDriverDefinition[] {
  if (assets.length === 0) return [];
  const scale = validateCurrencyScale(currencyDecimals);

  const depByPeriod = new Map<string, Decimal>();
  const ppeGrossByPeriod = new Map<string, Decimal>();
  const accumDeprByPeriod = new Map<string, Decimal>();
  const capexCashByPeriod = new Map<string, Decimal>();

  for (const p of periods) {
    depByPeriod.set(p, money('0'));
    ppeGrossByPeriod.set(p, money('0'));
    accumDeprByPeriod.set(p, money('0'));
    capexCashByPeriod.set(p, money('0'));
  }

  for (const asset of assets) {
    const summary = computeAssetDepreciationSchedule(asset, periods, scale);
    const inServiceIdx = parsePeriodIndex(asset.inServicePeriodCode);
    const disposalIdx = asset.disposalPeriodCode ? parsePeriodIndex(asset.disposalPeriodCode) : null;

    for (const line of summary.lines) {
      const p = line.periodCode;
      if (!depByPeriod.has(p)) continue;
      const pIdx = parsePeriodIndex(p);

      depByPeriod.set(p, add(depByPeriod.get(p)!, money(line.depreciationAmount)));
      capexCashByPeriod.set(p, add(capexCashByPeriod.get(p)!, money(line.capexCashOutflow)));

      const isHeldAtPeriodEnd = pIdx >= inServiceIdx && (disposalIdx === null || pIdx < disposalIdx);
      if (isHeldAtPeriodEnd) {
        ppeGrossByPeriod.set(p, add(ppeGrossByPeriod.get(p)!, money(line.costGross)));
        const accumDec = money(line.accumDeprEnding);
        if (accumDec.gt(0)) {
          accumDeprByPeriod.set(p, add(accumDeprByPeriod.get(p)!, accumDec));
        }
      }
    }
  }

  const zeroStr = serialize(money('0'), scale);
  const drivers: FixedDriverDefinition[] = [];

  const depOverrides: Record<string, string> = {};
  for (const p of periods) {
    depOverrides[p] = serialize(depByPeriod.get(p)!, scale);
  }
  drivers.push({
    kind: 'fixed',
    driverKey: 'capex-depreciation-driver',
    accountCode: '6500',
    assumptionLabel: 'Portfolio Depreciation Expense',
    amount: zeroStr,
    periodOverrides: depOverrides,
  });

  const capexCashOverrides: Record<string, string> = {};
  for (const p of periods) {
    const amt = capexCashByPeriod.get(p)!;
    const negativeAmt = mul(amt, new Decimal(-1));
    capexCashOverrides[p] = serialize(negativeAmt, scale);
  }
  drivers.push({
    kind: 'fixed',
    driverKey: 'capex-cash-driver',
    accountCode: '1500',
    assumptionLabel: 'CapEx Cash Outflow',
    amount: zeroStr,
    periodOverrides: capexCashOverrides,
  });

  const ppeGrossOverrides: Record<string, string> = {};
  for (const p of periods) {
    ppeGrossOverrides[p] = serialize(ppeGrossByPeriod.get(p)!, scale);
  }
  drivers.push({
    kind: 'fixed',
    driverKey: 'capex-ppegross-driver',
    accountCode: '1510',
    assumptionLabel: 'Gross PP&E Balance',
    amount: zeroStr,
    periodOverrides: ppeGrossOverrides,
  });

  const accumDeprOverrides: Record<string, string> = {};
  for (const p of periods) {
    const amt = accumDeprByPeriod.get(p)!;
    const negativeAmt = mul(amt, new Decimal(-1));
    accumDeprOverrides[p] = serialize(negativeAmt, scale);
  }
  drivers.push({
    kind: 'fixed',
    driverKey: 'capex-accumdepr-driver',
    accountCode: '1520',
    assumptionLabel: 'Accumulated Depreciation Contra',
    amount: zeroStr,
    periodOverrides: accumDeprOverrides,
  });

  return drivers;
}
