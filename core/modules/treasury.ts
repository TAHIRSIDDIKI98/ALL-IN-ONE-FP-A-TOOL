import Decimal from 'decimal.js';
import {
  add,
  mul,
  round,
  serialize,
  sub,
  money,
} from '../money/index.js';

export interface CreditFacilityInput {
  readonly facilityName: string;
  readonly commitmentLimit: string;
  readonly currentDrawn: string;
  readonly interestRatePct: string;
  readonly minCashBuffer: string;
}

export interface WeeklyCashLineInput {
  readonly weekIndex: number;
  readonly weekLabel: string;
  readonly cashReceipts: string;
  readonly cashDisbursements: string;
}

export interface WeeklyCashProjectionRow extends WeeklyCashLineInput {
  readonly openingCash: string;
  readonly netOperatingCashflow: string;
  readonly preFinancingEndingCash: string;
  readonly revolverDraw: string;
  readonly revolverPaydown: string;
  readonly endingCash: string;
  readonly revolverDrawnEnding: string;
  readonly covenantBreach: boolean;
}

export interface TreasuryBreachItem {
  readonly weekIndex: number;
  readonly weekLabel: string;
  readonly deficitAmount: string;
  readonly covenantStatus: 'BREACH';
}

export interface RunwaySummary {
  readonly cashBalance: string;
  readonly averageMonthlyBurn: string;
  readonly runwayMonths: number | null;
  readonly runwayDisplay: string;
}

export class TreasuryCoreError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 422) {
    super(message);
    this.code = code;
    this.status = status;
    Object.setPrototypeOf(this, TreasuryCoreError.prototype);
  }
}

function parseTreasuryMoney(raw: string, fieldName: string): Decimal {
  try {
    return money(raw);
  } catch (error) {
    throw new TreasuryCoreError(
      'VALIDATION_FAILED',
      `Invalid decimal value for ${fieldName}: ${error instanceof Error ? error.message : String(raw)}`,
    );
  }
}

function validateCurrencyDecimals(currencyDecimals: number): void {
  if (currencyDecimals !== 0 && currencyDecimals !== 2 && currencyDecimals !== 3) {
    throw new TreasuryCoreError(
      'VALIDATION_FAILED',
      `Unsupported currency scale: ${String(currencyDecimals)} (expected 0, 2, or 3).`,
    );
  }
}

/**
  * Computes 13-week direct cash flow forecast, auto-revolver draws/paydowns, minimum cash breaches, and runway.
  */
export function buildThirteenWeekCashForecast(
  openingCashInput: string,
  facility: CreditFacilityInput,
  weeklyLines: readonly WeeklyCashLineInput[],
  currencyDecimals = 2,
): {
  readonly rows: readonly WeeklyCashProjectionRow[];
  readonly breaches: readonly TreasuryBreachItem[];
  readonly runway: RunwaySummary;
} {
  validateCurrencyDecimals(currencyDecimals);

  const openingCash = parseTreasuryMoney(openingCashInput, 'openingCash');
  const commitmentLimit = parseTreasuryMoney(facility.commitmentLimit, 'commitmentLimit');
  let currentDrawn = parseTreasuryMoney(facility.currentDrawn, 'currentDrawn');
  const interestRatePct = parseTreasuryMoney(facility.interestRatePct, 'interestRatePct');
  const minCashBuffer = parseTreasuryMoney(facility.minCashBuffer, 'minCashBuffer');

  if (commitmentLimit.lt(0)) {
    throw new TreasuryCoreError('VALIDATION_FAILED', 'Commitment limit cannot be negative.');
  }
  if (currentDrawn.lt(0)) {
    throw new TreasuryCoreError('VALIDATION_FAILED', 'Current revolver drawn cannot be negative.');
  }
  if (interestRatePct.lt(0)) {
    throw new TreasuryCoreError('VALIDATION_FAILED', 'Interest rate percentage cannot be negative.');
  }
  if (minCashBuffer.lt(0)) {
    throw new TreasuryCoreError('VALIDATION_FAILED', 'Minimum cash buffer cannot be negative.');
  }
  if (currentDrawn.gt(commitmentLimit)) {
    throw new TreasuryCoreError('VALIDATION_FAILED', 'Current revolver drawn cannot exceed commitment limit.');
  }

  if (weeklyLines.length !== 13) {
    throw new TreasuryCoreError(
      'VALIDATION_FAILED',
      `Expected exactly 13 weekly cash lines, got ${String(weeklyLines.length)}`,
    );
  }

  const sortedLines = [...weeklyLines].sort((a, b) => a.weekIndex - b.weekIndex);
  for (let i = 0; i < 13; i += 1) {
    const expectedIdx = i + 1;
    if (sortedLines[i]!.weekIndex !== expectedIdx) {
      throw new TreasuryCoreError(
        'VALIDATION_FAILED',
        `Missing or duplicate week index in 13-week forecast (expected ${String(expectedIdx)})`,
      );
    }
  }

  const rows: WeeklyCashProjectionRow[] = [];
  const breaches: TreasuryBreachItem[] = [];
  let runningCash = openingCash;
  let totalNetBurn = new Decimal(0);

  for (const line of sortedLines) {
    const receipts = parseTreasuryMoney(line.cashReceipts, `W${String(line.weekIndex)}.cashReceipts`);
    const disbursements = parseTreasuryMoney(line.cashDisbursements, `W${String(line.weekIndex)}.cashDisbursements`);
    if (receipts.lt(0) || disbursements.lt(0)) {
      throw new TreasuryCoreError(
        'VALIDATION_FAILED',
        `Week ${String(line.weekIndex)} receipts and disbursements must be non-negative.`,
      );
    }

    const netOp = sub(receipts, disbursements);
    totalNetBurn = add(totalNetBurn, mul(netOp, -1));

    const openingC = runningCash;
    const preFinancingCash = add(openingC, netOp);

    let draw = money('0');
    let paydown = money('0');
    let covenantBreach = false;

    if (preFinancingCash.lt(minCashBuffer)) {
      const deficit = sub(minCashBuffer, preFinancingCash);
      const availableHeadroom = sub(commitmentLimit, currentDrawn);
      if (deficit.gt(0) && availableHeadroom.gt(0)) {
        draw = Decimal.min(deficit, availableHeadroom);
        currentDrawn = add(currentDrawn, draw);
      }
    } else if (preFinancingCash.gt(minCashBuffer) && currentDrawn.gt(0)) {
      const excess = sub(preFinancingCash, minCashBuffer);
      paydown = Decimal.min(excess, currentDrawn);
      currentDrawn = sub(currentDrawn, paydown);
    }

    const endingC = sub(add(preFinancingCash, draw), paydown);
    if (endingC.lt(minCashBuffer)) {
      covenantBreach = true;
      breaches.push({
        weekIndex: line.weekIndex,
        weekLabel: line.weekLabel,
        deficitAmount: serialize(sub(minCashBuffer, endingC), currencyDecimals),
        covenantStatus: 'BREACH',
      });
    }

    runningCash = endingC;

    rows.push({
      weekIndex: line.weekIndex,
      weekLabel: line.weekLabel,
      cashReceipts: serialize(receipts, currencyDecimals),
      cashDisbursements: serialize(disbursements, currencyDecimals),
      openingCash: serialize(openingC, currencyDecimals),
      netOperatingCashflow: serialize(netOp, currencyDecimals),
      preFinancingEndingCash: serialize(preFinancingCash, currencyDecimals),
      revolverDraw: serialize(draw, currencyDecimals),
      revolverPaydown: serialize(paydown, currencyDecimals),
      endingCash: serialize(endingC, currencyDecimals),
      revolverDrawnEnding: serialize(currentDrawn, currencyDecimals),
      covenantBreach,
    });
  }

  // Exact 13 weeks = 1 quarter = 3.0 months (52 / 12 weeks/month)
  const avgWeeklyBurn = totalNetBurn.div(13);
  const avgMonthlyBurn = avgWeeklyBurn.mul(new Decimal(52).div(12));

  const finalCash = runningCash;
  let runwayMonths: number | null = null;
  let runwayDisplay = 'n/m';

  if (avgMonthlyBurn.lte(0)) {
    runwayMonths = null;
    runwayDisplay = 'n/m';
  } else if (finalCash.lte(0)) {
    runwayMonths = 0;
    runwayDisplay = '0.0';
  } else {
    const months = round(finalCash.div(avgMonthlyBurn), 1, 'HALF_UP');
    runwayMonths = months.toNumber();
    runwayDisplay = months.toFixed(1);
  }

  const runway: RunwaySummary = {
    cashBalance: serialize(finalCash, currencyDecimals),
    averageMonthlyBurn: serialize(avgMonthlyBurn, currencyDecimals),
    runwayMonths,
    runwayDisplay,
  };

  return { rows, breaches, runway };
}

export function computeCashRunwayMonths(
  cashBalanceInput: string,
  monthlyNetBurnArray: readonly string[],
  currencyDecimals = 2,
): RunwaySummary {
  validateCurrencyDecimals(currencyDecimals);

  const cash = parseTreasuryMoney(cashBalanceInput, 'cashBalance');
  if (monthlyNetBurnArray.length === 0) {
    return {
      cashBalance: serialize(cash, currencyDecimals),
      averageMonthlyBurn: serialize(money('0'), currencyDecimals),
      runwayMonths: null,
      runwayDisplay: 'n/m',
    };
  }

  let totalBurn = new Decimal(0);
  for (let i = 0; i < monthlyNetBurnArray.length; i += 1) {
    totalBurn = add(totalBurn, parseTreasuryMoney(monthlyNetBurnArray[i]!, `monthlyNetBurn[${String(i)}]`));
  }
  const avgMonthlyBurn = totalBurn.div(monthlyNetBurnArray.length);

  if (avgMonthlyBurn.lte(0)) {
    return {
      cashBalance: serialize(cash, currencyDecimals),
      averageMonthlyBurn: serialize(avgMonthlyBurn, currencyDecimals),
      runwayMonths: null,
      runwayDisplay: 'n/m',
    };
  }

  if (cash.lte(0)) {
    return {
      cashBalance: serialize(cash, currencyDecimals),
      averageMonthlyBurn: serialize(avgMonthlyBurn, currencyDecimals),
      runwayMonths: 0,
      runwayDisplay: '0.0',
    };
  }

  const months = round(cash.div(avgMonthlyBurn), 1, 'HALF_UP');
  return {
    cashBalance: serialize(cash, currencyDecimals),
    averageMonthlyBurn: serialize(avgMonthlyBurn, currencyDecimals),
    runwayMonths: months.toNumber(),
    runwayDisplay: months.toFixed(1),
  };
}
