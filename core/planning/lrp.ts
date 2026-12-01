import Decimal from 'decimal.js';
import { add, div, money, mul, negate, round, serialize, sub } from '../money/index.js';

export type LrpHorizonYears = 3 | 4 | 5;

export interface LrpOpeningBalanceSheet {
  readonly baseFiscalYear: number;
  readonly baseRevenue: string;
  readonly cash: string;
  readonly workingCapital: string;
  readonly grossPpe: string;
  readonly accumDepr: string;
  readonly debt: string;
  readonly commonStock: string;
  readonly retainedEarnings: string;
}

export interface LrpYearAssumptionInput {
  readonly fiscalYear: number;
  readonly revenueGrowthRate: string;
  readonly cogsPctRevenue: string;
  readonly opexPctRevenue: string;
  readonly depreciationPctGrossPpe: string;
  readonly interestRate: string;
  readonly taxRate: string;
  readonly workingCapitalPctRevenue: string;
  readonly capexPctRevenue: string;
  readonly netDebtIssuance: string;
  readonly equityIssuance?: string | undefined;
  readonly dividends?: string | undefined;
}

export interface LrpProjectedYear {
  readonly fiscalYear: number;
  readonly revenue: string;
  readonly cogs: string;
  readonly grossProfit: string;
  readonly opex: string;
  readonly ebitda: string;
  readonly depreciation: string;
  readonly ebit: string;
  readonly interestExpense: string;
  readonly ebt: string;
  readonly taxExpense: string;
  readonly netIncome: string;
  readonly operatingCashFlow: string;
  readonly investingCashFlow: string;
  readonly financingCashFlow: string;
  readonly netChangeInCash: string;
  readonly freeCashFlow: string;
  readonly openingCash: string;
  readonly endingCash: string;
  readonly workingCapital: string;
  readonly grossPpe: string;
  readonly accumDepr: string;
  readonly netPpe: string;
  readonly totalAssets: string;
  readonly debt: string;
  readonly totalLiabilities: string;
  readonly commonStock: string;
  readonly retainedEarnings: string;
  readonly totalEquity: string;
  readonly imbalance: string;
  readonly articulationValid: boolean;
}

export interface LrpMdaBridgeStep {
  readonly stepKey: string;
  readonly fiscalYear: number;
  readonly label: string;
  readonly deltaAmount: string;
  readonly endingValue: string;
  readonly citationToken: string;
  readonly sentence: string;
}

export interface LrpPlanEvaluation {
  readonly planName: string;
  readonly horizonYears: LrpHorizonYears;
  readonly currencyScale: 0 | 2 | 3;
  readonly allYearsArticulate: boolean;
  readonly totalCumulativeRevenue: string;
  readonly totalCumulativeEbitda: string;
  readonly totalCumulativeFreeCashFlow: string;
  readonly terminalEndingCash: string;
  readonly terminalNetPpe: string;
  readonly terminalRetainedEarnings: string;
  readonly revenueCagrPct: string | null;
  readonly revenueCagrDisplay: string;
  readonly years: readonly LrpProjectedYear[];
  readonly mdaBridge: readonly LrpMdaBridgeStep[];
}

export class LrpCoreError extends Error {
  readonly code: 'VALIDATION_FAILED';
  readonly status: number;

  constructor(message: string, status = 422) {
    super(message);
    this.code = 'VALIDATION_FAILED';
    this.status = status;
    Object.setPrototypeOf(this, LrpCoreError.prototype);
  }
}

function formatScaled(value: Decimal, scale: 0 | 2 | 3): string {
  return serialize(round(value, scale, 'HALF_UP'), scale);
}

function validateScale(scale: number): 0 | 2 | 3 {
  if (scale !== 0 && scale !== 2 && scale !== 3) {
    throw new LrpCoreError(`Unsupported currencyScale: ${String(scale)} (expected 0, 2, or 3).`);
  }
  return scale;
}

function parseRoundedMoney(raw: string, field: string, scale: 0 | 2 | 3): Decimal {
  try {
    return round(money(raw), scale, 'HALF_UP');
  } catch (err) {
    throw new LrpCoreError(
      `Invalid decimal value for ${field}: ${err instanceof Error ? err.message : raw}`,
    );
  }
}

function parseRatio(raw: string, field: string): Decimal {
  try {
    return money(raw);
  } catch (err) {
    throw new LrpCoreError(
      `Invalid ratio value for ${field}: ${err instanceof Error ? err.message : raw}`,
    );
  }
}

export function buildCitedMdaBridge(
  baseRevenue: Decimal,
  years: readonly LrpProjectedYear[],
  currencyScale: 0 | 2 | 3,
): readonly LrpMdaBridgeStep[] {
  const steps: LrpMdaBridgeStep[] = [];
  let prevRevenue = baseRevenue;

  for (const yr of years) {
    const revDec = money(yr.revenue);
    const deltaRev = sub(revDec, prevRevenue);
    const revToken = `[cite:lrp:year:${String(yr.fiscalYear)}:revenue]`;
    const ebitdaToken = `[cite:lrp:year:${String(yr.fiscalYear)}:ebitda]`;
    const fcfToken = `[cite:lrp:year:${String(yr.fiscalYear)}:free_cash_flow]`;
    const bsToken = `[cite:lrp:year:${String(yr.fiscalYear)}:imbalance]`;

    const deltaSign = deltaRev.isNegative() ? '' : '+';
    steps.push({
      stepKey: `rev_bridge_${String(yr.fiscalYear)}`,
      fiscalYear: yr.fiscalYear,
      label: `FY${String(yr.fiscalYear)} Revenue Expansion & Operating Bridge`,
      deltaAmount: formatScaled(deltaRev, currencyScale),
      endingValue: yr.revenue,
      citationToken: revToken,
      sentence: `FY${String(yr.fiscalYear)} revenue moves ${deltaSign}${formatScaled(deltaRev, currencyScale)} to ${yr.revenue} ${revToken}, generating EBITDA of ${yr.ebitda} ${ebitdaToken}, Free Cash Flow of ${yr.freeCashFlow} ${fcfToken}, and Balance Sheet imbalance ${yr.imbalance} ${bsToken}.`,
    });

    prevRevenue = revDec;
  }

  return steps;
}

export function computeLongRangePlan(params: {
  readonly planName: string;
  readonly horizonYears: LrpHorizonYears;
  readonly currencyScale: 0 | 2 | 3;
  readonly openingBalanceSheet: LrpOpeningBalanceSheet;
  readonly assumptions: readonly LrpYearAssumptionInput[];
}): LrpPlanEvaluation {
  const scale = validateScale(params.currencyScale);
  const horizon = params.horizonYears;
  if (horizon !== 3 && horizon !== 4 && horizon !== 5) {
    throw new LrpCoreError(`Horizon years must be 3, 4, or 5 (got ${String(horizon)}).`);
  }
  const cleanName = params.planName.trim();
  if (!cleanName) {
    throw new LrpCoreError('Long-range plan name cannot be empty.');
  }
  if (params.assumptions.length !== horizon) {
    throw new LrpCoreError(
      `Expected exact assumption rows matching horizonYears=${String(horizon)}, got ${String(params.assumptions.length)}.`,
    );
  }

  const ob = params.openingBalanceSheet;
  const baseRevenue = parseRoundedMoney(ob.baseRevenue, 'openingBalanceSheet.baseRevenue', scale);
  if (baseRevenue.isNegative()) {
    throw new LrpCoreError('Opening baseRevenue cannot be negative.');
  }

  let cash = parseRoundedMoney(ob.cash, 'openingBalanceSheet.cash', scale);
  let wc = parseRoundedMoney(ob.workingCapital, 'openingBalanceSheet.workingCapital', scale);
  let grossPpe = parseRoundedMoney(ob.grossPpe, 'openingBalanceSheet.grossPpe', scale);
  let accumDepr = parseRoundedMoney(ob.accumDepr, 'openingBalanceSheet.accumDepr', scale);
  let debt = parseRoundedMoney(ob.debt, 'openingBalanceSheet.debt', scale);
  let commonStock = parseRoundedMoney(ob.commonStock, 'openingBalanceSheet.commonStock', scale);
  let retainedEarnings = parseRoundedMoney(
    ob.retainedEarnings,
    'openingBalanceSheet.retainedEarnings',
    scale,
  );

  if (grossPpe.isNegative() || accumDepr.isNegative() || accumDepr.gt(grossPpe)) {
    throw new LrpCoreError('Opening grossPpe and accumDepr must satisfy 0 <= accumDepr <= grossPpe.');
  }
  if (debt.isNegative()) {
    throw new LrpCoreError('Opening debt cannot be negative.');
  }

  const openingNetPpe = sub(grossPpe, accumDepr);
  const openingAssets = add(add(cash, wc), openingNetPpe);
  const openingLiabAndEq = add(debt, add(commonStock, retainedEarnings));
  const openingImbalance = sub(openingAssets, openingLiabAndEq);
  if (!openingImbalance.isZero()) {
    throw new LrpCoreError(
      `Opening Balance Sheet does not articulate (A - (L+E) = ${formatScaled(openingImbalance, scale)}); plugs are forbidden.`,
    );
  }

  let prevRevenue = baseRevenue;
  let allYearsArticulate = true;
  let cumulativeRevenue = new Decimal(0);
  let cumulativeEbitda = new Decimal(0);
  let cumulativeFcf = new Decimal(0);
  const projectedYears: LrpProjectedYear[] = [];

  for (const assumption of params.assumptions) {
    const revGrowth = parseRatio(assumption.revenueGrowthRate, 'revenueGrowthRate');
    const cogsPct = parseRatio(assumption.cogsPctRevenue, 'cogsPctRevenue');
    const opexPct = parseRatio(assumption.opexPctRevenue, 'opexPctRevenue');
    const deprPct = parseRatio(assumption.depreciationPctGrossPpe, 'depreciationPctGrossPpe');
    const intRate = parseRatio(assumption.interestRate, 'interestRate');
    const taxRate = parseRatio(assumption.taxRate, 'taxRate');
    const wcPct = parseRatio(assumption.workingCapitalPctRevenue, 'workingCapitalPctRevenue');
    const capexPct = parseRatio(assumption.capexPctRevenue, 'capexPctRevenue');
    const debtDelta = parseRoundedMoney(assumption.netDebtIssuance, 'netDebtIssuance', scale);
    const eqIssuance = parseRoundedMoney(assumption.equityIssuance ?? '0', 'equityIssuance', scale);
    const dividends = parseRoundedMoney(assumption.dividends ?? '0', 'dividends', scale);

    if (
      cogsPct.isNegative() ||
      opexPct.isNegative() ||
      deprPct.isNegative() ||
      intRate.isNegative() ||
      taxRate.isNegative() ||
      capexPct.isNegative() ||
      eqIssuance.isNegative() ||
      dividends.isNegative()
    ) {
      throw new LrpCoreError(
        `Cost, tax, capex, rate, issuance, and dividend assumptions for FY${String(assumption.fiscalYear)} cannot be negative.`,
      );
    }

    const revenue = round(mul(prevRevenue, add(new Decimal(1), revGrowth)), scale, 'HALF_UP');
    if (revenue.isNegative()) {
      throw new LrpCoreError(`Projected revenue cannot be negative in FY${String(assumption.fiscalYear)}.`);
    }
    const cogs = round(mul(revenue, cogsPct), scale, 'HALF_UP');
    const grossProfit = sub(revenue, cogs);
    const opex = round(mul(revenue, opexPct), scale, 'HALF_UP');
    const ebitda = sub(grossProfit, opex);

    const depreciation = round(mul(grossPpe, deprPct), scale, 'HALF_UP');
    const ebit = sub(ebitda, depreciation);
    const interestExpense = round(mul(debt, intRate), scale, 'HALF_UP');
    const ebt = sub(ebit, interestExpense);
    const taxExpense = ebt.gt(0) ? round(mul(ebt, taxRate), scale, 'HALF_UP') : new Decimal(0);
    const netIncome = sub(ebt, taxExpense);

    const nextWc = round(mul(revenue, wcPct), scale, 'HALF_UP');
    const deltaWc = sub(nextWc, wc);
    const capex = round(mul(revenue, capexPct), scale, 'HALF_UP');

    const nextGrossPpe = add(grossPpe, capex);
    const nextAccumDepr = add(accumDepr, depreciation);
    const nextNetPpe = sub(nextGrossPpe, nextAccumDepr);

    const nextDebt = add(debt, debtDelta);
    if (nextDebt.isNegative()) {
      throw new LrpCoreError(`Ending debt cannot become negative in FY${String(assumption.fiscalYear)}.`);
    }
    const nextCommonStock = add(commonStock, eqIssuance);
    const nextRetainedEarnings = sub(add(retainedEarnings, netIncome), dividends);

    const operatingCashFlow = sub(add(netIncome, depreciation), deltaWc);
    const investingCashFlow = negate(capex);
    const financingCashFlow = sub(add(debtDelta, eqIssuance), dividends);
    const netChangeInCash = add(add(operatingCashFlow, investingCashFlow), financingCashFlow);
    const openingCash = cash;
    const endingCash = add(openingCash, netChangeInCash);
    const freeCashFlow = sub(operatingCashFlow, capex);

    const totalAssets = add(add(endingCash, nextWc), nextNetPpe);
    const totalLiabilities = nextDebt;
    const totalEquity = add(nextCommonStock, nextRetainedEarnings);
    const imbalance = sub(totalAssets, add(totalLiabilities, totalEquity));
    const articulationValid = imbalance.isZero();
    if (!articulationValid) {
      allYearsArticulate = false;
    }

    projectedYears.push({
      fiscalYear: assumption.fiscalYear,
      revenue: formatScaled(revenue, scale),
      cogs: formatScaled(cogs, scale),
      grossProfit: formatScaled(grossProfit, scale),
      opex: formatScaled(opex, scale),
      ebitda: formatScaled(ebitda, scale),
      depreciation: formatScaled(depreciation, scale),
      ebit: formatScaled(ebit, scale),
      interestExpense: formatScaled(interestExpense, scale),
      ebt: formatScaled(ebt, scale),
      taxExpense: formatScaled(taxExpense, scale),
      netIncome: formatScaled(netIncome, scale),
      operatingCashFlow: formatScaled(operatingCashFlow, scale),
      investingCashFlow: formatScaled(investingCashFlow, scale),
      financingCashFlow: formatScaled(financingCashFlow, scale),
      netChangeInCash: formatScaled(netChangeInCash, scale),
      freeCashFlow: formatScaled(freeCashFlow, scale),
      openingCash: formatScaled(openingCash, scale),
      endingCash: formatScaled(endingCash, scale),
      workingCapital: formatScaled(nextWc, scale),
      grossPpe: formatScaled(nextGrossPpe, scale),
      accumDepr: formatScaled(nextAccumDepr, scale),
      netPpe: formatScaled(nextNetPpe, scale),
      totalAssets: formatScaled(totalAssets, scale),
      debt: formatScaled(nextDebt, scale),
      totalLiabilities: formatScaled(totalLiabilities, scale),
      commonStock: formatScaled(nextCommonStock, scale),
      retainedEarnings: formatScaled(nextRetainedEarnings, scale),
      totalEquity: formatScaled(totalEquity, scale),
      imbalance: formatScaled(imbalance, scale),
      articulationValid,
    });

    cumulativeRevenue = add(cumulativeRevenue, revenue);
    cumulativeEbitda = add(cumulativeEbitda, ebitda);
    cumulativeFcf = add(cumulativeFcf, freeCashFlow);

    prevRevenue = revenue;
    cash = endingCash;
    wc = nextWc;
    grossPpe = nextGrossPpe;
    accumDepr = nextAccumDepr;
    debt = nextDebt;
    commonStock = nextCommonStock;
    retainedEarnings = nextRetainedEarnings;
  }

  let revenueCagrPct: string | null = null;
  let revenueCagrDisplay = 'n/m';
  if (baseRevenue.gt(0) && prevRevenue.gt(0)) {
    const ratio = div(prevRevenue, baseRevenue, 12, 'HALF_UP');
    if (ratio !== null && ratio.gt(0)) {
      const exponent = div(new Decimal(1), new Decimal(horizon), 12, 'HALF_UP');
      if (exponent !== null) {
        const cagrRatio = ratio.pow(exponent).minus(1).times(100);
        const formatted = formatScaled(cagrRatio, 2);
        revenueCagrPct = formatted;
        revenueCagrDisplay = `${formatted}%`;
      }
    }
  }

  const lastYear = projectedYears[projectedYears.length - 1]!;
  const mdaBridge = buildCitedMdaBridge(baseRevenue, projectedYears, scale);

  return {
    planName: cleanName,
    horizonYears: horizon,
    currencyScale: scale,
    allYearsArticulate,
    totalCumulativeRevenue: formatScaled(cumulativeRevenue, scale),
    totalCumulativeEbitda: formatScaled(cumulativeEbitda, scale),
    totalCumulativeFreeCashFlow: formatScaled(cumulativeFcf, scale),
    terminalEndingCash: lastYear.endingCash,
    terminalNetPpe: lastYear.netPpe,
    terminalRetainedEarnings: lastYear.retainedEarnings,
    revenueCagrPct,
    revenueCagrDisplay,
    years: projectedYears,
    mdaBridge,
  };
}
