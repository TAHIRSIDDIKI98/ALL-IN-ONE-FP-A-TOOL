/**
 * M2 Semantic / Metric Layer & Reporting Engine (/core/metrics, MASTER_PROMPT §11.5).
 *
 * - METRIC_DEFINITIONS is the single source of truth (RPT1, K3): every metric is defined once
 *   by canonical key, formula, unit, format, basis, and phase, and referenced by key across
 *   Dashboards, Board Pack, and Report Builder.
 * - Pure Decimal evaluation via /core/money only (no JS floats, no Math.abs).
 * - Absent plans return `not_planned` ("not planned") and zero/non-positive denominators return
 *   `nm` ("n/m"), never fabricated zeros (§5.2 Null Law).
 * - Report Builder enforces 100.00% canonical citation coverage across `metric` and `statement_line`
 *   blocks (RPT4).
 */

import Decimal from 'decimal.js';
import { add, compare, div, money, mul, negate, round, serialize, sub } from '../money/index.js';
import { STATEMENT_LINE_MAP } from '../statements/index.js';

export type CurrencyScale = 0 | 2 | 3;
export type MetricCategory = 'profitability' | 'cash' | 'balance_sheet' | 'plan' | 'saas';
export type MetricUnit = 'currency' | 'percent' | 'ratio';
export type MetricFormat = 'currency' | 'percent' | 'multiple';
export type MetricBasis = 'ytd' | 'point_in_time';
export type MetricStatus = 'computed' | 'nm' | 'not_planned';

export type MetricKey =
  | 'pnl.revenue'
  | 'pnl.gross_profit'
  | 'pnl.gross_margin'
  | 'pnl.ebitda'
  | 'pnl.ebitda_margin'
  | 'pnl.net_income'
  | 'pnl.net_margin'
  | 'pnl.opex_ratio'
  | 'cf.operating_cash_flow'
  | 'cf.free_cash_flow'
  | 'cf.cash_conversion'
  | 'cf.ending_cash'
  | 'bs.total_assets'
  | 'bs.total_liabilities'
  | 'bs.total_equity'
  | 'bs.liabilities_to_equity'
  | 'plan.revenue_attainment'
  | 'plan.ebitda_attainment'
  | 'saas.arr'
  | 'saas.nrr_pct'
  | 'saas.grr_pct'
  | 'saas.logo_churn_pct'
  | 'saas.cac'
  | 'saas.ltv_to_cac'
  | 'saas.magic_number'
  | 'saas.rule_of_40';

export interface MetricDefinition {
  readonly key: MetricKey;
  readonly label: string;
  readonly category: MetricCategory;
  readonly formula: string;
  readonly sourceKeys: readonly string[];
  readonly boardPackKey: string | null;
  readonly unit: MetricUnit;
  readonly format: MetricFormat;
  readonly basis: MetricBasis;
  readonly phase: 'M2' | 'M3';
}

export const METRIC_DEFINITIONS: readonly MetricDefinition[] = [
  {
    key: 'pnl.revenue',
    label: 'Revenue (YTD)',
    category: 'profitability',
    formula: 'SUM(pl.revenue.*)',
    sourceKeys: ['pl.revenue.product', 'pl.revenue.service', 'pl.revenue.other'],
    boardPackKey: 'statement:pnl.revenue',
    unit: 'currency',
    format: 'currency',
    basis: 'ytd',
    phase: 'M2',
  },
  {
    key: 'pnl.gross_profit',
    label: 'Gross Profit',
    category: 'profitability',
    formula: 'pnl.revenue - SUM(pl.cogs.*)',
    sourceKeys: ['pl.revenue.product', 'pl.cogs.direct', 'pl.cogs.other'],
    boardPackKey: null,
    unit: 'currency',
    format: 'currency',
    basis: 'ytd',
    phase: 'M2',
  },
  {
    key: 'pnl.gross_margin',
    label: 'Gross Margin %',
    category: 'profitability',
    formula: '(pnl.gross_profit / pnl.revenue) * 100',
    sourceKeys: ['pl.revenue.product', 'pl.cogs.direct'],
    boardPackKey: null,
    unit: 'percent',
    format: 'percent',
    basis: 'ytd',
    phase: 'M2',
  },
  {
    key: 'pnl.ebitda',
    label: 'EBITDA',
    category: 'profitability',
    formula: 'pnl.gross_profit - SUM(pl.opex.*)',
    sourceKeys: ['pl.revenue.product', 'pl.cogs.direct', 'pl.opex.payroll', 'pl.opex.ga'],
    boardPackKey: null,
    unit: 'currency',
    format: 'currency',
    basis: 'ytd',
    phase: 'M2',
  },
  {
    key: 'pnl.ebitda_margin',
    label: 'EBITDA Margin %',
    category: 'profitability',
    formula: '(pnl.ebitda / pnl.revenue) * 100',
    sourceKeys: ['pl.revenue.product', 'pl.opex.payroll', 'pl.opex.ga'],
    boardPackKey: null,
    unit: 'percent',
    format: 'percent',
    basis: 'ytd',
    phase: 'M2',
  },
  {
    key: 'pnl.net_income',
    label: 'Net Income (YTD)',
    category: 'profitability',
    formula: 'pnl.ebit + pl.nonop.* - pl.tax.income_tax',
    sourceKeys: ['pl.revenue.product', 'pl.tax.income_tax'],
    boardPackKey: 'statement:pnl.netIncome',
    unit: 'currency',
    format: 'currency',
    basis: 'ytd',
    phase: 'M2',
  },
  {
    key: 'pnl.net_margin',
    label: 'Net Margin %',
    category: 'profitability',
    formula: '(pnl.net_income / pnl.revenue) * 100',
    sourceKeys: ['pl.revenue.product', 'pl.tax.income_tax'],
    boardPackKey: null,
    unit: 'percent',
    format: 'percent',
    basis: 'ytd',
    phase: 'M2',
  },
  {
    key: 'pnl.opex_ratio',
    label: 'OpEx Ratio %',
    category: 'profitability',
    formula: '(SUM(pl.opex.*) / pnl.revenue) * 100',
    sourceKeys: ['pl.opex.payroll', 'pl.opex.ga', 'pl.opex.sm', 'pl.opex.rd'],
    boardPackKey: null,
    unit: 'percent',
    format: 'percent',
    basis: 'ytd',
    phase: 'M2',
  },
  {
    key: 'cf.operating_cash_flow',
    label: 'Operating Cash Flow',
    category: 'cash',
    formula: 'cf.operating.net_income + cf.operating.da_addback + cf.operating.delta_wc',
    sourceKeys: ['cf.operating.net_income', 'cf.operating.da_addback', 'cf.operating.delta_wc'],
    boardPackKey: null,
    unit: 'currency',
    format: 'currency',
    basis: 'ytd',
    phase: 'M2',
  },
  {
    key: 'cf.free_cash_flow',
    label: 'Free Cash Flow',
    category: 'cash',
    formula: 'cf.operating_cash_flow + cf.investing.capex',
    sourceKeys: ['cf.operating.net_income', 'cf.investing.capex'],
    boardPackKey: null,
    unit: 'currency',
    format: 'currency',
    basis: 'ytd',
    phase: 'M2',
  },
  {
    key: 'cf.cash_conversion',
    label: 'Cash Conversion %',
    category: 'cash',
    formula: '(cf.operating_cash_flow / pnl.ebitda) * 100',
    sourceKeys: ['cf.operating.net_income', 'pl.opex.payroll'],
    boardPackKey: null,
    unit: 'percent',
    format: 'percent',
    basis: 'ytd',
    phase: 'M2',
  },
  {
    key: 'cf.ending_cash',
    label: 'Ending Cash',
    category: 'cash',
    formula: 'bs.asset.cash',
    sourceKeys: ['bs.asset.cash'],
    boardPackKey: 'statement:cf.endingCash',
    unit: 'currency',
    format: 'currency',
    basis: 'point_in_time',
    phase: 'M2',
  },
  {
    key: 'bs.total_assets',
    label: 'Total Assets',
    category: 'balance_sheet',
    formula: 'SUM(bs.asset.*)',
    sourceKeys: ['bs.asset.cash', 'bs.asset.ar', 'bs.asset.ppe_gross'],
    boardPackKey: 'statement:bs.totalAssets',
    unit: 'currency',
    format: 'currency',
    basis: 'point_in_time',
    phase: 'M2',
  },
  {
    key: 'bs.total_liabilities',
    label: 'Total Liabilities',
    category: 'balance_sheet',
    formula: 'SUM(bs.liability.*)',
    sourceKeys: ['bs.liability.ap', 'bs.liability.accrued', 'bs.liability.long_term_debt'],
    boardPackKey: null,
    unit: 'currency',
    format: 'currency',
    basis: 'point_in_time',
    phase: 'M2',
  },
  {
    key: 'bs.total_equity',
    label: 'Total Equity',
    category: 'balance_sheet',
    formula: 'SUM(bs.equity.*)',
    sourceKeys: ['bs.equity.common_stock', 'bs.equity.retained_earnings', 'bs.equity.current_net_income'],
    boardPackKey: null,
    unit: 'currency',
    format: 'currency',
    basis: 'point_in_time',
    phase: 'M2',
  },
  {
    key: 'bs.liabilities_to_equity',
    label: 'Liabilities / Equity',
    category: 'balance_sheet',
    formula: 'bs.total_liabilities / bs.total_equity',
    sourceKeys: ['bs.liability.ap', 'bs.equity.retained_earnings'],
    boardPackKey: null,
    unit: 'ratio',
    format: 'multiple',
    basis: 'point_in_time',
    phase: 'M2',
  },
  {
    key: 'plan.revenue_attainment',
    label: 'Revenue Plan Attainment %',
    category: 'plan',
    formula: '(pnl.revenue / plan.revenue) * 100',
    sourceKeys: ['pl.revenue.product', 'pl.revenue.service'],
    boardPackKey: null,
    unit: 'percent',
    format: 'percent',
    basis: 'ytd',
    phase: 'M2',
  },
  {
    key: 'plan.ebitda_attainment',
    label: 'EBITDA Plan Attainment %',
    category: 'plan',
    formula: '(pnl.ebitda / plan.ebitda) * 100',
    sourceKeys: ['pl.revenue.product', 'pl.cogs.direct', 'pl.opex.payroll'],
    boardPackKey: null,
    unit: 'percent',
    format: 'percent',
    basis: 'ytd',
    phase: 'M2',
  },
  {
    key: 'saas.arr',
    label: 'Ending ARR',
    category: 'saas',
    formula: 'SUM(saas_cohort_fact.ending_arr at latest period)',
    sourceKeys: ['pl.revenue.product'],
    boardPackKey: 'saas:saas.arr',
    unit: 'currency',
    format: 'currency',
    basis: 'point_in_time',
    phase: 'M3',
  },
  {
    key: 'saas.nrr_pct',
    label: 'Net Revenue Retention (NRR %)',
    category: 'saas',
    formula: '(retainedEndingArr / startingArr) * 100',
    sourceKeys: ['pl.revenue.product'],
    boardPackKey: 'saas:saas.nrr_pct',
    unit: 'percent',
    format: 'percent',
    basis: 'ytd',
    phase: 'M3',
  },
  {
    key: 'saas.grr_pct',
    label: 'Gross Revenue Retention (GRR %)',
    category: 'saas',
    formula: 'MIN(100, ((startingArr - contractionArr - churnArr) / startingArr) * 100)',
    sourceKeys: ['pl.revenue.product'],
    boardPackKey: 'saas:saas.grr_pct',
    unit: 'percent',
    format: 'percent',
    basis: 'ytd',
    phase: 'M3',
  },
  {
    key: 'saas.logo_churn_pct',
    label: 'Logo Churn %',
    category: 'saas',
    formula: '(churnedLogos / startingLogos) * 100',
    sourceKeys: ['pl.revenue.product'],
    boardPackKey: 'saas:saas.logo_churn_pct',
    unit: 'percent',
    format: 'percent',
    basis: 'ytd',
    phase: 'M3',
  },
  {
    key: 'saas.cac',
    label: 'Customer Acquisition Cost (CAC)',
    category: 'saas',
    formula: 'smExpense / newLogos',
    sourceKeys: ['pl.opex.sm'],
    boardPackKey: 'saas:saas.cac',
    unit: 'currency',
    format: 'currency',
    basis: 'ytd',
    phase: 'M3',
  },
  {
    key: 'saas.ltv_to_cac',
    label: 'LTV : CAC Ratio',
    category: 'saas',
    formula: '((ARPA * grossMarginPct) / logoChurnPct) / CAC',
    sourceKeys: ['pl.revenue.product', 'pl.opex.sm'],
    boardPackKey: 'saas:saas.ltv_to_cac',
    unit: 'ratio',
    format: 'multiple',
    basis: 'ytd',
    phase: 'M3',
  },
  {
    key: 'saas.magic_number',
    label: 'SaaS Magic Number',
    category: 'saas',
    formula: '(netNewArr * 4) / priorQuarterSmSpend',
    sourceKeys: ['pl.revenue.product', 'pl.opex.sm'],
    boardPackKey: 'saas:saas.magic_number',
    unit: 'ratio',
    format: 'multiple',
    basis: 'ytd',
    phase: 'M3',
  },
  {
    key: 'saas.rule_of_40',
    label: 'Rule of 40 %',
    category: 'saas',
    formula: 'arrGrowthPct + fcfMarginPct',
    sourceKeys: ['pl.revenue.product', 'pl.opex.sm'],
    boardPackKey: 'saas:saas.rule_of_40',
    unit: 'percent',
    format: 'percent',
    basis: 'ytd',
    phase: 'M3',
  },
];

export const METRIC_CATALOG_BY_KEY: ReadonlyMap<MetricKey, MetricDefinition> = new Map(
  METRIC_DEFINITIONS.map((def) => [def.key, def]),
);

export interface EvaluatedKpi extends MetricDefinition {
  readonly value: string | null;
  readonly formattedValue: string;
  readonly status: MetricStatus;
}

export class SaasCoreError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 422) {
    super(message);
    this.code = code;
    this.status = status;
    Object.setPrototypeOf(this, SaasCoreError.prototype);
  }
}

export interface SaasCohortFactInput {
  readonly id?: string | undefined;
  readonly cohortMonth: string;
  readonly periodCode: string;
  readonly startingArr: string;
  readonly expansionArr: string;
  readonly contractionArr: string;
  readonly churnArr: string;
  readonly endingArr?: string | undefined;
  readonly startingLogos: number;
  readonly newLogos: number;
  readonly churnedLogos: number;
}

export interface SaasFinancialContext {
  readonly smExpense: string;
  readonly priorQuarterSmSpend: string;
  readonly priorArr?: string | undefined;
  readonly grossMarginPct: string;
  readonly fcfMarginPct: string | null;
}

export interface SaasCohortPeriodSummary {
  readonly periodCode: string;
  readonly startingArr: string;
  readonly expansionArr: string;
  readonly contractionArr: string;
  readonly churnArr: string;
  readonly endingArr: string;
  readonly retainedEndingArr: string;
  readonly startingLogos: number;
  readonly newLogos: number;
  readonly churnedLogos: number;
  readonly endingLogos: number;
}

export interface SaasMetricsSummary {
  readonly hasData: boolean;
  readonly currencyScale: CurrencyScale;
  readonly latestPeriodCode: string | null;
  readonly totalEndingArr: string;
  readonly netNewArr: string;
  readonly nrrPct: string | null;
  readonly grrPct: string | null;
  readonly logoChurnPct: string | null;
  readonly cac: string | null;
  readonly ltv: string | null;
  readonly ltvToCac: string | null;
  readonly magicNumber: string | null;
  readonly ruleOf40: string | null;
  readonly periods: readonly SaasCohortPeriodSummary[];
}

function parseSaasPeriodIndex(code: string): number {
  const m = /^P(\d{2})$/.exec(code.trim());
  if (!m) {
    throw new SaasCoreError('VALIDATION_FAILED', `Invalid SaaS period code "${code}".`);
  }
  return Number.parseInt(m[1]!, 10);
}

/**
 * Pure Decimal evaluation of SaaS Cohort ARR retention, NRR/GRR, Logo Churn, CAC, LTV:CAC,
 * Magic Number, and Rule of 40 (`SPEC.md §7.8`, `DEC-031`).
 */
export function computeSaasCohortMetrics(
  cohorts: readonly SaasCohortFactInput[],
  financialContext: SaasFinancialContext,
  currencyScale: CurrencyScale = 2,
): SaasMetricsSummary {
  if (currencyScale !== 0 && currencyScale !== 2 && currencyScale !== 3) {
    throw new SaasCoreError(
      'VALIDATION_FAILED',
      `Unsupported currency scale ${String(currencyScale)}.`,
    );
  }

  const seenKeys = new Set<string>();
  const periodMap = new Map<
    string,
    {
      startingArr: Decimal;
      expansionArr: Decimal;
      contractionArr: Decimal;
      churnArr: Decimal;
      endingArr: Decimal;
      retainedStartingArr: Decimal;
      retainedContractionArr: Decimal;
      retainedChurnArr: Decimal;
      retainedEndingArr: Decimal;
      startingLogos: number;
      newLogos: number;
      churnedLogos: number;
    }
  >();

  for (const row of cohorts) {
    if (!/^\d{4}-\d{2}$/.test(row.cohortMonth)) {
      throw new SaasCoreError('VALIDATION_FAILED', `Invalid cohortMonth "${row.cohortMonth}".`);
    }
    parseSaasPeriodIndex(row.periodCode);
    const dedupeKey = `${row.cohortMonth}::${row.periodCode}`;
    if (seenKeys.has(dedupeKey)) {
      throw new SaasCoreError(
        'VALIDATION_FAILED',
        `Duplicate SaaS cohort fact (${row.cohortMonth}, ${row.periodCode}).`,
      );
    }
    seenKeys.add(dedupeKey);

    const startArr = money(row.startingArr);
    const expArr = money(row.expansionArr);
    const contArr = money(row.contractionArr);
    const churnArr = money(row.churnArr);
    if (startArr.lt(0) || expArr.lt(0) || contArr.lt(0) || churnArr.lt(0)) {
      throw new SaasCoreError(
        'VALIDATION_FAILED',
        `Cohort ${row.cohortMonth}/${row.periodCode}: ARR components cannot be negative.`,
      );
    }
    if (
      !Number.isInteger(row.startingLogos) ||
      !Number.isInteger(row.newLogos) ||
      !Number.isInteger(row.churnedLogos) ||
      row.startingLogos < 0 ||
      row.newLogos < 0 ||
      row.churnedLogos < 0
    ) {
      throw new SaasCoreError(
        'VALIDATION_FAILED',
        `Cohort ${row.cohortMonth}/${row.periodCode}: logo counts must be non-negative integers.`,
      );
    }
    if (row.churnedLogos > row.startingLogos) {
      throw new SaasCoreError(
        'VALIDATION_FAILED',
        `Cohort ${row.cohortMonth}/${row.periodCode}: churnedLogos (${String(row.churnedLogos)}) cannot exceed startingLogos (${String(row.startingLogos)}).`,
      );
    }

    const computedEnding = sub(add(startArr, expArr), add(contArr, churnArr));
    if (computedEnding.lt(0)) {
      throw new SaasCoreError(
        'VALIDATION_FAILED',
        `Cohort ${row.cohortMonth}/${row.periodCode}: churn & contraction exceed starting + expansion ARR.`,
      );
    }
    if (row.endingArr !== undefined) {
      const suppliedEnd = round(money(row.endingArr), currencyScale, 'HALF_UP');
      const roundedComp = round(computedEnding, currencyScale, 'HALF_UP');
      if (!suppliedEnd.eq(roundedComp)) {
        throw new SaasCoreError(
          'VALIDATION_FAILED',
          `Cohort ${row.cohortMonth}/${row.periodCode}: endingArr (${row.endingArr}) does not articulate with starting + expansion - contraction - churn (${serialize(roundedComp, currencyScale)}).`,
        );
      }
    }

    if (!periodMap.has(row.periodCode)) {
      periodMap.set(row.periodCode, {
        startingArr: money('0'),
        expansionArr: money('0'),
        contractionArr: money('0'),
        churnArr: money('0'),
        endingArr: money('0'),
        retainedStartingArr: money('0'),
        retainedContractionArr: money('0'),
        retainedChurnArr: money('0'),
        retainedEndingArr: money('0'),
        startingLogos: 0,
        newLogos: 0,
        churnedLogos: 0,
      });
    }
    const agg = periodMap.get(row.periodCode)!;
    agg.startingArr = add(agg.startingArr, startArr);
    agg.expansionArr = add(agg.expansionArr, expArr);
    agg.contractionArr = add(agg.contractionArr, contArr);
    agg.churnArr = add(agg.churnArr, churnArr);
    agg.endingArr = add(agg.endingArr, computedEnding);
    if (startArr.gt(0)) {
      agg.retainedStartingArr = add(agg.retainedStartingArr, startArr);
      agg.retainedContractionArr = add(agg.retainedContractionArr, contArr);
      agg.retainedChurnArr = add(agg.retainedChurnArr, churnArr);
      agg.retainedEndingArr = add(agg.retainedEndingArr, computedEnding);
    }
    agg.startingLogos = agg.startingLogos + row.startingLogos;
    agg.newLogos = agg.newLogos + row.newLogos;
    agg.churnedLogos = agg.churnedLogos + row.churnedLogos;
  }

  if (cohorts.length === 0) {
    const zero = serialize(money('0'), currencyScale);
    return {
      hasData: false,
      currencyScale,
      latestPeriodCode: null,
      totalEndingArr: zero,
      netNewArr: zero,
      nrrPct: null,
      grrPct: null,
      logoChurnPct: null,
      cac: null,
      ltv: null,
      ltvToCac: null,
      magicNumber: null,
      ruleOf40: null,
      periods: [],
    };
  }

  const sortedCodes = [...periodMap.keys()].sort(
    (a, b) => parseSaasPeriodIndex(a) - parseSaasPeriodIndex(b),
  );
  const periodSummaries: SaasCohortPeriodSummary[] = [];
  let totalNetNewArr = money('0');
  let totalNewLogos = money('0');

  for (const code of sortedCodes) {
    const agg = periodMap.get(code)!;
    const endingLogosDec = sub(
      add(new Decimal(agg.startingLogos), new Decimal(agg.newLogos)),
      new Decimal(agg.churnedLogos),
    );
    const endingLogos = Number.parseInt(endingLogosDec.toFixed(0), 10);
    totalNetNewArr = add(totalNetNewArr, sub(agg.endingArr, agg.startingArr));
    totalNewLogos = add(totalNewLogos, new Decimal(agg.newLogos));
    periodSummaries.push({
      periodCode: code,
      startingArr: serialize(round(agg.startingArr, currencyScale, 'HALF_UP'), currencyScale),
      expansionArr: serialize(round(agg.expansionArr, currencyScale, 'HALF_UP'), currencyScale),
      contractionArr: serialize(round(agg.contractionArr, currencyScale, 'HALF_UP'), currencyScale),
      churnArr: serialize(round(agg.churnArr, currencyScale, 'HALF_UP'), currencyScale),
      endingArr: serialize(round(agg.endingArr, currencyScale, 'HALF_UP'), currencyScale),
      retainedEndingArr: serialize(round(agg.retainedEndingArr, currencyScale, 'HALF_UP'), currencyScale),
      startingLogos: agg.startingLogos,
      newLogos: agg.newLogos,
      churnedLogos: agg.churnedLogos,
      endingLogos,
    });
  }

  const firstCode = sortedCodes[0]!;
  const latestCode = sortedCodes[sortedCodes.length - 1]!;
  const firstAgg = periodMap.get(firstCode)!;
  const latestAgg = periodMap.get(latestCode)!;
  const latestSummary = periodSummaries[periodSummaries.length - 1]!;

  let nrrPct: string | null = null;
  let grrPct: string | null = null;
  if (latestAgg.retainedStartingArr.gt(0)) {
    const nrrDiv = div(latestAgg.retainedEndingArr, latestAgg.retainedStartingArr, 8, 'HALF_UP');
    if (nrrDiv !== null) {
      nrrPct = serialize(round(mul(nrrDiv, money('100')), 2, 'HALF_UP'), 2);
    }
    const grossRetained = sub(
      latestAgg.retainedStartingArr,
      add(latestAgg.retainedContractionArr, latestAgg.retainedChurnArr),
    );
    const grrDiv = div(grossRetained, latestAgg.retainedStartingArr, 8, 'HALF_UP');
    if (grrDiv !== null) {
      const rawGrr = round(mul(grrDiv, money('100')), 2, 'HALF_UP');
      const clampedGrr = rawGrr.gt(money('100')) ? money('100') : rawGrr;
      grrPct = serialize(clampedGrr, 2);
    }
  }

  let logoChurnPct: string | null = null;
  if (latestAgg.startingLogos > 0) {
    const churnDiv = div(
      new Decimal(latestAgg.churnedLogos),
      new Decimal(latestAgg.startingLogos),
      8,
      'HALF_UP',
    );
    if (churnDiv !== null) {
      logoChurnPct = serialize(round(mul(churnDiv, money('100')), 2, 'HALF_UP'), 2);
    }
  }

  const smExpenseDec = money(financialContext.smExpense);
  let cac: string | null = null;
  if (totalNewLogos.gt(0) && smExpenseDec.gte(0)) {
    const cacDiv = div(smExpenseDec, totalNewLogos, 6, 'HALF_UP');
    if (cacDiv !== null) {
      cac = serialize(round(cacDiv, currencyScale, 'HALF_UP'), currencyScale);
    }
  }

  let ltv: string | null = null;
  let ltvToCac: string | null = null;
  const gmPctDec = money(financialContext.grossMarginPct);
  if (
    latestSummary.endingLogos > 0 &&
    gmPctDec.gt(0) &&
    logoChurnPct !== null &&
    money(logoChurnPct).gt(0)
  ) {
    const arpa = div(latestAgg.endingArr, new Decimal(latestSummary.endingLogos), 8, 'HALF_UP');
    const gmRatio = div(gmPctDec, money('100'), 8, 'HALF_UP');
    const churnRatio = div(money(logoChurnPct), money('100'), 8, 'HALF_UP');
    if (arpa !== null && gmRatio !== null && churnRatio !== null && churnRatio.gt(0)) {
      const rawLtv = div(mul(arpa, gmRatio), churnRatio, 6, 'HALF_UP');
      if (rawLtv !== null) {
        const roundedLtv = round(rawLtv, currencyScale, 'HALF_UP');
        ltv = serialize(roundedLtv, currencyScale);
        if (cac !== null && money(cac).gt(0)) {
          const ratio = div(roundedLtv, money(cac), 6, 'HALF_UP');
          if (ratio !== null) {
            ltvToCac = serialize(round(ratio, 2, 'HALF_UP'), 2);
          }
        }
      }
    }
  }

  let magicNumber: string | null = null;
  const priorSmDec = money(financialContext.priorQuarterSmSpend);
  if (priorSmDec.gt(0)) {
    const magicDiv = div(mul(totalNetNewArr, money('4')), priorSmDec, 6, 'HALF_UP');
    if (magicDiv !== null) {
      magicNumber = serialize(round(magicDiv, 2, 'HALF_UP'), 2);
    }
  }

  let ruleOf40: string | null = null;
  const baselineArr =
    financialContext.priorArr !== undefined ? money(financialContext.priorArr) : firstAgg.startingArr;
  if (baselineArr.gt(0) && financialContext.fcfMarginPct !== null) {
    const growthDiv = div(sub(latestAgg.endingArr, baselineArr), baselineArr, 8, 'HALF_UP');
    if (growthDiv !== null) {
      const arrGrowthPct = mul(growthDiv, money('100'));
      const sumR40 = add(arrGrowthPct, money(financialContext.fcfMarginPct));
      ruleOf40 = serialize(round(sumR40, 2, 'HALF_UP'), 2);
    }
  }

  return {
    hasData: true,
    currencyScale,
    latestPeriodCode: latestCode,
    totalEndingArr: latestSummary.endingArr,
    netNewArr: serialize(round(totalNetNewArr, currencyScale, 'HALF_UP'), currencyScale),
    nrrPct,
    grrPct,
    logoChurnPct,
    cac,
    ltv,
    ltvToCac,
    magicNumber,
    ruleOf40,
    periods: periodSummaries,
  };
}

export interface KpiEvaluationInput {
  readonly currencyScale: CurrencyScale;
  readonly hasPlan: boolean;
  readonly pnl: {
    readonly revenue: Decimal | string;
    readonly cogs: Decimal | string;
    readonly grossProfit: Decimal | string;
    readonly opex: Decimal | string;
    readonly ebitda: Decimal | string;
    readonly netIncome: Decimal | string;
  };
  readonly balanceSheet: {
    readonly totalAssets: Decimal | string;
    readonly totalLiabilities: Decimal | string;
    readonly totalEquity: Decimal | string;
    readonly cashBalance: Decimal | string;
  };
  readonly cashFlow: {
    readonly operatingCashFlow: Decimal | string;
    readonly freeCashFlow: Decimal | string;
    readonly endingCash: Decimal | string;
  };
  readonly plan?: {
    readonly revenue: Decimal | string | null;
    readonly ebitda: Decimal | string | null;
  };
  readonly saasSummary?: SaasMetricsSummary | null;
}

export interface KpiLibraryResult {
  readonly currencyScale: CurrencyScale;
  readonly kpis: readonly EvaluatedKpi[];
  readonly byKey: Readonly<Record<string, EvaluatedKpi>>;
}

function asDecimal(val: Decimal | string): Decimal {
  return typeof val === 'string' ? money(val) : val;
}

function evalCurrencyKpi(
  def: MetricDefinition,
  val: Decimal,
  scale: CurrencyScale,
): EvaluatedKpi {
  const formatted = serialize(val, scale);
  return {
    ...def,
    value: formatted,
    formattedValue: formatted,
    status: 'computed',
  };
}

function evalPercentRatioKpi(
  def: MetricDefinition,
  numerator: Decimal,
  denominator: Decimal,
): EvaluatedKpi {
  if (denominator.lte(money('0'))) {
    return {
      ...def,
      value: null,
      formattedValue: 'n/m',
      status: 'nm',
    };
  }
  const quotient = div(numerator, denominator, 12, 'HALF_UP');
  if (quotient === null) {
    return { ...def, value: null, formattedValue: 'n/m', status: 'nm' };
  }
  const pct = mul(quotient, money('100'));
  const formattedNum = serialize(pct, 2);
  return {
    ...def,
    value: formattedNum,
    formattedValue: `${formattedNum}%`,
    status: 'computed',
  };
}

function evalMultipleKpi(
  def: MetricDefinition,
  numerator: Decimal,
  denominator: Decimal,
): EvaluatedKpi {
  if (denominator.lte(money('0'))) {
    return {
      ...def,
      value: null,
      formattedValue: 'n/m',
      status: 'nm',
    };
  }
  const ratio = div(numerator, denominator, 2, 'HALF_UP');
  if (ratio === null) {
    return { ...def, value: null, formattedValue: 'n/m', status: 'nm' };
  }
  const formattedNum = serialize(ratio, 2);
  return {
    ...def,
    value: formattedNum,
    formattedValue: `${formattedNum}x`,
    status: 'computed',
  };
}

function evalPlanAttainmentKpi(
  def: MetricDefinition,
  hasPlan: boolean,
  actual: Decimal,
  planned: Decimal | string | null | undefined,
): EvaluatedKpi {
  if (!hasPlan || planned === null || planned === undefined) {
    return {
      ...def,
      value: null,
      formattedValue: 'not planned',
      status: 'not_planned',
    };
  }
  const planDec = asDecimal(planned);
  if (planDec.lte(money('0'))) {
    return {
      ...def,
      value: null,
      formattedValue: 'n/m',
      status: 'nm',
    };
  }
  return evalPercentRatioKpi(def, actual, planDec);
}

function evalSaasMetric(
  def: MetricDefinition,
  saasSummary: SaasMetricsSummary | null | undefined,
  rawVal: string | null,
  suffix: '' | '%' | 'x',
): EvaluatedKpi {
  if (saasSummary === null || saasSummary === undefined || !saasSummary.hasData) {
    return {
      ...def,
      value: null,
      formattedValue: 'not planned',
      status: 'not_planned',
    };
  }
  if (rawVal === null) {
    return {
      ...def,
      value: null,
      formattedValue: 'n/m',
      status: 'nm',
    };
  }
  return {
    ...def,
    value: rawVal,
    formattedValue: `${rawVal}${suffix}`,
    status: 'computed',
  };
}

export function evaluateKpiLibrary(input: KpiEvaluationInput): KpiLibraryResult {
  const scale = input.currencyScale;
  const revenue = asDecimal(input.pnl.revenue);
  const grossProfit = asDecimal(input.pnl.grossProfit);
  const opex = asDecimal(input.pnl.opex);
  const ebitda = asDecimal(input.pnl.ebitda);
  const netIncome = asDecimal(input.pnl.netIncome);

  const totalAssets = asDecimal(input.balanceSheet.totalAssets);
  const totalLiabilities = asDecimal(input.balanceSheet.totalLiabilities);
  const totalEquity = asDecimal(input.balanceSheet.totalEquity);

  const operatingCashFlow = asDecimal(input.cashFlow.operatingCashFlow);
  const freeCashFlow = asDecimal(input.cashFlow.freeCashFlow);
  const endingCash = asDecimal(input.cashFlow.endingCash);
  const saas = input.saasSummary ?? null;

  const computedByKey: Record<MetricKey, EvaluatedKpi> = {
    'pnl.revenue': evalCurrencyKpi(METRIC_CATALOG_BY_KEY.get('pnl.revenue')!, revenue, scale),
    'pnl.gross_profit': evalCurrencyKpi(METRIC_CATALOG_BY_KEY.get('pnl.gross_profit')!, grossProfit, scale),
    'pnl.gross_margin': evalPercentRatioKpi(METRIC_CATALOG_BY_KEY.get('pnl.gross_margin')!, grossProfit, revenue),
    'pnl.ebitda': evalCurrencyKpi(METRIC_CATALOG_BY_KEY.get('pnl.ebitda')!, ebitda, scale),
    'pnl.ebitda_margin': evalPercentRatioKpi(METRIC_CATALOG_BY_KEY.get('pnl.ebitda_margin')!, ebitda, revenue),
    'pnl.net_income': evalCurrencyKpi(METRIC_CATALOG_BY_KEY.get('pnl.net_income')!, netIncome, scale),
    'pnl.net_margin': evalPercentRatioKpi(METRIC_CATALOG_BY_KEY.get('pnl.net_margin')!, netIncome, revenue),
    'pnl.opex_ratio': evalPercentRatioKpi(METRIC_CATALOG_BY_KEY.get('pnl.opex_ratio')!, opex, revenue),
    'cf.operating_cash_flow': evalCurrencyKpi(
      METRIC_CATALOG_BY_KEY.get('cf.operating_cash_flow')!,
      operatingCashFlow,
      scale,
    ),
    'cf.free_cash_flow': evalCurrencyKpi(METRIC_CATALOG_BY_KEY.get('cf.free_cash_flow')!, freeCashFlow, scale),
    'cf.cash_conversion': evalPercentRatioKpi(
      METRIC_CATALOG_BY_KEY.get('cf.cash_conversion')!,
      operatingCashFlow,
      ebitda,
    ),
    'cf.ending_cash': evalCurrencyKpi(METRIC_CATALOG_BY_KEY.get('cf.ending_cash')!, endingCash, scale),
    'bs.total_assets': evalCurrencyKpi(METRIC_CATALOG_BY_KEY.get('bs.total_assets')!, totalAssets, scale),
    'bs.total_liabilities': evalCurrencyKpi(
      METRIC_CATALOG_BY_KEY.get('bs.total_liabilities')!,
      totalLiabilities,
      scale,
    ),
    'bs.total_equity': evalCurrencyKpi(METRIC_CATALOG_BY_KEY.get('bs.total_equity')!, totalEquity, scale),
    'bs.liabilities_to_equity': evalMultipleKpi(
      METRIC_CATALOG_BY_KEY.get('bs.liabilities_to_equity')!,
      totalLiabilities,
      totalEquity,
    ),
    'plan.revenue_attainment': evalPlanAttainmentKpi(
      METRIC_CATALOG_BY_KEY.get('plan.revenue_attainment')!,
      input.hasPlan,
      revenue,
      input.plan?.revenue,
    ),
    'plan.ebitda_attainment': evalPlanAttainmentKpi(
      METRIC_CATALOG_BY_KEY.get('plan.ebitda_attainment')!,
      input.hasPlan,
      ebitda,
      input.plan?.ebitda,
    ),
    'saas.arr': evalSaasMetric(
      METRIC_CATALOG_BY_KEY.get('saas.arr')!,
      saas,
      saas?.totalEndingArr ?? null,
      '',
    ),
    'saas.nrr_pct': evalSaasMetric(
      METRIC_CATALOG_BY_KEY.get('saas.nrr_pct')!,
      saas,
      saas?.nrrPct ?? null,
      '%',
    ),
    'saas.grr_pct': evalSaasMetric(
      METRIC_CATALOG_BY_KEY.get('saas.grr_pct')!,
      saas,
      saas?.grrPct ?? null,
      '%',
    ),
    'saas.logo_churn_pct': evalSaasMetric(
      METRIC_CATALOG_BY_KEY.get('saas.logo_churn_pct')!,
      saas,
      saas?.logoChurnPct ?? null,
      '%',
    ),
    'saas.cac': evalSaasMetric(
      METRIC_CATALOG_BY_KEY.get('saas.cac')!,
      saas,
      saas?.cac ?? null,
      '',
    ),
    'saas.ltv_to_cac': evalSaasMetric(
      METRIC_CATALOG_BY_KEY.get('saas.ltv_to_cac')!,
      saas,
      saas?.ltvToCac ?? null,
      'x',
    ),
    'saas.magic_number': evalSaasMetric(
      METRIC_CATALOG_BY_KEY.get('saas.magic_number')!,
      saas,
      saas?.magicNumber ?? null,
      'x',
    ),
    'saas.rule_of_40': evalSaasMetric(
      METRIC_CATALOG_BY_KEY.get('saas.rule_of_40')!,
      saas,
      saas?.ruleOf40 ?? null,
      '%',
    ),
  };

  const kpis = METRIC_DEFINITIONS.map((def) => computedByKey[def.key]);
  return {
    currencyScale: scale,
    kpis,
    byKey: computedByKey,
  };
}

export interface PeriodTrendInput {
  readonly periodCode: string;
  readonly periodNo: number;
  readonly fiscalYear: number;
  readonly revenue: Decimal;
  readonly ebitda: Decimal;
  readonly netIncome: Decimal;
  readonly operatingCashFlow: Decimal;
  readonly endingCash: Decimal;
}

export interface DashboardTrendPoint {
  readonly periodCode: string;
  readonly periodNo: number;
  readonly fiscalYear: number;
  readonly revenue: string;
  readonly ebitda: string;
  readonly netIncome: string;
  readonly operatingCashFlow: string;
  readonly endingCash: string;
  readonly revenueBarPct: number;
  readonly ebitdaBarPct: number;
  readonly cashBarPct: number;
  readonly ebitdaPositive: boolean;
  readonly cashPositive: boolean;
}

function magnitudeOf(val: Decimal): Decimal {
  return val.isNegative() ? negate(val) : val;
}

function scaledBarPct(val: Decimal, maxMagnitude: Decimal): number {
  if (maxMagnitude.lte(money('0'))) return 0;
  const mag = magnitudeOf(val);
  if (mag.lte(money('0'))) return 0;
  const quotient = div(mag, maxMagnitude, 6, 'HALF_UP');
  if (quotient === null) return 0;
  const pct = mul(quotient, money('100')).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  const clamped = compare(pct, money('100')) > 0 ? money('100') : pct;
  return Number.parseInt(clamped.toFixed(0), 10);
}

/**
 * Pure period trend series with server-computed Decimal chart percentages (`0..100`) so browser
 * charts never parse or scale monetary strings (§5.2 E11).
 */
export function buildKpiTrendSeries(
  periods: readonly PeriodTrendInput[],
  currencyScale: CurrencyScale,
): readonly DashboardTrendPoint[] {
  let maxMagnitude = money('0');
  for (const p of periods) {
    const revMag = magnitudeOf(p.revenue);
    const ebitdaMag = magnitudeOf(p.ebitda);
    const cashMag = magnitudeOf(p.endingCash);
    if (compare(revMag, maxMagnitude) > 0) maxMagnitude = revMag;
    if (compare(ebitdaMag, maxMagnitude) > 0) maxMagnitude = ebitdaMag;
    if (compare(cashMag, maxMagnitude) > 0) maxMagnitude = cashMag;
  }

  return periods.map((p) => ({
    periodCode: p.periodCode,
    periodNo: p.periodNo,
    fiscalYear: p.fiscalYear,
    revenue: serialize(p.revenue, currencyScale),
    ebitda: serialize(p.ebitda, currencyScale),
    netIncome: serialize(p.netIncome, currencyScale),
    operatingCashFlow: serialize(p.operatingCashFlow, currencyScale),
    endingCash: serialize(p.endingCash, currencyScale),
    revenueBarPct: scaledBarPct(p.revenue, maxMagnitude),
    ebitdaBarPct: scaledBarPct(p.ebitda, maxMagnitude),
    cashBarPct: scaledBarPct(p.endingCash, maxMagnitude),
    ebitdaPositive: !p.ebitda.isNegative(),
    cashPositive: !p.endingCash.isNegative(),
  }));
}

export type ReportTemplateId = 'executive_summary' | 'cash_and_runway' | 'plan_performance';

export interface ReportBlockSpec {
  readonly id: string;
  readonly kind: 'metric' | 'statement_line';
  readonly title: string;
  readonly citationKey: string;
}

export interface ReportTemplateDefinition {
  readonly id: ReportTemplateId;
  readonly label: string;
  readonly blocks: readonly ReportBlockSpec[];
}

export const REPORT_TEMPLATES: Readonly<Record<ReportTemplateId, ReportTemplateDefinition>> = {
  executive_summary: {
    id: 'executive_summary',
    label: 'Executive Summary Pack',
    blocks: [
      { id: 'exec-rev', kind: 'metric', title: 'YTD Revenue', citationKey: 'pnl.revenue' },
      { id: 'exec-gm', kind: 'metric', title: 'Gross Margin', citationKey: 'pnl.gross_margin' },
      { id: 'exec-ebitda', kind: 'metric', title: 'EBITDA', citationKey: 'pnl.ebitda' },
      { id: 'exec-ni', kind: 'metric', title: 'Net Income', citationKey: 'pnl.net_income' },
      { id: 'exec-prod-rev', kind: 'statement_line', title: 'Product Revenue Line', citationKey: 'pl.revenue.product' },
      { id: 'exec-cash', kind: 'statement_line', title: 'Cash & Equivalents Line', citationKey: 'bs.asset.cash' },
    ],
  },
  cash_and_runway: {
    id: 'cash_and_runway',
    label: 'Cash & Liquidity Brief',
    blocks: [
      { id: 'cash-ocf', kind: 'metric', title: 'Operating Cash Flow', citationKey: 'cf.operating_cash_flow' },
      { id: 'cash-fcf', kind: 'metric', title: 'Free Cash Flow', citationKey: 'cf.free_cash_flow' },
      { id: 'cash-conv', kind: 'metric', title: 'EBITDA Cash Conversion', citationKey: 'cf.cash_conversion' },
      { id: 'cash-end', kind: 'metric', title: 'Ending Cash Balance', citationKey: 'cf.ending_cash' },
      { id: 'cash-ar', kind: 'statement_line', title: 'Accounts Receivable', citationKey: 'bs.asset.ar' },
      { id: 'cash-ap', kind: 'statement_line', title: 'Accounts Payable', citationKey: 'bs.liability.ap' },
    ],
  },
  plan_performance: {
    id: 'plan_performance',
    label: 'Plan & Operating Leverage Review',
    blocks: [
      { id: 'plan-rev-att', kind: 'metric', title: 'Revenue Plan Attainment', citationKey: 'plan.revenue_attainment' },
      { id: 'plan-ebitda-att', kind: 'metric', title: 'EBITDA Plan Attainment', citationKey: 'plan.ebitda_attainment' },
      { id: 'plan-opex-ratio', kind: 'metric', title: 'OpEx Share of Revenue', citationKey: 'pnl.opex_ratio' },
      { id: 'plan-lev', kind: 'metric', title: 'Liabilities to Equity', citationKey: 'bs.liabilities_to_equity' },
      { id: 'plan-payroll', kind: 'statement_line', title: 'Payroll & Benefits Line', citationKey: 'pl.opex.payroll' },
      { id: 'plan-ga', kind: 'statement_line', title: 'General & Administrative Line', citationKey: 'pl.opex.ga' },
    ],
  },
};

export interface EvaluatedReportBlock {
  readonly id: string;
  readonly kind: 'metric' | 'statement_line';
  readonly title: string;
  readonly citationKey: string;
  readonly unit: MetricUnit;
  readonly value: string | null;
  readonly formattedValue: string;
  readonly status: MetricStatus;
  readonly cited: boolean;
}

export interface EvaluatedReportBuilder {
  readonly templateId: ReportTemplateId;
  readonly templateLabel: string;
  readonly blockCount: number;
  readonly citedBlockCount: number;
  readonly unlinkedBlockCount: number;
  readonly citationCoveragePct: string;
  readonly blocks: readonly EvaluatedReportBlock[];
}

export function buildReportBlocks(params: {
  readonly templateId: ReportTemplateId;
  readonly kpiLibrary: KpiLibraryResult;
  readonly statementLinesByKey: ReadonlyMap<string, Decimal>;
  readonly customBlocks?: readonly ReportBlockSpec[];
}): EvaluatedReportBuilder {
  const template = REPORT_TEMPLATES[params.templateId];
  const specs = params.customBlocks ?? template.blocks;
  const blocks: EvaluatedReportBlock[] = [];

  for (const spec of specs) {
    if (spec.kind === 'metric') {
      const kpi = params.kpiLibrary.byKey[spec.citationKey];
      if (kpi === undefined || !METRIC_CATALOG_BY_KEY.has(spec.citationKey as MetricKey)) {
        throw new Error(`UNKNOWN_REPORT_CITATION:metric:${spec.citationKey}`);
      }
      blocks.push({
        id: spec.id,
        kind: 'metric',
        title: spec.title,
        citationKey: spec.citationKey,
        unit: kpi.unit,
        value: kpi.value,
        formattedValue: kpi.formattedValue,
        status: kpi.status,
        cited: true,
      });
    } else {
      if (!STATEMENT_LINE_MAP.has(spec.citationKey)) {
        throw new Error(`UNKNOWN_REPORT_CITATION:statement_line:${spec.citationKey}`);
      }
      const lineValue = params.statementLinesByKey.get(spec.citationKey) ?? money('0');
      const serialized = serialize(lineValue, params.kpiLibrary.currencyScale);
      blocks.push({
        id: spec.id,
        kind: 'statement_line',
        title: spec.title,
        citationKey: spec.citationKey,
        unit: 'currency',
        value: serialized,
        formattedValue: serialized,
        status: 'computed',
        cited: true,
      });
    }
  }

  const blockCount = blocks.length;
  const citedBlockCount = blocks.filter((b) => b.cited).length;
  const unlinkedBlockCount = blockCount - citedBlockCount;
  const coverageDiv =
    blockCount === 0 ? null : div(money(String(citedBlockCount)), money(String(blockCount)), 6, 'HALF_UP');
  const coverageRatio = coverageDiv === null ? money('0') : mul(coverageDiv, money('100'));
  const citationCoveragePct = `${serialize(add(coverageRatio, money('0')), 2)}%`;

  return {
    templateId: params.templateId,
    templateLabel: template.label,
    blockCount,
    citedBlockCount,
    unlinkedBlockCount,
    citationCoveragePct,
    blocks,
  };
}

export type CustomKpiErrorCode = 'UNSAFE_TOKEN' | 'UNKNOWN_IDENTIFIER' | 'SYNTAX_ERROR';

export type CustomKpiFormulaOutcome =
  | {
      readonly ok: true;
      readonly value: string | null;
      readonly note: string | null;
    }
  | {
      readonly ok: false;
      readonly errorCode: CustomKpiErrorCode;
      readonly value: null;
      readonly note: null;
      readonly message: string;
    };

type FormulaToken =
  | { readonly kind: 'num'; readonly raw: string }
  | { readonly kind: 'ident'; readonly raw: string }
  | { readonly kind: 'op'; readonly raw: '+' | '-' | '*' | '/' }
  | { readonly kind: 'lparen' }
  | { readonly kind: 'rparen' };

const MAX_FORMULA_TOKENS = 128;
const MAX_PAREN_DEPTH = 16;

function tokenizeFormula(
  formula: string,
): { readonly ok: true; readonly tokens: readonly FormulaToken[] } | { readonly ok: false; readonly errorCode: CustomKpiErrorCode; readonly message: string } {
  const tokens: FormulaToken[] = [];
  let i = 0;

  while (i < formula.length) {
    const ch = formula[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      tokens.push({ kind: 'op', raw: ch });
      i += 1;
    } else if (ch === '(') {
      tokens.push({ kind: 'lparen' });
      i += 1;
    } else if (ch === ')') {
      tokens.push({ kind: 'rparen' });
      i += 1;
    } else if (/[0-9]/.test(ch)) {
      const rest = formula.slice(i);
      const numMatch = /^\d+(?:\.\d+)?/.exec(rest);
      if (numMatch === null) {
        return { ok: false, errorCode: 'SYNTAX_ERROR', message: `Malformed number near index ${String(i)}.` };
      }
      tokens.push({ kind: 'num', raw: numMatch[0] });
      i += numMatch[0].length;
    } else if (/[a-zA-Z]/.test(ch)) {
      const rest = formula.slice(i);
      const idMatch = /^[a-zA-Z][a-zA-Z0-9_.]*/.exec(rest);
      if (idMatch === null) {
        return { ok: false, errorCode: 'UNSAFE_TOKEN', message: `Disallowed identifier near index ${String(i)}.` };
      }
      const rawId = idMatch[0];
      if (rawId.endsWith('.')) {
        return { ok: false, errorCode: 'SYNTAX_ERROR', message: `Incomplete identifier "${rawId}".` };
      }
      // Reject function-call attempts such as `process.exit(1)` or `foo()` immediately.
      let lookahead = i + rawId.length;
      while (lookahead < formula.length && /\s/.test(formula[lookahead]!)) {
        lookahead += 1;
      }
      if (formula[lookahead] === '(') {
        return { ok: false, errorCode: 'UNSAFE_TOKEN', message: `Function calls like "${rawId}(...)" are not permitted.` };
      }
      tokens.push({ kind: 'ident', raw: rawId });
      i += rawId.length;
    } else {
      return { ok: false, errorCode: 'UNSAFE_TOKEN', message: `Disallowed token character "${ch}" in KPI formula.` };
    }

    if (tokens.length > MAX_FORMULA_TOKENS) {
      return { ok: false, errorCode: 'UNSAFE_TOKEN', message: `Formula exceeds maximum ${String(MAX_FORMULA_TOKENS)} tokens.` };
    }
  }

  if (tokens.length === 0) {
    return { ok: false, errorCode: 'SYNTAX_ERROR', message: 'Formula cannot be empty.' };
  }
  return { ok: true, tokens };
}

class CustomFormulaAbort extends Error {
  readonly errorCode: CustomKpiErrorCode;
  constructor(errorCode: CustomKpiErrorCode, message: string) {
    super(message);
    this.errorCode = errorCode;
  }
}

/**
 * Pure recursive-descent Decimal evaluator for analyst custom KPI formulas
 * (SPEC §13.3 WI-0107C, EXT2, E11). Zero eval, zero Function, zero prototype access.
 */
export function evaluateCustomKpiFormula(params: {
  readonly formula: string;
  readonly variables: Readonly<Record<string, string>>;
  readonly scale?: CurrencyScale;
}): CustomKpiFormulaOutcome {
  const scale: CurrencyScale = params.scale ?? 2;
  const tokenized = tokenizeFormula(params.formula);
  if (!tokenized.ok) {
    return {
      ok: false,
      errorCode: tokenized.errorCode,
      value: null,
      note: null,
      message: tokenized.message,
    };
  }

  const tokens = tokenized.tokens;
  let cursor = 0;
  let parenDepth = 0;
  let divByZero = false;

  const peek = (): FormulaToken | undefined => tokens[cursor];

  const parsePrimary = (): Decimal => {
    const tok = peek();
    if (tok === undefined) {
      throw new CustomFormulaAbort('SYNTAX_ERROR', 'Unexpected end of KPI formula.');
    }
    if (tok.kind === 'num') {
      cursor += 1;
      return money(tok.raw);
    }
    if (tok.kind === 'ident') {
      cursor += 1;
      if (!Object.prototype.hasOwnProperty.call(params.variables, tok.raw)) {
        throw new CustomFormulaAbort('UNKNOWN_IDENTIFIER', `Unknown KPI variable "${tok.raw}".`);
      }
      const valStr = params.variables[tok.raw];
      if (valStr === undefined) {
        throw new CustomFormulaAbort('UNKNOWN_IDENTIFIER', `Unknown KPI variable "${tok.raw}".`);
      }
      return money(valStr);
    }
    if (tok.kind === 'lparen') {
      parenDepth += 1;
      if (parenDepth > MAX_PAREN_DEPTH) {
        throw new CustomFormulaAbort('UNSAFE_TOKEN', `Parenthesis depth exceeds ${String(MAX_PAREN_DEPTH)}.`);
      }
      cursor += 1;
      const inner = parseExpression();
      const closing = peek();
      if (closing?.kind !== 'rparen') {
        throw new CustomFormulaAbort('SYNTAX_ERROR', 'Missing closing parenthesis ")".');
      }
      cursor += 1;
      parenDepth -= 1;
      return inner;
    }
    throw new CustomFormulaAbort('SYNTAX_ERROR', 'Expected number, identifier, or parenthesis.');
  };

  const parseUnary = (): Decimal => {
    const tok = peek();
    if (tok?.kind === 'op' && (tok.raw === '+' || tok.raw === '-')) {
      cursor += 1;
      const operand = parseUnary();
      return tok.raw === '-' ? negate(operand) : operand;
    }
    return parsePrimary();
  };

  const parseTerm = (): Decimal => {
    let left = parseUnary();
    while (true) {
      const tok = peek();
      if (tok?.kind !== 'op' || (tok.raw !== '*' && tok.raw !== '/')) break;
      cursor += 1;
      const right = parseUnary();
      if (tok.raw === '*') {
        left = mul(left, right);
      } else {
        const divided = div(left, right, 12, 'HALF_UP');
        if (divided === null) {
          divByZero = true;
          left = money('0');
        } else {
          left = divided;
        }
      }
    }
    return left;
  };

  const parseExpression = (): Decimal => {
    let left = parseTerm();
    while (true) {
      const tok = peek();
      if (tok?.kind !== 'op' || (tok.raw !== '+' && tok.raw !== '-')) break;
      cursor += 1;
      const right = parseTerm();
      left = tok.raw === '+' ? add(left, right) : sub(left, right);
    }
    return left;
  };

  try {
    const result = parseExpression();
    const absRes = result.isNegative() ? negate(result) : result;
    const MAX_MAGNITUDE = money('1000000000000000000');
    if (compare(absRes, MAX_MAGNITUDE) > 0) {
      return {
        ok: false,
        errorCode: 'UNSAFE_TOKEN',
        value: null,
        note: null,
        message: 'Formula result exceeds maximum magnitude bound (10^18).',
      };
    }
    if (cursor !== tokens.length) {
      return {
        ok: false,
        errorCode: 'SYNTAX_ERROR',
        value: null,
        note: null,
        message: 'Unexpected trailing tokens in KPI formula.',
      };
    }
    if (divByZero) {
      return {
        ok: true,
        value: null,
        note: 'n/m',
      };
    }
    return {
      ok: true,
      value: serialize(round(result, scale, 'HALF_UP'), scale),
      note: null,
    };
  } catch (error) {
    if (error instanceof CustomFormulaAbort) {
      return {
        ok: false,
        errorCode: error.errorCode,
        value: null,
        note: null,
        message: error.message,
      };
    }
    return {
      ok: false,
      errorCode: 'SYNTAX_ERROR',
      value: null,
      note: null,
      message: error instanceof Error ? error.message : 'Invalid KPI formula.',
    };
  }
}

