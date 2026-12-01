/**
 * OneFP&A Sales Quotas & Commission Accrual Repository (`/server/db/repositories/sales.ts`)
 * SPEC.md §7.7, WI-0051B, DEC-030.
 */

import { money, scaleForCurrency, serialize, STORAGE_SCALE } from '../../../core/money/index.js';
import {
  compileSalesToDrivers,
  computeSalesPlan,
  SalesCoreError,
  validateCommissionTiers,
} from '../../../core/modules/sales.js';
import { canActorCreateTask } from '../../../core/workflow/index.js';
import { AppError } from '../../../shared/errors.js';
import type {
  CommissionTierInput,
  SalesCommitRequest,
  SalesCommitResponse,
  SalesQuotaInput,
  SalesWorkspaceResponse,
} from '../../../shared/sales.js';
import { appendAuditLog } from '../../audit/index.js';
import type { SqlExecutor } from '../migrate.js';
import { commitDriverPlan } from './planning.js';
import { getMemberRole } from './workflow.js';

interface CompanyRow extends Record<string, unknown> {
  base_currency: string;
}

interface PeriodRow extends Record<string, unknown> {
  id: string;
  code: string;
  fiscal_year: number;
  lock_status: string;
}

interface YearRow extends Record<string, unknown> {
  fiscal_year: number | null;
}

interface AccountRow extends Record<string, unknown> {
  code: string;
  name: string;
  statement_line_key: string;
}

interface SalesQuotaDbRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  rep_code: string;
  rep_name: string;
  segment: string;
  entity_code: string;
  start_period_code: string;
  ramp_months: number;
  monthly_quota: string | number;
  attainment_ratio: string | number;
  bookings_by_period_json: Record<string, string> | string;
  revenue_account_code: string;
  commission_account_code: string;
}

interface CommissionTierDbRow extends Record<string, unknown> {
  id: string;
  tier_code: string;
  min_attainment_pct: string | number;
  max_attainment_pct: string | number | null;
  commission_rate: string | number;
}

function formatPct(raw: string | number): string {
  return serialize(money(String(raw)), 2);
}

function formatRatio(raw: string | number): string {
  return serialize(money(String(raw)), 4);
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

async function readYearPeriods(
  db: SqlExecutor,
  companyId: string,
  fiscalYear: number,
): Promise<readonly PeriodRow[]> {
  const res = await db.query<PeriodRow>(
    `SELECT id, code, fiscal_year, lock_status
       FROM fiscal_period
      WHERE company_id = $1
        AND fiscal_year = $2
        AND is_adjustment = false
      ORDER BY period_no ASC`,
    [companyId, fiscalYear],
  );
  if (res.rows.length === 0) {
    throw new AppError('PERIOD_NOT_FOUND', {
      userMessage: `No fiscal periods exist for fiscal year ${String(fiscalYear)}.`,
    });
  }
  return res.rows;
}

async function readAvailableAccounts(
  db: SqlExecutor,
  companyId: string,
): Promise<readonly AccountRow[]> {
  const res = await db.query<AccountRow>(
    `SELECT code, name, statement_line_key
       FROM account
      WHERE company_id = $1
        AND active = true
        AND is_postable = true
      ORDER BY code ASC`,
    [companyId],
  );
  return res.rows;
}

export async function listSalesQuotas(
  db: SqlExecutor,
  companyId: string,
  currencyScale?: 0 | 2 | 3,
): Promise<readonly SalesQuotaInput[]> {
  const scale = currencyScale ?? (await readCompanyCurrency(db, companyId)).currencyScale;
  const res = await db.query<SalesQuotaDbRow>(
    `SELECT id, company_id, rep_code, rep_name, segment, entity_code,
            start_period_code, ramp_months, monthly_quota, attainment_ratio,
            bookings_by_period_json, revenue_account_code, commission_account_code
       FROM sales_quota
      WHERE company_id = $1
      ORDER BY rep_code ASC`,
    [companyId],
  );

  return res.rows.map((r) => {
    const rawOverrides =
      typeof r.bookings_by_period_json === 'string'
        ? (JSON.parse(r.bookings_by_period_json) as Record<string, string>)
        : r.bookings_by_period_json;
    const formattedOverrides: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawOverrides ?? {})) {
      formattedOverrides[k] = serialize(money(String(v)), scale);
    }

    return {
      id: r.id,
      companyId: r.company_id,
      repCode: r.rep_code,
      repName: r.rep_name,
      segment: r.segment,
      entityCode: r.entity_code,
      startPeriodCode: r.start_period_code,
      rampMonths: r.ramp_months,
      monthlyQuota: serialize(money(String(r.monthly_quota)), scale),
      attainmentRatio: formatRatio(r.attainment_ratio),
      bookingsByPeriod: formattedOverrides,
      revenueAccountCode: r.revenue_account_code,
      commissionAccountCode: r.commission_account_code,
    };
  });
}

export async function listCommissionTiers(
  db: SqlExecutor,
  companyId: string,
): Promise<readonly CommissionTierInput[]> {
  const res = await db.query<CommissionTierDbRow>(
    `SELECT id, tier_code, min_attainment_pct, max_attainment_pct, commission_rate
       FROM commission_tier
      WHERE company_id = $1
      ORDER BY min_attainment_pct ASC`,
    [companyId],
  );

  return res.rows.map((r) => ({
    id: r.id,
    tierCode: r.tier_code,
    minAttainmentPct: formatPct(r.min_attainment_pct),
    maxAttainmentPct: r.max_attainment_pct === null ? null : formatPct(r.max_attainment_pct),
    commissionRate: formatRatio(r.commission_rate),
  }));
}

export async function getSalesWorkspace(
  db: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly fiscalYear?: number | null;
  },
): Promise<SalesWorkspaceResponse> {
  const { baseCurrency, currencyScale } = await readCompanyCurrency(db, params.companyId);
  const actorRole = await getMemberRole(db, params.companyId, params.actorId);
  const fiscalYear = await resolveFiscalYear(db, params.companyId, params.fiscalYear);
  const periodRows = await readYearPeriods(db, params.companyId, fiscalYear);
  const periods = periodRows.map((p) => p.code);
  const accounts = await readAvailableAccounts(db, params.companyId);
  const quotas = await listSalesQuotas(db, params.companyId, currencyScale);
  const tiers = await listCommissionTiers(db, params.companyId);

  let computation: SalesWorkspaceResponse['computation'] = null;
  if (quotas.length > 0 && tiers.length > 0) {
    try {
      const evaluated = computeSalesPlan({
        quotas,
        tiers,
        periods,
        currencyDecimals: currencyScale,
      });
      computation = {
        ...evaluated,
        periods: [...evaluated.periods],
        rows: evaluated.rows.map((r) => ({ ...r })),
        totalsByPeriod: { ...evaluated.totalsByPeriod },
      };
    } catch (error) {
      if (error instanceof SalesCoreError) {
        computation = null;
      } else {
        throw error;
      }
    }
  }

  return {
    companyId: params.companyId,
    baseCurrency,
    currencyScale,
    fiscalYear,
    actorRole,
    periods,
    quotas: quotas.map((q) => ({ ...q })),
    tiers: tiers.map((t) => ({ ...t })),
    availableAccounts: accounts.map((a) => ({
      code: a.code,
      name: a.name,
      statementLineKey: a.statement_line_key,
    })),
    computation,
  };
}

export async function upsertSalesQuotas(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly quotas: readonly SalesQuotaInput[];
    readonly occurredAt: string;
  },
): Promise<readonly SalesQuotaInput[]> {
  const actorRole = await getMemberRole(tx, params.companyId, params.actorId);
  if (!canActorCreateTask(actorRole)) {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: `Role "${actorRole}" is read-only for Sales planning; owner or editor access is required.`,
    });
  }

  const { currencyScale } = await readCompanyCurrency(tx, params.companyId);
  const allPeriodsRes = await tx.query<{ code: string }>(
    `SELECT code FROM fiscal_period WHERE company_id = $1 AND is_adjustment = false`,
    [params.companyId],
  );
  const validPeriods = new Set(allPeriodsRes.rows.map((r) => r.code));
  const accounts = await readAvailableAccounts(tx, params.companyId);
  const validAccounts = new Set(accounts.map((a) => a.code));

  const seenRepCodes = new Set<string>();
  const issues: string[] = [];

  for (const rep of params.quotas) {
    const code = rep.repCode.trim();
    if (seenRepCodes.has(code)) {
      issues.push(`DUPLICATE_REP_CODE:${code}`);
      continue;
    }
    seenRepCodes.add(code);

    if (!validPeriods.has(rep.startPeriodCode.trim())) {
      issues.push(`UNKNOWN_START_PERIOD:${code}/${rep.startPeriodCode}`);
    }
    if (!validAccounts.has(rep.revenueAccountCode.trim())) {
      issues.push(`UNKNOWN_REVENUE_ACCOUNT:${code}/${rep.revenueAccountCode}`);
    }
    if (!validAccounts.has(rep.commissionAccountCode.trim())) {
      issues.push(`UNKNOWN_COMMISSION_ACCOUNT:${code}/${rep.commissionAccountCode}`);
    }
    if (money(rep.monthlyQuota).lt(0)) {
      issues.push(`NEGATIVE_QUOTA:${code}`);
    }
    if (money(rep.attainmentRatio).lt(0)) {
      issues.push(`NEGATIVE_ATTAINMENT_RATIO:${code}`);
    }
    for (const [pCode, val] of Object.entries(rep.bookingsByPeriod ?? {})) {
      if (!validPeriods.has(pCode)) {
        issues.push(`UNKNOWN_OVERRIDE_PERIOD:${code}/${pCode}`);
      }
      if (money(val).lt(0)) {
        issues.push(`NEGATIVE_OVERRIDE_BOOKING:${code}/${pCode}`);
      }
    }
  }

  if (issues.length > 0) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Sales quota validation failed; no changes were saved.',
      details: { issues },
    });
  }

  const keepCodes = [...seenRepCodes];
  if (keepCodes.length === 0) {
    await tx.query('DELETE FROM sales_quota WHERE company_id = $1', [params.companyId]);
  } else {
    const placeholders = keepCodes.map((_, i) => `$${String(i + 2)}`).join(', ');
    await tx.query(
      `DELETE FROM sales_quota WHERE company_id = $1 AND rep_code NOT IN (${placeholders})`,
      [params.companyId, ...keepCodes],
    );
  }

  for (const rep of params.quotas) {
    const normalizedOverrides: Record<string, string> = {};
    for (const [k, v] of Object.entries(rep.bookingsByPeriod ?? {})) {
      normalizedOverrides[k] = serialize(money(v), STORAGE_SCALE);
    }

    await tx.query(
      `INSERT INTO sales_quota (
         company_id, rep_code, rep_name, segment, entity_code,
         start_period_code, ramp_months, monthly_quota, attainment_ratio,
         bookings_by_period_json, revenue_account_code, commission_account_code,
         created_by, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5,
         $6, $7, $8, $9,
         $10::jsonb, $11, $12,
         $13, clock_timestamp()
       )
       ON CONFLICT (company_id, rep_code) DO UPDATE SET
         rep_name = EXCLUDED.rep_name,
         segment = EXCLUDED.segment,
         entity_code = EXCLUDED.entity_code,
         start_period_code = EXCLUDED.start_period_code,
         ramp_months = EXCLUDED.ramp_months,
         monthly_quota = EXCLUDED.monthly_quota,
         attainment_ratio = EXCLUDED.attainment_ratio,
         bookings_by_period_json = EXCLUDED.bookings_by_period_json,
         revenue_account_code = EXCLUDED.revenue_account_code,
         commission_account_code = EXCLUDED.commission_account_code,
         updated_at = clock_timestamp()`,
      [
        params.companyId,
        rep.repCode.trim(),
        rep.repName.trim(),
        rep.segment.trim(),
        rep.entityCode.trim(),
        rep.startPeriodCode.trim(),
        rep.rampMonths,
        serialize(money(rep.monthlyQuota), STORAGE_SCALE),
        serialize(money(rep.attainmentRatio), STORAGE_SCALE),
        JSON.stringify(normalizedOverrides),
        rep.revenueAccountCode.trim(),
        rep.commissionAccountCode.trim(),
        params.actorId,
      ],
    );
  }

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'sales.quotas_save',
    targetTable: 'sales_quota',
    targetId: params.companyId,
    oldPayload: null,
    newPayload: {
      quotaCount: keepCodes.length,
      repCodes: keepCodes,
    },
    occurredAt: params.occurredAt,
  });

  return listSalesQuotas(tx, params.companyId, currencyScale);
}

export async function upsertCommissionTiers(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly tiers: readonly CommissionTierInput[];
    readonly occurredAt: string;
  },
): Promise<readonly CommissionTierInput[]> {
  const actorRole = await getMemberRole(tx, params.companyId, params.actorId);
  if (!canActorCreateTask(actorRole)) {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: `Role "${actorRole}" is read-only for Commission tiers; owner or editor access is required.`,
    });
  }

  try {
    validateCommissionTiers(params.tiers);
  } catch (error) {
    if (error instanceof SalesCoreError) {
      throw new AppError('VALIDATION_FAILED', { userMessage: error.message });
    }
    throw error;
  }

  await tx.query('DELETE FROM commission_tier WHERE company_id = $1', [params.companyId]);

  for (const tier of params.tiers) {
    await tx.query(
      `INSERT INTO commission_tier (
         company_id, tier_code, min_attainment_pct, max_attainment_pct, commission_rate, created_by
       ) VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        params.companyId,
        tier.tierCode.trim(),
        serialize(money(tier.minAttainmentPct), STORAGE_SCALE),
        tier.maxAttainmentPct === null ? null : serialize(money(tier.maxAttainmentPct), STORAGE_SCALE),
        serialize(money(tier.commissionRate), STORAGE_SCALE),
        params.actorId,
      ],
    );
  }

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'sales.tiers_save',
    targetTable: 'commission_tier',
    targetId: params.companyId,
    oldPayload: null,
    newPayload: {
      tierCount: params.tiers.length,
      tierCodes: params.tiers.map((t) => t.tierCode.trim()),
    },
    occurredAt: params.occurredAt,
  });

  return listCommissionTiers(tx, params.companyId);
}

export async function commitSalesPlan(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly request: SalesCommitRequest;
    readonly occurredAt: string;
  },
): Promise<SalesCommitResponse> {
  const actorRole = await getMemberRole(tx, params.companyId, params.actorId);
  if (!canActorCreateTask(actorRole)) {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: `Role "${actorRole}" cannot commit Sales plans; owner or editor access is required.`,
    });
  }

  const { currencyScale } = await readCompanyCurrency(tx, params.companyId);
  const fiscalYear = await resolveFiscalYear(tx, params.companyId, params.request.fiscalYear);
  const periodRows = await readYearPeriods(tx, params.companyId, fiscalYear);

  const hardClosedPeriod = periodRows.find((p) => p.lock_status === 'hard_closed');
  if (hardClosedPeriod) {
    throw new AppError('PERIOD_LOCKED', {
      userMessage: `Period ${hardClosedPeriod.code} is hard-closed and cannot accept Sales plan commits.`,
      details: { periodCode: hardClosedPeriod.code },
    });
  }

  const scenRes = await tx.query<{ id: string; status: string }>(
    `SELECT id, status FROM scenario WHERE company_id = $1 AND name = $2`,
    [params.companyId, params.request.scenarioName],
  );
  if (scenRes.rows[0]?.status === 'locked') {
    throw new AppError('MODEL_VERSION_LOCKED', {
      userMessage: `Scenario "${params.request.scenarioName}" is locked and cannot accept Sales plan commits.`,
    });
  }

  const quotas = await listSalesQuotas(tx, params.companyId, currencyScale);
  if (quotas.length === 0) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Register at least one sales rep quota before committing to a plan scenario.',
    });
  }

  const tiers = await listCommissionTiers(tx, params.companyId);
  if (tiers.length === 0) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Configure commission tiers starting at 0.00% attainment before committing.',
    });
  }

  const periods = periodRows.map((p) => p.code);
  let compiled: ReturnType<typeof compileSalesToDrivers>;
  try {
    compiled = compileSalesToDrivers(quotas, tiers, periods, currencyScale);
  } catch (error) {
    if (error instanceof SalesCoreError) {
      throw new AppError('VALIDATION_FAILED', { userMessage: error.message });
    }
    throw error;
  }

  // §2.4 One-Engine Law: Sales bookings & commission drivers commit into `/core/planning`.
  const commit = await commitDriverPlan(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    input: {
      fiscalYear,
      scenarioName: params.request.scenarioName,
      scenarioKind: params.request.scenarioKind,
      periods,
      drivers: compiled.drivers.map((d) => ({
        ...d,
        ...(d.periodOverrides === undefined ? {} : { periodOverrides: { ...d.periodOverrides } }),
      })),
    },
    occurredAt: params.occurredAt,
  });

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'sales.plan_commit',
    targetTable: 'plan_version',
    targetId: commit.planVersionId,
    oldPayload: null,
    newPayload: {
      scenarioId: commit.scenarioId,
      scenarioName: commit.scenarioName,
      versionNo: commit.versionNo,
      driversCount: compiled.drivers.length,
      lineCount: commit.lineCount,
      totalBookingsCommitted: compiled.computation.totalProjectedBookings,
      totalCommissionsCommitted: compiled.computation.totalCommissionAccrual,
    },
    occurredAt: params.occurredAt,
  });

  return {
    scenarioId: commit.scenarioId,
    scenarioName: commit.scenarioName,
    planVersionId: commit.planVersionId,
    versionNo: commit.versionNo,
    driversCount: compiled.drivers.length,
    lineCount: commit.lineCount,
    totalBookingsCommitted: compiled.computation.totalProjectedBookings,
    totalCommissionsCommitted: compiled.computation.totalCommissionAccrual,
  };
}
