/**
 * OneFP&A SaaS Metrics & Cohort Unit Economics Repository (`/server/db/repositories/saas.ts`)
 * SPEC.md §7.8, WI-0052B, DEC-031.
 */

import {
  evaluateKpiLibrary,
  computeSaasCohortMetrics,
  SaasCoreError,
  type CurrencyScale,
  type EvaluatedKpi,
} from '../../../core/metrics/index.js';
import {
  add,
  div,
  money,
  mul,
  round,
  scaleForCurrency,
  serialize,
  STORAGE_SCALE,
  sub,
} from '../../../core/money/index.js';
import { canActorCreateTask } from '../../../core/workflow/index.js';
import { AppError } from '../../../shared/errors.js';
import type {
  SaasCohortFactInput,
  SaasFinancialContext,
  SaasMetricsSummary,
  SaasWorkspaceResponse,
} from '../../../shared/saas.js';
import { appendAuditLog } from '../../audit/index.js';
import type { SqlExecutor } from '../migrate.js';
import { activeBatchPredicate } from './import.js';
import { getFinancialStatements } from './reports.js';
import { getMemberRole } from './workflow.js';

interface CompanyRow extends Record<string, unknown> {
  base_currency: string;
}

interface PeriodRow extends Record<string, unknown> {
  code: string;
  fiscal_year: number;
  period_no: number;
}

interface YearRow extends Record<string, unknown> {
  fiscal_year: number | null;
}

interface SaasCohortDbRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  cohort_month: string;
  period_code: string;
  starting_arr: string | number;
  expansion_arr: string | number;
  contraction_arr: string | number;
  churn_arr: string | number;
  ending_arr: string | number;
  starting_logos: number;
  new_logos: number;
  churned_logos: number;
}

interface SmSpendRow extends Record<string, unknown> {
  debit: string;
  credit: string;
}

export interface PersistedSaasCohort extends SaasCohortFactInput {
  readonly endingArr: string;
}

async function readCompanyCurrency(
  db: SqlExecutor,
  companyId: string,
): Promise<{ readonly baseCurrency: string; readonly currencyScale: CurrencyScale }> {
  const res = await db.query<CompanyRow>('SELECT base_currency FROM company WHERE id = $1', [
    companyId,
  ]);
  const row = res.rows[0];
  if (!row) {
    throw new AppError('NOT_FOUND', { userMessage: 'The company workspace no longer exists.' });
  }
  return {
    baseCurrency: row.base_currency,
    currencyScale: scaleForCurrency(row.base_currency) as CurrencyScale,
  };
}

async function resolveFiscalYear(
  db: SqlExecutor,
  companyId: string,
  requestedYear?: number | null,
): Promise<number> {
  if (requestedYear !== undefined && requestedYear !== null) {
    return requestedYear;
  }
  const yearRes = await db.query<YearRow>(
    `SELECT MIN(fiscal_year) AS fiscal_year
       FROM fiscal_period
      WHERE company_id = $1 AND is_adjustment = false`,
    [companyId],
  );
  const year = yearRes.rows[0]?.fiscal_year;
  if (year === undefined || year === null) {
    throw new AppError('PERIOD_NOT_FOUND', {
      userMessage: 'No fiscal periods exist for this company calendar.',
    });
  }
  return year;
}

async function resolveThroughPeriod(
  db: SqlExecutor,
  companyId: string,
  fiscalYear: number,
  requestedPeriodCode?: string | null,
): Promise<PeriodRow> {
  if (requestedPeriodCode !== undefined && requestedPeriodCode !== null && requestedPeriodCode.trim().length > 0) {
    const explicitRes = await db.query<PeriodRow>(
      `SELECT code, fiscal_year, period_no
         FROM fiscal_period
        WHERE company_id = $1 AND fiscal_year = $2 AND code = $3 AND is_adjustment = false
        LIMIT 1`,
      [companyId, fiscalYear, requestedPeriodCode.trim()],
    );
    const hit = explicitRes.rows[0];
    if (!hit) {
      throw new AppError('PERIOD_NOT_FOUND', {
        userMessage: `Period ${requestedPeriodCode} does not exist in fiscal year ${String(fiscalYear)}.`,
      });
    }
    return hit;
  }

  const latestGlRes = await db.query<PeriodRow>(
    `SELECT fp.code, fp.fiscal_year, fp.period_no
       FROM fiscal_period fp
       JOIN gl_line gl ON gl.company_id = fp.company_id AND gl.period_id = fp.id
       JOIN gl_entry ge ON ge.company_id = gl.company_id AND ge.id = gl.entry_id
      WHERE fp.company_id = $1 AND fp.fiscal_year = $2 AND fp.is_adjustment = false
        AND ${activeBatchPredicate('ge')}
      ORDER BY fp.period_no DESC
      LIMIT 1`,
    [companyId, fiscalYear],
  );
  if (latestGlRes.rows[0]) {
    return latestGlRes.rows[0];
  }

  const fallbackRes = await db.query<PeriodRow>(
    `SELECT code, fiscal_year, period_no
       FROM fiscal_period
      WHERE company_id = $1 AND fiscal_year = $2 AND is_adjustment = false
      ORDER BY period_no DESC
      LIMIT 1`,
    [companyId, fiscalYear],
  );
  const fallback = fallbackRes.rows[0];
  if (!fallback) {
    throw new AppError('PERIOD_NOT_FOUND', {
      userMessage: `No fiscal periods exist for fiscal year ${String(fiscalYear)}.`,
    });
  }
  return fallback;
}

export async function listSaasCohorts(
  db: SqlExecutor,
  companyId: string,
  currencyScale?: CurrencyScale,
): Promise<readonly PersistedSaasCohort[]> {
  const scale = currencyScale ?? (await readCompanyCurrency(db, companyId)).currencyScale;
  const res = await db.query<SaasCohortDbRow>(
    `SELECT id, company_id, cohort_month, period_code,
            starting_arr, expansion_arr, contraction_arr, churn_arr, ending_arr,
            starting_logos, new_logos, churned_logos
       FROM saas_cohort_fact
      WHERE company_id = $1
      ORDER BY period_code ASC, cohort_month ASC`,
    [companyId],
  );

  return res.rows.map((r) => ({
    id: r.id,
    cohortMonth: r.cohort_month,
    periodCode: r.period_code,
    startingArr: serialize(money(String(r.starting_arr)), scale),
    expansionArr: serialize(money(String(r.expansion_arr)), scale),
    contractionArr: serialize(money(String(r.contraction_arr)), scale),
    churnArr: serialize(money(String(r.churn_arr)), scale),
    endingArr: serialize(money(String(r.ending_arr)), scale),
    startingLogos: r.starting_logos,
    newLogos: r.new_logos,
    churnedLogos: r.churned_logos,
  }));
}

export async function upsertSaasCohorts(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly cohorts: readonly SaasCohortFactInput[];
    readonly occurredAt: string;
  },
): Promise<readonly PersistedSaasCohort[]> {
  const actorRole = await getMemberRole(tx, params.companyId, params.actorId);
  if (!canActorCreateTask(actorRole)) {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: `Role "${actorRole}" is read-only for SaaS cohorts; owner or editor access is required.`,
    });
  }

  const { currencyScale } = await readCompanyCurrency(tx, params.companyId);
  const periodsRes = await tx.query<{ code: string }>(
    `SELECT code FROM fiscal_period WHERE company_id = $1 AND is_adjustment = false`,
    [params.companyId],
  );
  const validPeriods = new Set(periodsRes.rows.map((p) => p.code));

  const seenKeys = new Set<string>();
  const issues: string[] = [];
  for (const c of params.cohorts) {
    const pairKey = `${c.cohortMonth}::${c.periodCode}`;
    if (seenKeys.has(pairKey)) {
      issues.push(`DUPLICATE_COHORT_PERIOD:${pairKey}`);
    }
    seenKeys.add(pairKey);

    if (!validPeriods.has(c.periodCode)) {
      issues.push(`UNKNOWN_PERIOD:${c.periodCode}`);
    }
  }
  if (issues.length > 0) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'SaaS cohort validation failed; no changes were saved.',
      details: { issues },
    });
  }

  try {
    computeSaasCohortMetrics(
      params.cohorts,
      {
        smExpense: '0.00',
        priorQuarterSmSpend: '0.00',
        grossMarginPct: '0.00',
        fcfMarginPct: null,
      },
      currencyScale,
    );
  } catch (error) {
    if (error instanceof SaasCoreError) {
      throw new AppError('VALIDATION_FAILED', { userMessage: error.message });
    }
    throw error;
  }

  await tx.query('DELETE FROM saas_cohort_fact WHERE company_id = $1', [params.companyId]);

  for (const row of params.cohorts) {
    const startDec = money(row.startingArr);
    const expDec = money(row.expansionArr);
    const contDec = money(row.contractionArr);
    const churnDec = money(row.churnArr);
    const computedEnding = round(
      sub(add(startDec, expDec), add(contDec, churnDec)),
      currencyScale,
      'HALF_UP',
    );
    const endingText = serialize(
      row.endingArr !== undefined ? round(money(row.endingArr), currencyScale, 'HALF_UP') : computedEnding,
      STORAGE_SCALE,
    );

    await tx.query(
      `INSERT INTO saas_cohort_fact (
         company_id, cohort_month, period_code,
         starting_arr, expansion_arr, contraction_arr, churn_arr, ending_arr,
         starting_logos, new_logos, churned_logos, created_by
       ) VALUES (
         $1, $2, $3,
         $4, $5, $6, $7, $8,
         $9, $10, $11, $12
       )`,
      [
        params.companyId,
        row.cohortMonth,
        row.periodCode,
        serialize(startDec, STORAGE_SCALE),
        serialize(expDec, STORAGE_SCALE),
        serialize(contDec, STORAGE_SCALE),
        serialize(churnDec, STORAGE_SCALE),
        endingText,
        row.startingLogos,
        row.newLogos,
        row.churnedLogos,
        params.actorId,
      ],
    );
  }

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'saas.cohorts_save',
    targetTable: 'saas_cohort_fact',
    targetId: params.companyId,
    oldPayload: null,
    newPayload: {
      cohortCount: params.cohorts.length,
    },
    occurredAt: params.occurredAt,
  });

  return listSaasCohorts(tx, params.companyId, currencyScale);
}

async function computePriorQuarterSmSpend(
  db: SqlExecutor,
  companyId: string,
  fiscalYear: number,
  throughPeriodNo: number,
  scale: CurrencyScale,
): Promise<string> {
  // Prior 3 active periods strictly preceding `throughPeriodNo` (crossing into FY-1 P10..P12 when in Q1)
  const smRows = await db.query<SmSpendRow & { fy: number; pno: number }>(
    `SELECT gl.debit::text AS debit, gl.credit::text AS credit,
            fp.fiscal_year AS fy, fp.period_no AS pno
       FROM gl_line gl
       JOIN gl_entry ge ON ge.company_id = gl.company_id AND ge.id = gl.entry_id
       JOIN fiscal_period fp ON fp.company_id = gl.company_id AND fp.id = gl.period_id
       JOIN account a ON a.company_id = gl.company_id AND a.id = gl.account_id
      WHERE gl.company_id = $1
        AND ${activeBatchPredicate('ge')}
        AND fp.is_adjustment = false
        AND a.active = true
        AND a.statement_line_key = 'pl.opex.sm'
        AND (
          (fp.fiscal_year = $2 AND fp.period_no < $3)
          OR (fp.fiscal_year = ($2 - 1))
        )`,
    [companyId, fiscalYear, throughPeriodNo],
  );

  // Rank periods chronologically ('YYYY-PP') and keep only the latest 3 distinct prior periods
  const totalsByKey = new Map<string, ReturnType<typeof money>>();
  for (const row of smRows.rows) {
    const pKey = `${String(row.fy).padStart(4, '0')}-${String(row.pno).padStart(2, '0')}`;
    const delta = sub(money(row.debit), money(row.credit));
    const prev = totalsByKey.get(pKey) ?? money('0');
    totalsByKey.set(pKey, add(prev, delta));
  }

  const recentKeys = [...totalsByKey.keys()]
    .sort((a, b) => (a > b ? -1 : a < b ? 1 : 0))
    .slice(0, 3);

  let priorQuarter = money('0');
  for (const k of recentKeys) {
    priorQuarter = add(priorQuarter, totalsByKey.get(k) ?? money('0'));
  }
  return serialize(round(priorQuarter, scale, 'HALF_UP'), scale);
}

export interface StatementSnapshotForSaas {
  readonly fiscalYear: number;
  readonly throughPeriodNo: number;
  readonly revenue: string;
  readonly cogs: string;
  readonly grossProfit: string;
  readonly opex: string;
  readonly ebitda: string;
  readonly netIncome: string;
  readonly smExpense: string;
  readonly totalAssets: string;
  readonly totalLiabilities: string;
  readonly totalEquity: string;
  readonly cashBalance: string;
  readonly operatingCashFlow: string;
  readonly freeCashFlow: string;
  readonly endingCash: string;
}

export async function evaluateCompanySaasMetrics(
  db: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly fiscalYear?: number | null;
    readonly throughPeriodCode?: string | null;
    readonly currencyScale?: CurrencyScale;
    readonly statementSnapshot?: StatementSnapshotForSaas;
  },
): Promise<{
  readonly baseCurrency: string;
  readonly currencyScale: CurrencyScale;
  readonly fiscalYear: number;
  readonly cohorts: readonly PersistedSaasCohort[];
  readonly financialContext: SaasFinancialContext;
  readonly summary: SaasMetricsSummary;
  readonly evaluatedKpis: readonly EvaluatedKpi[];
}> {
  const { baseCurrency, currencyScale } = await readCompanyCurrency(db, params.companyId);
  const scale = params.currencyScale ?? currencyScale;
  const fiscalYear =
    params.statementSnapshot?.fiscalYear ??
    (await resolveFiscalYear(db, params.companyId, params.fiscalYear));
  const throughPeriod =
    params.statementSnapshot !== undefined
      ? {
          code: params.throughPeriodCode ?? 'P01',
          fiscal_year: params.statementSnapshot.fiscalYear,
          period_no: params.statementSnapshot.throughPeriodNo,
        }
      : await resolveThroughPeriod(db, params.companyId, fiscalYear, params.throughPeriodCode);

  const cohorts = await listSaasCohorts(db, params.companyId, scale);

  let snap = params.statementSnapshot;
  if (snap === undefined) {
    const statements = await getFinancialStatements(db, {
      companyId: params.companyId,
      throughPeriodCode: throughPeriod.code,
      fiscalYear,
    });
    snap = {
      fiscalYear,
      throughPeriodNo: throughPeriod.period_no,
      revenue: statements.pnl.revenue,
      cogs: statements.pnl.cogs,
      grossProfit: statements.pnl.grossProfit,
      opex: statements.pnl.opex,
      ebitda: statements.pnl.ebitda,
      netIncome: statements.pnl.netIncome,
      smExpense: statements.pnl.byKey['pl.opex.sm'] ?? serialize(money('0'), scale),
      totalAssets: statements.balanceSheet.totalAssets,
      totalLiabilities: statements.balanceSheet.totalLiabilities,
      totalEquity: statements.balanceSheet.totalEquity,
      cashBalance: statements.balanceSheet.cashBalance,
      operatingCashFlow: statements.cashFlow.operatingCashFlow,
      freeCashFlow: statements.cashFlow.freeCashFlow,
      endingCash: statements.cashFlow.endingCash,
    };
  }

  const revenueDec = money(snap.revenue);
  const grossProfitDec = money(snap.grossProfit);
  const fcfDec = money(snap.freeCashFlow);

  let grossMarginPct = '0.00';
  let fcfMarginPct: string | null = null;
  if (revenueDec.gt(0)) {
    const gmDiv = div(grossProfitDec, revenueDec, 8, 'HALF_UP');
    if (gmDiv !== null) {
      grossMarginPct = serialize(round(mul(gmDiv, money('100')), 2, 'HALF_UP'), 2);
    }
    const fcfDiv = div(fcfDec, revenueDec, 8, 'HALF_UP');
    if (fcfDiv !== null) {
      fcfMarginPct = serialize(round(mul(fcfDiv, money('100')), 2, 'HALF_UP'), 2);
    }
  }

  const priorQuarterSmSpend = await computePriorQuarterSmSpend(
    db,
    params.companyId,
    snap.fiscalYear,
    snap.throughPeriodNo,
    scale,
  );

  const financialContext: SaasFinancialContext = {
    smExpense: snap.smExpense,
    priorQuarterSmSpend,
    grossMarginPct,
    fcfMarginPct,
  };

  const summary = computeSaasCohortMetrics(cohorts, financialContext, scale);
  const kpiResult = evaluateKpiLibrary({
    currencyScale: scale,
    hasPlan: false,
    pnl: {
      revenue: snap.revenue,
      cogs: snap.cogs,
      grossProfit: snap.grossProfit,
      opex: snap.opex,
      ebitda: snap.ebitda,
      netIncome: snap.netIncome,
    },
    balanceSheet: {
      totalAssets: snap.totalAssets,
      totalLiabilities: snap.totalLiabilities,
      totalEquity: snap.totalEquity,
      cashBalance: snap.cashBalance,
    },
    cashFlow: {
      operatingCashFlow: snap.operatingCashFlow,
      freeCashFlow: snap.freeCashFlow,
      endingCash: snap.endingCash,
    },
    saasSummary: summary,
  });

  return {
    baseCurrency,
    currencyScale: scale,
    fiscalYear: snap.fiscalYear,
    cohorts,
    financialContext,
    summary: {
      ...summary,
      periods: [...summary.periods],
    },
    evaluatedKpis: kpiResult.kpis.filter((k) => k.category === 'saas'),
  };
}

export async function getSaasWorkspace(
  db: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly fiscalYear?: number | null;
    readonly throughPeriodCode?: string | null;
  },
): Promise<SaasWorkspaceResponse> {
  const actorRole = await getMemberRole(db, params.companyId, params.actorId);
  const evaluated = await evaluateCompanySaasMetrics(db, {
    companyId: params.companyId,
    ...(params.fiscalYear === undefined ? {} : { fiscalYear: params.fiscalYear }),
    ...(params.throughPeriodCode === undefined ? {} : { throughPeriodCode: params.throughPeriodCode }),
  });

  return {
    companyId: params.companyId,
    baseCurrency: evaluated.baseCurrency,
    currencyScale: evaluated.currencyScale,
    fiscalYear: evaluated.fiscalYear,
    actorRole,
    cohorts: evaluated.cohorts.map((c) => ({ ...c })),
    financialContext: evaluated.financialContext,
    summary: {
      ...evaluated.summary,
      periods: [...evaluated.summary.periods],
    },
    evaluatedKpis: evaluated.evaluatedKpis.map((k) => ({
      ...k,
      sourceKeys: [...k.sourceKeys],
    })),
  };
}
