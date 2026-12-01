/**
 * OneFP&A Long-Range 3-5Yr Plan & Cited MD&A Bridge Repository (`/server/db/repositories/lrp.ts`)
 * SPEC.md §7.10, WI-0054B, DEC-033.
 */

import {
  add,
  money,
  negate,
  round,
  scaleForCurrency,
  serialize,
  sub,
} from '../../../core/money/index.js';
import {
  computeLongRangePlan,
  LrpCoreError,
  type LrpHorizonYears,
  type LrpOpeningBalanceSheet,
  type LrpPlanEvaluation,
  type LrpYearAssumptionInput,
} from '../../../core/planning/lrp.js';
import {
  canActorCreateTask,
  canActorTransitionTask,
} from '../../../core/workflow/index.js';
import { AppError } from '../../../shared/errors.js';
import type {
  LrpStatus,
  LrpStoredPlanSummary,
  LrpWorkspaceResponse,
  SaveLrpRequest,
} from '../../../shared/lrp.js';
import { appendAuditLog } from '../../audit/index.js';
import type { SqlExecutor } from '../migrate.js';
import { getFinancialStatements } from './reports.js';
import { getMemberRole } from './workflow.js';

interface CompanyRow extends Record<string, unknown> {
  base_currency: string;
}

interface PeriodMetaRow extends Record<string, unknown> {
  fiscal_year: number;
  code: string;
}

interface LrpDbRow extends Record<string, unknown> {
  id: string;
  plan_name: string;
  horizon_years: number;
  opening_bs_json: LrpOpeningBalanceSheet;
  assumptions_json: LrpYearAssumptionInput[];
  status: LrpStatus;
  approved_by: string | null;
  approved_at: string | Date | null;
  updated_at: string | Date;
}

function toIsoString(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function zeroMoney(scale: 0 | 2 | 3): string {
  return serialize(money('0'), scale);
}

async function readCompanyCurrency(
  db: SqlExecutor,
  companyId: string,
): Promise<{ readonly baseCurrency: string; readonly currencyScale: 0 | 2 | 3 }> {
  const res = await db.query<CompanyRow>('SELECT base_currency FROM company WHERE id = $1', [
    companyId,
  ]);
  const row = res.rows[0];
  if (!row) {
    throw new AppError('NOT_FOUND', { userMessage: 'The company workspace no longer exists.' });
  }
  return {
    baseCurrency: row.base_currency,
    currencyScale: scaleForCurrency(row.base_currency),
  };
}

async function deriveOpeningBalanceSheetFromGl(
  db: SqlExecutor,
  companyId: string,
  scale: 0 | 2 | 3,
): Promise<LrpOpeningBalanceSheet> {
  const periodRes = await db.query<PeriodMetaRow>(
    `SELECT fp.fiscal_year, fp.code
       FROM fiscal_period fp
      WHERE fp.company_id = $1 AND fp.is_adjustment = false
      ORDER BY fp.fiscal_year DESC, fp.period_no DESC
      LIMIT 1`,
    [companyId],
  );
  const latestPeriod = periodRes.rows[0];
  if (!latestPeriod) {
    const z = zeroMoney(scale);
    return {
      baseFiscalYear: 2026,
      baseRevenue: z,
      cash: z,
      workingCapital: z,
      grossPpe: z,
      accumDepr: z,
      debt: z,
      commonStock: z,
      retainedEarnings: z,
    };
  }

  try {
    const statements = await getFinancialStatements(db, {
      companyId,
      throughPeriodCode: latestPeriod.code,
      fiscalYear: latestPeriod.fiscal_year,
    });
    const revRaw = round(money(statements.pnl.revenue), scale, 'HALF_UP');
    const baseRevenue = revRaw.isNegative() ? zeroMoney(scale) : serialize(revRaw, scale);

    const cashDec = round(money(statements.balanceSheet.cashBalance), scale, 'HALF_UP');
    const grossRaw = round(
      money(statements.balanceSheet.byKey['bs.asset.ppe_gross'] ?? '0'),
      scale,
      'HALF_UP',
    );
    const accumRaw = round(
      money(statements.balanceSheet.byKey['bs.asset.ppe_accum_depr'] ?? '0'),
      scale,
      'HALF_UP',
    );
    const accumNonNeg = accumRaw.isNegative() ? negate(accumRaw) : accumRaw;
    const validPpe = !grossRaw.isNegative() && accumNonNeg.lte(grossRaw);
    const grossPpeDec = validPpe ? grossRaw : money('0');
    const accumDeprDec = validPpe ? accumNonNeg : money('0');
    const netPpeDec = sub(grossPpeDec, accumDeprDec);

    const stDebt = money(statements.balanceSheet.byKey['bs.liability.short_term_debt'] ?? '0');
    const ltDebt = money(statements.balanceSheet.byKey['bs.liability.long_term_debt'] ?? '0');
    const debtRaw = round(add(stDebt, ltDebt), scale, 'HALF_UP');
    const debtDec = debtRaw.isNegative() ? money('0') : debtRaw;

    const totalEqDec = round(money(statements.balanceSheet.totalEquity), scale, 'HALF_UP');
    const commonStockDec = round(
      money(statements.balanceSheet.byKey['bs.equity.common_stock'] ?? '0'),
      scale,
      'HALF_UP',
    );
    const retainedEarningsDec = sub(totalEqDec, commonStockDec);

    // Guarantees Assets (cash + wc + netPpe) === Liabilities + Equity (debt + commonStock + retainedEarnings)
    const liabilitiesPlusEquity = add(debtDec, add(commonStockDec, retainedEarningsDec));
    const workingCapitalDec = sub(sub(liabilitiesPlusEquity, cashDec), netPpeDec);

    return {
      baseFiscalYear: latestPeriod.fiscal_year,
      baseRevenue,
      cash: serialize(cashDec, scale),
      workingCapital: serialize(workingCapitalDec, scale),
      grossPpe: serialize(grossPpeDec, scale),
      accumDepr: serialize(accumDeprDec, scale),
      debt: serialize(debtDec, scale),
      commonStock: serialize(commonStockDec, scale),
      retainedEarnings: serialize(retainedEarningsDec, scale),
    };
  } catch {
    const z = zeroMoney(scale);
    return {
      baseFiscalYear: latestPeriod.fiscal_year,
      baseRevenue: z,
      cash: z,
      workingCapital: z,
      grossPpe: z,
      accumDepr: z,
      debt: z,
      commonStock: z,
      retainedEarnings: z,
    };
  }
}

function hydrateStoredPlan(
  row: LrpDbRow,
  currencyScale: 0 | 2 | 3,
): LrpStoredPlanSummary {
  const horizonYears = row.horizon_years as LrpHorizonYears;
  const evaluation = evaluatePlanSafely({
    planName: row.plan_name,
    horizonYears,
    currencyScale,
    openingBalanceSheet: row.opening_bs_json,
    assumptions: row.assumptions_json,
  });

  return {
    id: row.id,
    planName: row.plan_name,
    horizonYears,
    status: row.status,
    openingBalanceSheet: row.opening_bs_json,
    assumptions: row.assumptions_json.map((a) => ({
      ...a,
      equityIssuance: a.equityIssuance ?? zeroMoney(currencyScale),
      dividends: a.dividends ?? zeroMoney(currencyScale),
    })),
    approvedBy: row.approved_by,
    approvedAt: row.approved_at ? toIsoString(row.approved_at) : null,
    updatedAt: toIsoString(row.updated_at),
    evaluation: {
      ...evaluation,
      years: [...evaluation.years],
      mdaBridge: [...evaluation.mdaBridge],
    },
  };
}

function evaluatePlanSafely(params: {
  readonly planName: string;
  readonly horizonYears: LrpHorizonYears;
  readonly currencyScale: 0 | 2 | 3;
  readonly openingBalanceSheet: LrpOpeningBalanceSheet;
  readonly assumptions: readonly LrpYearAssumptionInput[];
}): LrpPlanEvaluation {
  try {
    return computeLongRangePlan(params);
  } catch (error) {
    if (error instanceof LrpCoreError) {
      throw new AppError(error.code, { userMessage: error.message });
    }
    throw error;
  }
}

export async function getLongRangePlanWorkspace(
  db: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly planId?: string | null;
  },
): Promise<LrpWorkspaceResponse> {
  const actorRole = await getMemberRole(db, params.companyId, params.actorId);
  const { baseCurrency, currencyScale } = await readCompanyCurrency(db, params.companyId);

  const planRes = params.planId
    ? await db.query<LrpDbRow>(
        `SELECT id, plan_name, horizon_years, opening_bs_json, assumptions_json, status,
                approved_by, approved_at, updated_at
           FROM long_range_plan
          WHERE company_id = $1 AND id = $2
          LIMIT 1`,
        [params.companyId, params.planId],
      )
    : await db.query<LrpDbRow>(
        `SELECT id, plan_name, horizon_years, opening_bs_json, assumptions_json, status,
                approved_by, approved_at, updated_at
           FROM long_range_plan
          WHERE company_id = $1
          ORDER BY updated_at DESC, created_at DESC
          LIMIT 1`,
        [params.companyId],
      );

  const row = planRes.rows[0];
  const defaultOpeningBalanceSheet = await deriveOpeningBalanceSheetFromGl(
    db,
    params.companyId,
    currencyScale,
  );

  return {
    companyId: params.companyId,
    baseCurrency,
    currencyScale,
    actorRole,
    activePlan: row ? hydrateStoredPlan(row, currencyScale) : null,
    defaultOpeningBalanceSheet,
  };
}

export async function upsertLongRangePlan(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly request: SaveLrpRequest;
    readonly occurredAt: string;
  },
): Promise<LrpStoredPlanSummary> {
  const actorRole = await getMemberRole(tx, params.companyId, params.actorId);
  if (!canActorCreateTask(actorRole)) {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: `Role "${actorRole}" cannot modify long-range plans; owner or editor access is required.`,
    });
  }

  const { currencyScale } = await readCompanyCurrency(tx, params.companyId);
  const cleanName = params.request.planName.trim();

  // Validate math and plug-free opening BS in pure /core BEFORE mutating database.
  evaluatePlanSafely({
    planName: cleanName,
    horizonYears: params.request.horizonYears,
    currencyScale,
    openingBalanceSheet: params.request.openingBalanceSheet,
    assumptions: params.request.assumptions,
  });

  const existingRes = await tx.query<LrpDbRow>(
    `SELECT id, plan_name, horizon_years, opening_bs_json, assumptions_json, status,
            approved_by, approved_at, updated_at
       FROM long_range_plan
      WHERE company_id = $1 AND plan_name = $2
      LIMIT 1`,
    [params.companyId, cleanName],
  );
  const existing = existingRes.rows[0];
  if (existing && existing.status === 'locked') {
    throw new AppError('MODEL_VERSION_LOCKED', {
      userMessage: `Long-range plan "${cleanName}" is locked and cannot be overwritten.`,
    });
  }

  const savedRes = await tx.query<LrpDbRow>(
    `INSERT INTO long_range_plan (
       company_id, plan_name, horizon_years, opening_bs_json, assumptions_json,
       status, approved_by, approved_at, created_by, created_at, updated_at
     ) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, 'draft', NULL, NULL, $6, $7::timestamptz, $7::timestamptz)
     ON CONFLICT (company_id, plan_name) DO UPDATE SET
       horizon_years    = EXCLUDED.horizon_years,
       opening_bs_json  = EXCLUDED.opening_bs_json,
       assumptions_json = EXCLUDED.assumptions_json,
       status           = 'draft',
       approved_by      = NULL,
       approved_at      = NULL,
       updated_at       = EXCLUDED.updated_at
     RETURNING id, plan_name, horizon_years, opening_bs_json, assumptions_json, status,
               approved_by, approved_at, updated_at`,
    [
      params.companyId,
      cleanName,
      params.request.horizonYears,
      JSON.stringify(params.request.openingBalanceSheet),
      JSON.stringify(params.request.assumptions),
      params.actorId,
      params.occurredAt,
    ],
  );
  const saved = savedRes.rows[0]!;

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'lrp.save',
    targetTable: 'long_range_plan',
    targetId: saved.id,
    oldPayload: existing
      ? { status: existing.status, horizonYears: existing.horizon_years }
      : null,
    newPayload: {
      planName: cleanName,
      horizonYears: params.request.horizonYears,
      status: 'draft',
    },
    occurredAt: params.occurredAt,
  });

  return hydrateStoredPlan(saved, currencyScale);
}

export async function updateLongRangePlanStatus(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly planId: string;
    readonly targetStatus: 'approved' | 'locked';
    readonly note?: string | undefined;
    readonly occurredAt: string;
  },
): Promise<LrpStoredPlanSummary> {
  const actorRole = await getMemberRole(tx, params.companyId, params.actorId);
  if (!canActorTransitionTask(actorRole, 'approved')) {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: `Role "${actorRole}" cannot approve or lock long-range plans; owner or reviewer access is required.`,
    });
  }

  const { currencyScale } = await readCompanyCurrency(tx, params.companyId);
  const existingRes = await tx.query<LrpDbRow>(
    `SELECT id, plan_name, horizon_years, opening_bs_json, assumptions_json, status,
            approved_by, approved_at, updated_at
       FROM long_range_plan
      WHERE company_id = $1 AND id = $2
      LIMIT 1`,
    [params.companyId, params.planId],
  );
  const existing = existingRes.rows[0];
  if (!existing) {
    throw new AppError('NOT_FOUND', {
      userMessage: 'The requested long-range plan could not be found in this company.',
    });
  }

  if (existing.status === 'locked') {
    throw new AppError('MODEL_VERSION_LOCKED', {
      userMessage: `Long-range plan "${existing.plan_name}" is already locked.`,
    });
  }

  const updatedRes = await tx.query<LrpDbRow>(
    `UPDATE long_range_plan
        SET status = $3,
            approved_by = $4,
            approved_at = $5::timestamptz,
            updated_at = $5::timestamptz
      WHERE company_id = $1 AND id = $2
      RETURNING id, plan_name, horizon_years, opening_bs_json, assumptions_json, status,
                approved_by, approved_at, updated_at`,
    [params.companyId, params.planId, params.targetStatus, params.actorId, params.occurredAt],
  );
  const updated = updatedRes.rows[0]!;

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: params.targetStatus === 'locked' ? 'lrp.lock' : 'lrp.approve',
    targetTable: 'long_range_plan',
    targetId: updated.id,
    oldPayload: { status: existing.status },
    newPayload: {
      status: params.targetStatus,
      ...(params.note ? { note: params.note } : {}),
    },
    occurredAt: params.occurredAt,
  });

  return hydrateStoredPlan(updated, currencyScale);
}

/**
 * Fetches ONLY `approved` or `locked` long-range plans for Board Pack export (NAR2).
 * Draft long-range plans are strictly excluded from Board Pack reporting.
 */
export async function getApprovedLrpForBoardPack(
  db: SqlExecutor,
  companyId: string,
  currencyScale: 0 | 2 | 3,
): Promise<LrpStoredPlanSummary | null> {
  const res = await db.query<LrpDbRow>(
    `SELECT id, plan_name, horizon_years, opening_bs_json, assumptions_json, status,
            approved_by, approved_at, updated_at
       FROM long_range_plan
      WHERE company_id = $1
        AND status IN ('approved', 'locked')
      ORDER BY approved_at DESC NULLS LAST, updated_at DESC
      LIMIT 1`,
    [companyId],
  );
  const row = res.rows[0];
  if (!row) {
    return null;
  }
  return hydrateStoredPlan(row, currencyScale);
}
