import { randomUUID } from 'node:crypto';
import {
  computeArchiveChecksum,
  validateArchiveReadiness,
  validateRetentionPolicyInput,
} from '../../../core/archiving/index.js';
import { add, money, scaleForCurrency, serialize, sub } from '../../../core/money/index.js';
import { appendAuditLog } from '../../audit/index.js';
import { AppError } from '../../../shared/errors.js';
import type {
  ArchivingMutationResponse,
  ArchivingOverviewResponse,
  FiscalYearArchiveRecord,
  FiscalYearSummaryStatus,
  MultiYearFiscalSummaryRow,
  RetentionDataClass,
  RetentionPolicyInput,
  RetentionPolicyRecord,
} from '../../../shared/archiving.js';
import type { SqlExecutor } from '../migrate.js';
import { activeBatchPredicate } from './import.js';

/**
 * M4 Retention Policy & Cold Fiscal-Year Archive Repository
 * (SPEC §8.2 WI-0061A/B, MASTER_PROMPT §12.9 RETN1–RETN3).
 *
 * All cold archive snapshots execute inside atomic DB transactions backed by
 * `hard_closed` verification and append-only `audit_log` hash chains.
 */

type ActorRole = 'owner' | 'editor' | 'reviewer' | 'viewer';

interface PolicyDbRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  data_class: RetentionDataClass;
  active_retention_days: number;
  archive_after_days: number;
  delete_after_days: number | null;
  hold_legal: boolean;
  updated_by: string;
  updated_at: string;
}

interface ArchiveDbRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  fiscal_year: number;
  status: 'archived' | 'restored';
  storage_tier: 'cold_archive' | 'warm_restored';
  entry_count: number;
  row_count: number;
  total_debit: string;
  total_credit: string;
  revenue_total: string;
  net_income: string;
  closing_cash: string;
  by_line_json: Record<string, string> | null;
  archive_checksum: string;
  reason: string;
  archived_by: string;
  archived_at: string;
  restored_by: string | null;
  restored_at: string | null;
  restore_reason: string | null;
}

interface PeriodCountDbRow extends Record<string, unknown> {
  fiscal_year: number;
  period_count: number;
  hard_closed_count: number;
}

interface LiveYearSummaryDbRow extends Record<string, unknown> {
  fiscal_year: number;
  entry_count: number;
  row_count: number;
  total_debit: string;
  total_credit: string;
  revenue_total: string;
  net_income: string;
  closing_cash: string;
}

interface YearLineAggregateDbRow extends Record<string, unknown> {
  statement_line_key: string;
  account_type: string;
  total_debit: string;
  total_credit: string;
}

async function requireMemberRole(
  db: SqlExecutor,
  companyId: string,
  userId: string,
): Promise<ActorRole> {
  const res = await db.query<{ role: ActorRole }>(
    `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
    [companyId, userId],
  );
  const role = res.rows[0]?.role;
  if (role === undefined) {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: 'You do not have access to this workspace.',
    });
  }
  return role;
}

async function loadCompanyCurrencyScale(db: SqlExecutor, companyId: string): Promise<0 | 2 | 3> {
  const res = await db.query<{ base_currency: string }>(
    `SELECT base_currency FROM company WHERE id = $1`,
    [companyId],
  );
  const currency = res.rows[0]?.base_currency;
  if (currency === undefined) {
    throw new AppError('NOT_FOUND', { userMessage: 'The company could not be found.' });
  }
  return scaleForCurrency(currency);
}

function mapPolicyRow(row: PolicyDbRow): RetentionPolicyRecord {
  return {
    id: row.id,
    companyId: row.company_id,
    dataClass: row.data_class,
    activeRetentionDays: Number(row.active_retention_days),
    archiveAfterDays: Number(row.archive_after_days),
    deleteAfterDays: row.delete_after_days === null ? null : Number(row.delete_after_days),
    holdLegal: Boolean(row.hold_legal),
    updatedBy: row.updated_by,
    updatedAt: String(row.updated_at),
  };
}

function mapArchiveRow(row: ArchiveDbRow, scale: 0 | 2 | 3): FiscalYearArchiveRecord {
  const byLine: Record<string, string> = {};
  const rawByLine = row.by_line_json ?? {};
  for (const [k, v] of Object.entries(rawByLine)) {
    byLine[k] = serialize(money(String(v)), scale);
  }
  return {
    id: row.id,
    companyId: row.company_id,
    fiscalYear: Number(row.fiscal_year),
    status: row.status,
    storageTier: row.storage_tier,
    entryCount: Number(row.entry_count),
    rowCount: Number(row.row_count),
    totalDebit: serialize(money(row.total_debit), scale),
    totalCredit: serialize(money(row.total_credit), scale),
    revenueTotal: serialize(money(row.revenue_total), scale),
    netIncome: serialize(money(row.net_income), scale),
    closingCash: serialize(money(row.closing_cash), scale),
    byLine,
    archiveChecksum: row.archive_checksum,
    reason: row.reason,
    archivedBy: row.archived_by,
    archivedAt: String(row.archived_at),
    restoredBy: row.restored_by,
    restoredAt: row.restored_at === null ? null : String(row.restored_at),
    restoreReason: row.restore_reason,
  };
}

export async function isFiscalYearArchived(
  db: SqlExecutor,
  companyId: string,
  fiscalYear: number,
): Promise<boolean> {
  const res = await db.query<{ id: string }>(
    `SELECT id
       FROM fiscal_year_archive
      WHERE company_id = $1
        AND fiscal_year = $2
        AND status = 'archived'
      LIMIT 1`,
    [companyId, fiscalYear],
  );
  return res.rows[0] !== undefined;
}

export async function assertFiscalYearNotArchived(
  db: SqlExecutor,
  companyId: string,
  fiscalYear: number,
  contextLabel = 'modify data',
): Promise<void> {
  const archived = await isFiscalYearArchived(db, companyId, fiscalYear);
  if (archived) {
    throw new AppError('PERIOD_LOCKED', {
      userMessage: `Fiscal year FY${String(fiscalYear)} is in cold archive; restore it before attempting to ${contextLabel}.`,
      details: { fiscalYear, coldArchived: true },
    });
  }
}

export async function getArchivingOverview(
  db: SqlExecutor,
  companyId: string,
): Promise<ArchivingOverviewResponse> {
  const scale = await loadCompanyCurrencyScale(db, companyId);
  const startMs = performance.now();

  const [policyRes, periodRes, archiveRes, liveSummaryRes] = await Promise.all([
    db.query<PolicyDbRow>(
      `SELECT id, company_id, data_class, active_retention_days, archive_after_days,
              delete_after_days, hold_legal, updated_by, updated_at::text AS updated_at
         FROM data_retention_policy
        WHERE company_id = $1
        ORDER BY data_class ASC`,
      [companyId],
    ),
    db.query<PeriodCountDbRow>(
      `SELECT fiscal_year,
              COUNT(*)::int AS period_count,
              COUNT(*) FILTER (WHERE lock_status = 'hard_closed')::int AS hard_closed_count
         FROM fiscal_period
        WHERE company_id = $1
        GROUP BY fiscal_year
        ORDER BY fiscal_year DESC`,
      [companyId],
    ),
    db.query<ArchiveDbRow>(
      `SELECT id, company_id, fiscal_year, status, storage_tier, entry_count, row_count,
              total_debit::text AS total_debit,
              total_credit::text AS total_credit,
              revenue_total::text AS revenue_total,
              net_income::text AS net_income,
              closing_cash::text AS closing_cash,
              by_line_json,
              archive_checksum, reason, archived_by,
              archived_at::text AS archived_at,
              restored_by,
              restored_at::text AS restored_at,
              restore_reason
         FROM fiscal_year_archive
        WHERE company_id = $1
        ORDER BY archived_at DESC, fiscal_year DESC`,
      [companyId],
    ),
    db.query<LiveYearSummaryDbRow>(
      `SELECT fp.fiscal_year,
              COUNT(DISTINCT ge.id)::int AS entry_count,
              COUNT(gl.id)::int AS row_count,
              COALESCE(SUM(gl.debit), 0)::text AS total_debit,
              COALESCE(SUM(gl.credit), 0)::text AS total_credit,
              COALESCE(SUM(CASE WHEN a.statement_line_key LIKE 'pl.revenue.%' THEN gl.credit - gl.debit ELSE 0 END), 0)::text AS revenue_total,
              COALESCE(SUM(CASE WHEN a.statement_line_key LIKE 'pl.%' THEN gl.credit - gl.debit ELSE 0 END), 0)::text AS net_income,
              COALESCE(SUM(CASE WHEN a.statement_line_key = 'bs.asset.cash' THEN gl.debit - gl.credit ELSE 0 END), 0)::text AS closing_cash
         FROM gl_line gl
         JOIN gl_entry ge ON ge.id = gl.entry_id
         JOIN fiscal_period fp ON fp.id = gl.period_id
         JOIN account a ON a.id = gl.account_id
        WHERE gl.company_id = $1
          AND ${activeBatchPredicate('ge')}
          AND NOT EXISTS (
            SELECT 1 FROM fiscal_year_archive fya
             WHERE fya.company_id = gl.company_id
               AND fya.fiscal_year = fp.fiscal_year
               AND fya.status = 'archived'
          )
        GROUP BY fp.fiscal_year
        ORDER BY fp.fiscal_year DESC`,
      [companyId],
    ),
  ]);

  const policies = policyRes.rows.map(mapPolicyRow);
  const archives = archiveRes.rows.map((r) => mapArchiveRow(r, scale));
  const activeArchiveByYear = new Map<number, FiscalYearArchiveRecord>();
  for (const arc of archives) {
    if (arc.status === 'archived') {
      activeArchiveByYear.set(arc.fiscalYear, arc);
    }
  }

  const fiscalYears: FiscalYearSummaryStatus[] = periodRes.rows.map((row) => {
    const year = Number(row.fiscal_year);
    const periodCount = Number(row.period_count);
    const hardClosedCount = Number(row.hard_closed_count);
    const allHardClosed = periodCount > 0 && hardClosedCount === periodCount;
    const activeArchive = activeArchiveByYear.get(year);
    const isArchived = activeArchive !== undefined;
    return {
      fiscalYear: year,
      periodCount,
      hardClosedCount,
      allHardClosed,
      isArchived,
      canArchive: allHardClosed && !isArchived,
      canRestore: isArchived,
      activeArchiveId: activeArchive?.id ?? null,
    };
  });

  const summaryByYear = new Map<number, MultiYearFiscalSummaryRow>();
  for (const row of liveSummaryRes.rows) {
    const fy = Number(row.fiscal_year);
    summaryByYear.set(fy, {
      fiscalYear: fy,
      sourceTier: 'active_gl',
      entryCount: Number(row.entry_count),
      rowCount: Number(row.row_count),
      totalDebit: serialize(money(row.total_debit), scale),
      totalCredit: serialize(money(row.total_credit), scale),
      revenueTotal: serialize(money(row.revenue_total), scale),
      netIncome: serialize(money(row.net_income), scale),
      closingCash: serialize(money(row.closing_cash), scale),
    });
  }
  for (const arc of activeArchiveByYear.values()) {
    summaryByYear.set(arc.fiscalYear, {
      fiscalYear: arc.fiscalYear,
      sourceTier: 'cold_archive',
      entryCount: arc.entryCount,
      rowCount: arc.rowCount,
      totalDebit: arc.totalDebit,
      totalCredit: arc.totalCredit,
      revenueTotal: arc.revenueTotal,
      netIncome: arc.netIncome,
      closingCash: arc.closingCash,
    });
  }
  const multiYearSummary = [...summaryByYear.values()].sort((a, b) => b.fiscalYear - a.fiscalYear);
  const summaryQueryDurationMs = Number((performance.now() - startMs).toFixed(2));

  return {
    companyId,
    policies,
    fiscalYears,
    archives,
    multiYearSummary,
    summaryQueryDurationMs,
  };
}

export async function upsertRetentionPolicy(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly input: RetentionPolicyInput;
    readonly occurredAt: string;
  },
): Promise<RetentionPolicyRecord> {
  const role = await requireMemberRole(tx, params.companyId, params.actorId);
  if (role !== 'owner' && role !== 'editor') {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: 'Only workspace owners and editors can update data retention policies.',
    });
  }

  const check = validateRetentionPolicyInput(params.input);
  if (!check.ok) {
    throw new AppError(check.errorCode, {
      userMessage: check.reason,
      details: { issues: [...check.issues] },
    });
  }

  const existingRes = await tx.query<PolicyDbRow>(
    `SELECT id, company_id, data_class, active_retention_days, archive_after_days,
            delete_after_days, hold_legal, updated_by, updated_at::text AS updated_at
       FROM data_retention_policy
      WHERE company_id = $1 AND data_class = $2`,
    [params.companyId, params.input.dataClass],
  );
  const oldRow = existingRes.rows[0] ?? null;

  const upsertedRes = await tx.query<PolicyDbRow>(
    `INSERT INTO data_retention_policy (
       company_id, data_class, active_retention_days, archive_after_days,
       delete_after_days, hold_legal, updated_by, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz)
     ON CONFLICT (company_id, data_class) DO UPDATE
       SET active_retention_days = EXCLUDED.active_retention_days,
           archive_after_days = EXCLUDED.archive_after_days,
           delete_after_days = EXCLUDED.delete_after_days,
           hold_legal = EXCLUDED.hold_legal,
           updated_by = EXCLUDED.updated_by,
           updated_at = EXCLUDED.updated_at
     RETURNING id, company_id, data_class, active_retention_days, archive_after_days,
               delete_after_days, hold_legal, updated_by, updated_at::text AS updated_at`,
    [
      params.companyId,
      params.input.dataClass,
      params.input.activeRetentionDays,
      params.input.archiveAfterDays,
      params.input.deleteAfterDays,
      params.input.holdLegal,
      params.actorId,
      params.occurredAt,
    ],
  );
  const saved = mapPolicyRow(upsertedRes.rows[0]!);

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'archiving.policy_upserted',
    targetTable: 'data_retention_policy',
    targetId: saved.id,
    oldPayload: oldRow === null ? null : mapPolicyRow(oldRow),
    newPayload: saved,
    occurredAt: params.occurredAt,
  });

  return saved;
}

export async function archiveFiscalYear(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly fiscalYear: number;
    readonly reason: string;
    readonly occurredAt: string;
  },
): Promise<ArchivingMutationResponse> {
  const role = await requireMemberRole(tx, params.companyId, params.actorId);
  if (role !== 'owner') {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: 'Only a workspace owner can move a closed fiscal year into cold archive.',
    });
  }

  const scale = await loadCompanyCurrencyScale(tx, params.companyId);

  const [periodsRes, hasArchiveRes] = await Promise.all([
    tx.query<{ code: string; lock_status: 'open' | 'soft_closed' | 'hard_closed' }>(
      `SELECT code, lock_status
         FROM fiscal_period
        WHERE company_id = $1 AND fiscal_year = $2
        ORDER BY period_no ASC`,
      [params.companyId, params.fiscalYear],
    ),
    isFiscalYearArchived(tx, params.companyId, params.fiscalYear),
  ]);

  const readiness = validateArchiveReadiness({
    fiscalYear: params.fiscalYear,
    periods: periodsRes.rows.map((r) => ({ code: r.code, lockStatus: r.lock_status })),
    hasActiveArchive: hasArchiveRes,
    reason: params.reason,
  });
  if (!readiness.ok) {
    throw new AppError(readiness.errorCode, {
      userMessage: readiness.reason,
      details: { issues: [...readiness.issues], fiscalYear: params.fiscalYear },
    });
  }

  const [countsRes, lineAggRes] = await Promise.all([
    tx.query<{
      entry_count: number;
      row_count: number;
      total_debit: string;
      total_credit: string;
    }>(
      `SELECT COUNT(DISTINCT ge.id)::int AS entry_count,
              COUNT(gl.id)::int AS row_count,
              COALESCE(SUM(gl.debit), 0)::text AS total_debit,
              COALESCE(SUM(gl.credit), 0)::text AS total_credit
         FROM gl_line gl
         JOIN gl_entry ge ON ge.id = gl.entry_id
         JOIN fiscal_period fp ON fp.id = gl.period_id
        WHERE gl.company_id = $1
          AND fp.fiscal_year = $2
          AND ${activeBatchPredicate('ge')}`,
      [params.companyId, params.fiscalYear],
    ),
    tx.query<YearLineAggregateDbRow>(
      `SELECT a.statement_line_key,
              a.type AS account_type,
              COALESCE(SUM(gl.debit), 0)::text AS total_debit,
              COALESCE(SUM(gl.credit), 0)::text AS total_credit
         FROM gl_line gl
         JOIN gl_entry ge ON ge.id = gl.entry_id
         JOIN fiscal_period fp ON fp.id = gl.period_id
         JOIN account a ON a.id = gl.account_id
        WHERE gl.company_id = $1
          AND fp.fiscal_year = $2
          AND ${activeBatchPredicate('ge')}
        GROUP BY a.statement_line_key, a.type
        ORDER BY a.statement_line_key ASC`,
      [params.companyId, params.fiscalYear],
    ),
  ]);

  const countsRow = countsRes.rows[0]!;
  const entryCount = Number(countsRow.entry_count);
  const rowCount = Number(countsRow.row_count);
  const totalDebitDec = money(countsRow.total_debit);
  const totalCreditDec = money(countsRow.total_credit);
  const totalDebit = serialize(totalDebitDec, scale);
  const totalCredit = serialize(totalCreditDec, scale);

  let revenueDec = money('0');
  let netIncomeDec = money('0');
  let closingCashDec = money('0');
  const byLine: Record<string, string> = {};

  for (const agg of lineAggRes.rows) {
    const deb = money(agg.total_debit);
    const cred = money(agg.total_credit);
    const creditMinusDebit = sub(cred, deb);
    const debitMinusCredit = sub(deb, cred);

    const lineValue =
      agg.statement_line_key.startsWith('pl.') || agg.statement_line_key.startsWith('bs.equity.') || agg.statement_line_key.startsWith('bs.liab.')
        ? creditMinusDebit
        : debitMinusCredit;

    byLine[agg.statement_line_key] = serialize(lineValue, scale);
    if (agg.statement_line_key.startsWith('pl.revenue.')) {
      revenueDec = add(revenueDec, creditMinusDebit);
    }
    if (agg.statement_line_key.startsWith('pl.')) {
      netIncomeDec = add(netIncomeDec, creditMinusDebit);
    }
    if (agg.statement_line_key === 'bs.asset.cash') {
      closingCashDec = add(closingCashDec, debitMinusCredit);
    }
  }

  const revenueTotal = serialize(revenueDec, scale);
  const netIncome = serialize(netIncomeDec, scale);
  const closingCash = serialize(closingCashDec, scale);
  const archiveChecksum = computeArchiveChecksum({
    companyId: params.companyId,
    fiscalYear: params.fiscalYear,
    entryCount,
    rowCount,
    totalDebit,
    totalCredit,
    revenueTotal,
    netIncome,
    closingCash,
    byLine,
  });

  const archiveId = randomUUID();
  const trimmedReason = params.reason.trim();
  const auditEntry = await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'archiving.fiscal_year_archived',
    targetTable: 'fiscal_year_archive',
    targetId: archiveId,
    oldPayload: { fiscalYear: params.fiscalYear, status: 'active' },
    newPayload: {
      fiscalYear: params.fiscalYear,
      status: 'archived',
      storageTier: 'cold_archive',
      entryCount,
      rowCount,
      totalDebit,
      totalCredit,
      archiveChecksum,
      reason: trimmedReason,
    },
    occurredAt: params.occurredAt,
  });
  if (auditEntry.id === undefined) {
    throw new AppError('INTERNAL_ERROR', { userMessage: 'Audit entry ID was not returned.' });
  }

  const insertedRes = await tx.query<ArchiveDbRow>(
    `INSERT INTO fiscal_year_archive (
       id, company_id, fiscal_year, status, storage_tier,
       entry_count, row_count, total_debit, total_credit,
       revenue_total, net_income, closing_cash, by_line_json,
       archive_checksum, reason, archived_by, archived_at, archive_audit_entry_id
     )
     VALUES (
       $1, $2, $3, 'archived', 'cold_archive',
       $4, $5, $6, $7,
       $8, $9, $10, $11::jsonb,
       $12, $13, $14, $15::timestamptz, $16
     )
     RETURNING id, company_id, fiscal_year, status, storage_tier, entry_count, row_count,
               total_debit::text AS total_debit, total_credit::text AS total_credit,
               revenue_total::text AS revenue_total, net_income::text AS net_income,
               closing_cash::text AS closing_cash, by_line_json, archive_checksum, reason,
               archived_by, archived_at::text AS archived_at, restored_by,
               restored_at::text AS restored_at, restore_reason`,
    [
      archiveId,
      params.companyId,
      params.fiscalYear,
      entryCount,
      rowCount,
      serialize(totalDebitDec, 6),
      serialize(totalCreditDec, 6),
      serialize(revenueDec, 6),
      serialize(netIncomeDec, 6),
      serialize(closingCashDec, 6),
      JSON.stringify(byLine),
      archiveChecksum,
      trimmedReason,
      params.actorId,
      params.occurredAt,
      auditEntry.id,
    ],
  );

  const archive = mapArchiveRow(insertedRes.rows[0]!, scale);
  const overview = await getArchivingOverview(tx, params.companyId);
  return { archive, overview };
}

export async function restoreFiscalYear(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly fiscalYear: number;
    readonly reason: string;
    readonly occurredAt: string;
  },
): Promise<ArchivingMutationResponse> {
  const role = await requireMemberRole(tx, params.companyId, params.actorId);
  if (role !== 'owner') {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: 'Only a workspace owner can restore a fiscal year from cold archive.',
    });
  }
  const trimmedReason = params.reason.trim();
  if (trimmedReason.length < 3) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Restore reason must be at least 3 characters.',
      details: { issues: ['reason: minimum 3 characters'] },
    });
  }

  const scale = await loadCompanyCurrencyScale(tx, params.companyId);
  const existingRes = await tx.query<ArchiveDbRow>(
    `SELECT id, company_id, fiscal_year, status, storage_tier, entry_count, row_count,
            total_debit::text AS total_debit, total_credit::text AS total_credit,
            revenue_total::text AS revenue_total, net_income::text AS net_income,
            closing_cash::text AS closing_cash, by_line_json, archive_checksum, reason,
            archived_by, archived_at::text AS archived_at, restored_by,
            restored_at::text AS restored_at, restore_reason
       FROM fiscal_year_archive
      WHERE company_id = $1 AND fiscal_year = $2 AND status = 'archived'
      LIMIT 1`,
    [params.companyId, params.fiscalYear],
  );
  const existing = existingRes.rows[0];
  if (existing === undefined) {
    throw new AppError('NOT_FOUND', {
      userMessage: `Fiscal year FY${String(params.fiscalYear)} has no active cold archive to restore.`,
    });
  }

  const auditEntry = await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'archiving.fiscal_year_restored',
    targetTable: 'fiscal_year_archive',
    targetId: existing.id,
    oldPayload: {
      fiscalYear: params.fiscalYear,
      status: 'archived',
      storageTier: 'cold_archive',
      archiveChecksum: existing.archive_checksum,
    },
    newPayload: {
      fiscalYear: params.fiscalYear,
      status: 'restored',
      storageTier: 'warm_restored',
      restoreReason: trimmedReason,
    },
    occurredAt: params.occurredAt,
  });
  if (auditEntry.id === undefined) {
    throw new AppError('INTERNAL_ERROR', { userMessage: 'Audit entry ID was not returned.' });
  }

  const updatedRes = await tx.query<ArchiveDbRow>(
    `UPDATE fiscal_year_archive
        SET status = 'restored',
            storage_tier = 'warm_restored',
            restored_by = $3,
            restored_at = $4::timestamptz,
            restore_reason = $5,
            restore_audit_entry_id = $6
      WHERE company_id = $1 AND id = $2
      RETURNING id, company_id, fiscal_year, status, storage_tier, entry_count, row_count,
                total_debit::text AS total_debit, total_credit::text AS total_credit,
                revenue_total::text AS revenue_total, net_income::text AS net_income,
                closing_cash::text AS closing_cash, by_line_json, archive_checksum, reason,
                archived_by, archived_at::text AS archived_at, restored_by,
                restored_at::text AS restored_at, restore_reason`,
    [params.companyId, existing.id, params.actorId, params.occurredAt, trimmedReason, auditEntry.id],
  );

  const archive = mapArchiveRow(updatedRes.rows[0]!, scale);
  const overview = await getArchivingOverview(tx, params.companyId);
  return { archive, overview };
}
