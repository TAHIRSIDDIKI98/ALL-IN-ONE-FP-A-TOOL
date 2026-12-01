/**
  * OneFP&A 13-Week Cash & Treasury Repository (`/server/db/repositories/treasury.ts`)
  * SPEC.md §7.6, DEC-029.
  */

import { money, scaleForCurrency, serialize } from '../../../core/money/index.js';
import { buildThirteenWeekCashForecast } from '../../../core/modules/treasury.js';
import { AppError } from '../../../shared/errors.js';
import type {
  CreditFacilityInput,
  SaveWeeklyCashLinesResponse,
  TreasuryForecastPayload,
  WeeklyCashLineInput,
} from '../../../shared/treasury.js';
import { appendAuditLog } from '../../audit/index.js';
import type { SqlExecutor } from '../migrate.js';
import { activeBatchPredicate } from './import.js';
import { getFinancialStatements } from './reports.js';

interface CompanyRow extends Record<string, unknown> {
  base_currency: string;
}

interface CreditFacilityDbRow extends Record<string, unknown> {
  facility_name: string;
  commitment_limit: string;
  current_drawn: string;
  interest_rate_pct: string;
  min_cash_buffer: string;
}

interface TreasuryLineDbRow extends Record<string, unknown> {
  week_index: number;
  week_label: string;
  cash_receipts: string;
  cash_disbursements: string;
}

interface LatestGlPeriodRow extends Record<string, unknown> {
  code: string;
  fiscal_year: number;
}

interface ScenarioVersionRow extends Record<string, unknown> {
  scenario_id: string;
  plan_version_id: string;
}

async function readCompanyScale(db: SqlExecutor, companyId: string): Promise<0 | 2 | 3> {
  const res = await db.query<CompanyRow>(
    `SELECT base_currency FROM company WHERE id = $1`,
    [companyId],
  );
  const currency = res.rows[0]?.base_currency;
  if (!currency) {
    throw new AppError('NOT_FOUND', { userMessage: 'The company workspace could not be found.' });
  }
  return scaleForCurrency(currency);
}

function validateFacilityInput(input: CreditFacilityInput): void {
  const limit = money(input.commitmentLimit);
  const drawn = money(input.currentDrawn);
  const rate = money(input.interestRatePct);
  const minCash = money(input.minCashBuffer);

  if (limit.lt(0) || drawn.lt(0) || rate.lt(0) || minCash.lt(0)) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Credit facility limits, drawn balance, interest rate, and min cash buffer must be non-negative.',
    });
  }
  if (drawn.gt(limit)) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Current revolver drawn cannot exceed facility commitment limit.',
    });
  }
}

async function readLiveGlCashPosition(
  db: SqlExecutor,
  companyId: string,
  scale: 0 | 2 | 3,
): Promise<{ readonly openingCash: string; readonly openingCashPeriodCode: string | null; readonly hasPostedCash: boolean }> {
  const latestRes = await db.query<LatestGlPeriodRow>(
    `SELECT fp.code, fp.fiscal_year
       FROM gl_entry ge
       JOIN fiscal_period fp
         ON fp.company_id = ge.company_id AND fp.id = ge.period_id
      WHERE ge.company_id = $1
        AND ${activeBatchPredicate('ge')}
      ORDER BY fp.fiscal_year DESC, fp.period_no DESC
      LIMIT 1`,
    [companyId],
  );
  const latest = latestRes.rows[0];
  if (!latest) {
    return {
      openingCash: serialize(money('0'), scale),
      openingCashPeriodCode: null,
      hasPostedCash: false,
    };
  }

  const stmts = await getFinancialStatements(db, {
    companyId,
    throughPeriodCode: latest.code,
    fiscalYear: latest.fiscal_year,
  });
  const cashStr = stmts.balanceSheet.byKey['bs.asset.cash'] ?? stmts.balanceSheet.cashBalance;
  return {
    openingCash: serialize(money(cashStr), scale),
    openingCashPeriodCode: latest.code,
    hasPostedCash: true,
  };
}

export async function getCreditFacility(
  db: SqlExecutor,
  companyId: string,
  scale: 0 | 2 | 3 = 2,
): Promise<{ readonly facility: CreditFacilityInput; readonly hasPersistedFacility: boolean }> {
  const result = await db.query<CreditFacilityDbRow>(
    `SELECT facility_name, commitment_limit, current_drawn, interest_rate_pct, min_cash_buffer
       FROM credit_facility
      WHERE company_id = $1
      ORDER BY updated_at DESC
      LIMIT 1`,
    [companyId],
  );
  if (result.rows.length === 0) {
    return {
      hasPersistedFacility: false,
      facility: {
        facilityName: 'Primary Revolver',
        commitmentLimit: serialize(money('0'), scale),
        currentDrawn: serialize(money('0'), scale),
        interestRatePct: '0.0000',
        minCashBuffer: serialize(money('0'), scale),
      },
    };
  }
  const r = result.rows[0]!;
  return {
    hasPersistedFacility: true,
    facility: {
      facilityName: r.facility_name,
      commitmentLimit: serialize(money(r.commitment_limit), scale),
      currentDrawn: serialize(money(r.current_drawn), scale),
      interestRatePct: r.interest_rate_pct,
      minCashBuffer: serialize(money(r.min_cash_buffer), scale),
    },
  };
}

export async function upsertCreditFacility(
  tx: SqlExecutor,
  companyId: string,
  actorId: string,
  input: CreditFacilityInput,
): Promise<CreditFacilityInput> {
  const scale = await readCompanyScale(tx, companyId);
  validateFacilityInput(input);

  await tx.query(
    `INSERT INTO credit_facility (company_id, facility_name, commitment_limit, current_drawn, interest_rate_pct, min_cash_buffer, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, clock_timestamp())
     ON CONFLICT (company_id, facility_name) DO UPDATE SET
       commitment_limit = EXCLUDED.commitment_limit,
       current_drawn = EXCLUDED.current_drawn,
       interest_rate_pct = EXCLUDED.interest_rate_pct,
       min_cash_buffer = EXCLUDED.min_cash_buffer,
       updated_at = clock_timestamp()`,
    [companyId, input.facilityName, input.commitmentLimit, input.currentDrawn, input.interestRatePct, input.minCashBuffer],
  );

  await appendAuditLog(tx, {
    companyId,
    actorId,
    action: 'treasury.upsert_facility',
    targetTable: 'credit_facility',
    targetId: companyId,
    oldPayload: null,
    newPayload: input,
    occurredAt: new Date().toISOString(),
  });

  const saved = await getCreditFacility(tx, companyId, scale);
  return saved.facility;
}

async function resolveReadScenarioAndVersion(
  db: SqlExecutor,
  companyId: string,
  scenarioIdOpt?: string | null,
  planVersionIdOpt?: string | null,
): Promise<{ readonly scenarioId: string | null; readonly planVersionId: string | null }> {
  if (scenarioIdOpt && planVersionIdOpt) {
    const check = await db.query<ScenarioVersionRow>(
      `SELECT pv.scenario_id, pv.id AS plan_version_id
         FROM plan_version pv
        WHERE pv.company_id = $1 AND pv.scenario_id = $2 AND pv.id = $3`,
      [companyId, scenarioIdOpt, planVersionIdOpt],
    );
    const row = check.rows[0];
    if (!row) {
      throw new AppError('NOT_FOUND', {
        userMessage: 'Requested planning scenario or version does not belong to this company.',
      });
    }
    return { scenarioId: row.scenario_id, planVersionId: row.plan_version_id };
  }

  if (scenarioIdOpt) {
    const check = await db.query<ScenarioVersionRow>(
      `SELECT pv.scenario_id, pv.id AS plan_version_id
         FROM plan_version pv
        WHERE pv.company_id = $1 AND pv.scenario_id = $2
        ORDER BY pv.is_current DESC, pv.version_no DESC
        LIMIT 1`,
      [companyId, scenarioIdOpt],
    );
    const row = check.rows[0];
    if (!row) {
      throw new AppError('NOT_FOUND', {
        userMessage: 'Requested planning scenario has no active version for this company.',
      });
    }
    return { scenarioId: row.scenario_id, planVersionId: row.plan_version_id };
  }

  const latest = await db.query<ScenarioVersionRow>(
    `SELECT s.id AS scenario_id, pv.id AS plan_version_id
       FROM scenario s
       JOIN plan_version pv
         ON pv.company_id = s.company_id
        AND pv.scenario_id = s.id
        AND pv.is_current = true
      WHERE s.company_id = $1
      ORDER BY (s.name = 'Cash Forecast') DESC, pv.created_at DESC
      LIMIT 1`,
    [companyId],
  );
  const row = latest.rows[0];
  if (!row) {
    return { scenarioId: null, planVersionId: null };
  }
  return { scenarioId: row.scenario_id, planVersionId: row.plan_version_id };
}

async function resolveOrCreateWriteScenarioAndVersion(
  tx: SqlExecutor,
  companyId: string,
  scenarioIdOpt?: string | null,
  planVersionIdOpt?: string | null,
): Promise<{ readonly scenarioId: string; readonly planVersionId: string }> {
  const existing = await resolveReadScenarioAndVersion(tx, companyId, scenarioIdOpt, planVersionIdOpt);
  if (existing.scenarioId && existing.planVersionId) {
    return { scenarioId: existing.scenarioId, planVersionId: existing.planVersionId };
  }

  const scenRes = await tx.query<{ id: string }>(
    `INSERT INTO scenario (company_id, kind, name, status)
     VALUES ($1, 'forecast', 'Cash Forecast', 'draft')
     ON CONFLICT (company_id, name) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [companyId],
  );
  const scenarioId = scenRes.rows[0]!.id;

  const existingVerRes = await tx.query<{ id: string }>(
    `SELECT id FROM plan_version
      WHERE company_id = $1 AND scenario_id = $2 AND is_current = true
      ORDER BY version_no DESC
      LIMIT 1`,
    [companyId, scenarioId],
  );
  if (existingVerRes.rows[0]) {
    return { scenarioId, planVersionId: existingVerRes.rows[0].id };
  }

  const verRes = await tx.query<{ id: string }>(
    `INSERT INTO plan_version (company_id, scenario_id, version_no, label, is_current)
     VALUES ($1, $2, 1, 'Cash Forecast v1', true)
     RETURNING id`,
    [companyId, scenarioId],
  );
  return { scenarioId, planVersionId: verRes.rows[0]!.id };
}

function buildDefaultWeeklyLines(scale: 0 | 2 | 3): readonly WeeklyCashLineInput[] {
  const zero = serialize(money('0'), scale);
  const defaults: WeeklyCashLineInput[] = [];
  for (let i = 1; i <= 13; i += 1) {
    defaults.push({
      weekIndex: i,
      weekLabel: `W${String(i).padStart(2, '0')}`,
      cashReceipts: zero,
      cashDisbursements: zero,
    });
  }
  return defaults;
}

export async function listWeeklyCashLines(
  db: SqlExecutor,
  companyId: string,
  scenarioId: string | null,
  planVersionId: string | null,
  scale: 0 | 2 | 3 = 2,
): Promise<{ readonly lines: readonly WeeklyCashLineInput[]; readonly hasPersistedWeeks: boolean }> {
  if (!scenarioId || !planVersionId) {
    return { lines: buildDefaultWeeklyLines(scale), hasPersistedWeeks: false };
  }

  const result = await db.query<TreasuryLineDbRow>(
    `SELECT week_index, week_label, cash_receipts, cash_disbursements
       FROM treasury_forecast_line
      WHERE company_id = $1 AND scenario_id = $2 AND plan_version_id = $3
      ORDER BY week_index ASC`,
    [companyId, scenarioId, planVersionId],
  );

  if (result.rows.length === 0) {
    return { lines: buildDefaultWeeklyLines(scale), hasPersistedWeeks: false };
  }

  const byWeek = new Map<number, WeeklyCashLineInput>();
  for (const r of result.rows) {
    byWeek.set(r.week_index, {
      weekIndex: r.week_index,
      weekLabel: r.week_label,
      cashReceipts: serialize(money(r.cash_receipts), scale),
      cashDisbursements: serialize(money(r.cash_disbursements), scale),
    });
  }

  const merged: WeeklyCashLineInput[] = [];
  const zero = serialize(money('0'), scale);
  for (let i = 1; i <= 13; i += 1) {
    merged.push(
      byWeek.get(i) ?? {
        weekIndex: i,
        weekLabel: `W${String(i).padStart(2, '0')}`,
        cashReceipts: zero,
        cashDisbursements: zero,
      },
    );
  }

  return { lines: merged, hasPersistedWeeks: true };
}

export async function upsertWeeklyCashLines(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly scenarioId?: string | null;
    readonly planVersionId?: string | null;
    readonly lines: readonly WeeklyCashLineInput[];
  },
): Promise<SaveWeeklyCashLinesResponse> {
  const { companyId, actorId, lines } = params;
  const scale = await readCompanyScale(tx, companyId);
  const { scenarioId, planVersionId } = await resolveOrCreateWriteScenarioAndVersion(
    tx,
    companyId,
    params.scenarioId,
    params.planVersionId,
  );

  const { openingCash } = await readLiveGlCashPosition(tx, companyId, scale);
  const { facility } = await getCreditFacility(tx, companyId, scale);
  const computed = buildThirteenWeekCashForecast(openingCash, facility, lines, scale);

  for (const row of computed.rows) {
    await tx.query(
      `INSERT INTO treasury_forecast_line (
         company_id, scenario_id, plan_version_id, week_index, week_label,
         cash_receipts, cash_disbursements, revolver_draw, revolver_paydown, ending_cash, covenant_breach
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (company_id, scenario_id, plan_version_id, week_index) DO UPDATE SET
         week_label = EXCLUDED.week_label,
         cash_receipts = EXCLUDED.cash_receipts,
         cash_disbursements = EXCLUDED.cash_disbursements,
         revolver_draw = EXCLUDED.revolver_draw,
         revolver_paydown = EXCLUDED.revolver_paydown,
         ending_cash = EXCLUDED.ending_cash,
         covenant_breach = EXCLUDED.covenant_breach`,
      [
        companyId,
        scenarioId,
        planVersionId,
        row.weekIndex,
        row.weekLabel,
        row.cashReceipts,
        row.cashDisbursements,
        row.revolverDraw,
        row.revolverPaydown,
        row.endingCash,
        row.covenantBreach,
      ],
    );
  }

  await appendAuditLog(tx, {
    companyId,
    actorId,
    action: 'treasury.upsert_weeks',
    targetTable: 'treasury_forecast_line',
    targetId: planVersionId,
    oldPayload: null,
    newPayload: {
      scenarioId,
      planVersionId,
      breachCount: computed.breaches.length,
      runwayDisplay: computed.runway.runwayDisplay,
      endingCashWeek13: computed.runway.cashBalance,
    },
    occurredAt: new Date().toISOString(),
  });

  return {
    ok: true,
    scenarioId,
    planVersionId,
    savedCount: 13,
  };
}

export async function getTreasuryForecast(
  db: SqlExecutor,
  companyId: string,
  scenarioIdOpt?: string | null,
  planVersionIdOpt?: string | null,
): Promise<TreasuryForecastPayload> {
  const scale = await readCompanyScale(db, companyId);
  const { openingCash, openingCashPeriodCode, hasPostedCash } = await readLiveGlCashPosition(
    db,
    companyId,
    scale,
  );
  const { scenarioId, planVersionId } = await resolveReadScenarioAndVersion(
    db,
    companyId,
    scenarioIdOpt,
    planVersionIdOpt,
  );
  const { facility, hasPersistedFacility } = await getCreditFacility(db, companyId, scale);
  const { lines: weeklyLines, hasPersistedWeeks } = await listWeeklyCashLines(
    db,
    companyId,
    scenarioId,
    planVersionId,
    scale,
  );
  const forecast = buildThirteenWeekCashForecast(openingCash, facility, weeklyLines, scale);

  return {
    companyId,
    scenarioId,
    planVersionId,
    openingCash,
    openingCashPeriodCode,
    hasPostedCash,
    hasPersistedFacility,
    hasPersistedWeeks,
    facility,
    rows: [...forecast.rows],
    breaches: [...forecast.breaches],
    runway: forecast.runway,
  };
}
