import { sha256Hex } from '../../../core/audit/sha256.js';
import { add, money, round, scaleForCurrency, serialize, STORAGE_SCALE } from '../../../core/money/index.js';
import { canActorCreateTask } from '../../../core/workflow/index.js';
import { AppError } from '../../../shared/errors.js';
import type {
  SpreadsheetCellRow,
  SpreadsheetPeriodLockStatus,
  SpreadsheetPullResponse,
  SpreadsheetPushRequest,
  SpreadsheetPushResponse,
  SpreadsheetSource,
  SpreadsheetUpdatedCell,
} from '../../../shared/spreadsheets.js';
import type { MembershipRole } from '../../../shared/workflow.js';
import { appendAuditLog } from '../../audit/index.js';
import type { SqlExecutor } from '../migrate.js';

interface CompanyRow extends Record<string, unknown> {
  base_currency: string;
}

interface RoleRow extends Record<string, unknown> {
  role: MembershipRole;
}

interface ScenarioVersionRow extends Record<string, unknown> {
  scenario_id: string;
  scenario_name: string;
  scenario_kind: 'actual' | 'budget' | 'forecast';
  scenario_status: 'draft' | 'approved' | 'locked';
  plan_version_id: string;
  version_no: number;
  locked_at: Date | string | null;
}

interface AccountRow extends Record<string, unknown> {
  id: string;
  code: string;
  name: string;
  statement_line_key: string;
}

interface PeriodRow extends Record<string, unknown> {
  id: string;
  fiscal_year: number;
  code: string;
  period_no: number;
  lock_status: SpreadsheetPeriodLockStatus;
}

interface PlanLineRow extends Record<string, unknown> {
  account_id: string;
  period_id: string;
  entity_id: string;
  department_id: string | null;
  amount: string | number;
}

interface ExistingJobRow extends Record<string, unknown> {
  payload: unknown;
  result_ref: unknown;
}

function toIsoNullable(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function canonicalCellKey(accountCode: string, periodCode: string): string {
  return `${accountCode}::${periodCode}`;
}

async function readCompanyCurrency(db: SqlExecutor, companyId: string): Promise<{ currency: string; scale: 0 | 2 | 3 }> {
  const res = await db.query<CompanyRow>(
    `SELECT base_currency FROM company WHERE id = $1`,
    [companyId],
  );
  const currency = res.rows[0]?.base_currency;
  if (currency === undefined) {
    throw new AppError('NOT_FOUND', { userMessage: 'The company workspace no longer exists.' });
  }
  return { currency, scale: scaleForCurrency(currency) };
}

async function resolveFiscalYear(db: SqlExecutor, companyId: string, requestedYear: number | null): Promise<number> {
  if (requestedYear !== null) {
    const checkRes = await db.query<{ fiscal_year: number }>(
      `SELECT fiscal_year FROM fiscal_period WHERE company_id = $1 AND fiscal_year = $2 LIMIT 1`,
      [companyId, requestedYear],
    );
    if (checkRes.rows.length === 0) {
      throw new AppError('PERIOD_NOT_FOUND', {
        userMessage: `No fiscal periods exist for year ${String(requestedYear)}.`,
        details: { fiscalYear: requestedYear },
      });
    }
    return requestedYear;
  }

  const defaultRes = await db.query<{ fiscal_year: number }>(
    `SELECT fiscal_year FROM fiscal_period WHERE company_id = $1 ORDER BY fiscal_year DESC LIMIT 1`,
    [companyId],
  );
  const year = defaultRes.rows[0]?.fiscal_year;
  if (year === undefined) {
    throw new AppError('PERIOD_NOT_FOUND', { userMessage: 'No fiscal periods exist for this company.' });
  }
  return year;
}

export async function pullSpreadsheetRange(
  db: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly source: SpreadsheetSource;
    readonly fiscalYear: number | null;
    readonly scenarioName: string | null;
  },
): Promise<SpreadsheetPullResponse> {
  const { currency, scale } = await readCompanyCurrency(db, params.companyId);
  const fiscalYear = await resolveFiscalYear(db, params.companyId, params.fiscalYear);

  const scenariosRes = await db.query<{ name: string }>(
    `SELECT name FROM scenario WHERE company_id = $1 ORDER BY created_at ASC, name ASC`,
    [params.companyId],
  );
  const availableScenarios = scenariosRes.rows.map((r) => r.name);

  const periodsRes = await db.query<PeriodRow>(
    `SELECT id, fiscal_year, code, period_no, lock_status
       FROM fiscal_period
      WHERE company_id = $1
        AND fiscal_year = $2
        AND is_adjustment = false
      ORDER BY period_no ASC`,
    [params.companyId, fiscalYear],
  );
  const periods = periodsRes.rows.map((p) => p.code);

  if (availableScenarios.length === 0) {
    return {
      companyId: params.companyId,
      source: params.source,
      fiscalYear,
      baseCurrency: currency,
      currencyScale: scale,
      scenarioId: null,
      scenarioName: null,
      scenarioKind: null,
      scenarioStatus: null,
      planVersionId: null,
      versionNo: null,
      lockedAt: null,
      isEditable: false,
      availableScenarios: [],
      periods,
      cells: [],
    };
  }

  const targetScenarioName = params.scenarioName ?? availableScenarios[0]!;
  const svRes = await db.query<ScenarioVersionRow>(
    `SELECT s.id AS scenario_id,
            s.name AS scenario_name,
            s.kind AS scenario_kind,
            s.status AS scenario_status,
            pv.id AS plan_version_id,
            pv.version_no,
            pv.locked_at
       FROM scenario s
       JOIN plan_version pv
         ON pv.company_id = s.company_id
        AND pv.scenario_id = s.id
        AND pv.is_current = true
      WHERE s.company_id = $1 AND s.name = $2
      LIMIT 1`,
    [params.companyId, targetScenarioName],
  );
  const sv = svRes.rows[0];
  if (sv === undefined) {
    throw new AppError('NOT_FOUND', {
      userMessage: `Planning scenario "${targetScenarioName}" was not found for this company.`,
      details: { scenarioName: targetScenarioName },
    });
  }

  const accountsRes = await db.query<AccountRow>(
    `SELECT id, code, name, statement_line_key
       FROM account
      WHERE company_id = $1 AND active = true AND is_postable = true
      ORDER BY code ASC`,
    [params.companyId],
  );

  const linesRes = await db.query<PlanLineRow>(
    `SELECT pl.account_id, pl.period_id, pl.entity_id, pl.department_id, pl.amount
       FROM plan_line pl
       JOIN fiscal_period fp ON fp.company_id = pl.company_id AND fp.id = pl.period_id
      WHERE pl.company_id = $1
        AND pl.version_id = $2
        AND fp.fiscal_year = $3
        AND fp.is_adjustment = false`,
    [params.companyId, sv.plan_version_id, fiscalYear],
  );

  const cellTotals = new Map<string, ReturnType<typeof money>>();
  for (const row of linesRes.rows) {
    const key = `${row.account_id}::${row.period_id}`;
    const prev = cellTotals.get(key);
    const val = money(String(row.amount));
    cellTotals.set(key, prev === undefined ? val : add(prev, val));
  }

  const lockedAt = toIsoNullable(sv.locked_at);
  const versionEditable = lockedAt === null && sv.scenario_status !== 'locked';

  const cells: SpreadsheetCellRow[] = [];
  for (const account of accountsRes.rows) {
    for (const period of periodsRes.rows) {
      const val = cellTotals.get(`${account.id}::${period.id}`);
      const readOnly = !versionEditable || period.lock_status === 'hard_closed';
      cells.push({
        canonicalKey: canonicalCellKey(account.code, period.code),
        accountCode: account.code,
        accountName: account.name,
        statementLineKey: account.statement_line_key,
        periodCode: period.code,
        periodLockStatus: period.lock_status,
        amount: val === undefined ? null : serialize(val, scale),
        readOnly,
      });
    }
  }

  return {
    companyId: params.companyId,
    source: params.source,
    fiscalYear,
    baseCurrency: currency,
    currencyScale: scale,
    scenarioId: sv.scenario_id,
    scenarioName: sv.scenario_name,
    scenarioKind: sv.scenario_kind,
    scenarioStatus: sv.scenario_status,
    planVersionId: sv.plan_version_id,
    versionNo: sv.version_no,
    lockedAt,
    isEditable: versionEditable,
    availableScenarios,
    periods,
    cells,
  };
}

export async function pushSpreadsheetEdits(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly source: SpreadsheetSource;
    readonly idempotencyKey: string;
    readonly request: SpreadsheetPushRequest;
    readonly occurredAt: string;
  },
): Promise<SpreadsheetPushResponse> {
  const { currency, scale } = await readCompanyCurrency(tx, params.companyId);

  const roleRes = await tx.query<RoleRow>(
    `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2 LIMIT 1`,
    [params.companyId, params.actorId],
  );
  const role = roleRes.rows[0]?.role;
  if (role === undefined || !canActorCreateTask(role)) {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: 'Only workspace owners or editors can push spreadsheet edits.',
    });
  }

  const trimmedKey = params.idempotencyKey.trim();
  if (trimmedKey.length === 0) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'An Idempotency-Key header is required for spreadsheet pushes.',
      details: { issues: ['Idempotency-Key: required'] },
    });
  }

  const namespacedJobKey = `spreadsheet:${params.source}:${trimmedKey}`;
  const requestHash = sha256Hex(
    JSON.stringify({
      source: params.source,
      fiscalYear: params.request.fiscalYear,
      scenarioName: params.request.scenarioName,
      expectedVersion: params.request.expectedVersion,
      edits: params.request.edits,
    }),
  );

  // CC2: Replay protection backed by durable `job` table unique key `(company_id, kind, idempotency_key)`
  const existingJobRes = await tx.query<ExistingJobRow>(
    `SELECT payload, result_ref
       FROM job
      WHERE company_id = $1
        AND kind = 'sync.run'
        AND idempotency_key = $2
      LIMIT 1`,
    [params.companyId, namespacedJobKey],
  );
  const existingJob = existingJobRes.rows[0];
  if (existingJob !== undefined) {
    const existingHash =
      typeof existingJob.payload === 'object' &&
      existingJob.payload !== null &&
      'requestHash' in existingJob.payload
        ? String((existingJob.payload as { requestHash?: unknown }).requestHash ?? '')
        : '';
    if (existingHash !== requestHash) {
      throw new AppError('VALIDATION_FAILED', {
        userMessage: 'Idempotency-Key was already used with a different spreadsheet edit payload.',
        details: { issues: [`IDEMPOTENCY_KEY_CONFLICT:${trimmedKey}`] },
      });
    }
    if (existingJob.result_ref !== null && existingJob.result_ref !== undefined) {
      return existingJob.result_ref as SpreadsheetPushResponse;
    }
  }

  // Load current scenario + active plan_version
  const svRes = await tx.query<ScenarioVersionRow>(
    `SELECT s.id AS scenario_id,
            s.name AS scenario_name,
            s.kind AS scenario_kind,
            s.status AS scenario_status,
            pv.id AS plan_version_id,
            pv.version_no,
            pv.locked_at
       FROM scenario s
       JOIN plan_version pv
         ON pv.company_id = s.company_id
        AND pv.scenario_id = s.id
        AND pv.is_current = true
      WHERE s.company_id = $1 AND s.name = $2
      LIMIT 1
      FOR UPDATE OF s`,
    [params.companyId, params.request.scenarioName],
  );
  const sv = svRes.rows[0];
  if (sv === undefined) {
    throw new AppError('NOT_FOUND', {
      userMessage: `Planning scenario "${params.request.scenarioName}" was not found.`,
      details: { scenarioName: params.request.scenarioName },
    });
  }

  if (sv.locked_at !== null || sv.scenario_status === 'locked') {
    throw new AppError('MODEL_VERSION_LOCKED', {
      userMessage: `Scenario "${sv.scenario_name}" v${String(sv.version_no)} is locked and cannot accept spreadsheet writes.`,
      details: {
        scenarioName: sv.scenario_name,
        currentVersion: sv.version_no,
        expectedVersion: params.request.expectedVersion,
        planVersionId: sv.plan_version_id,
      },
    });
  }

  if (params.request.expectedVersion !== sv.version_no) {
    throw new AppError('MODEL_VERSION_LOCKED', {
      userMessage: `Stale version ${String(params.request.expectedVersion)}: server is now on version ${String(sv.version_no)}. Pull latest before pushing.`,
      details: {
        scenarioName: sv.scenario_name,
        expectedVersion: params.request.expectedVersion,
        currentVersion: sv.version_no,
        planVersionId: sv.plan_version_id,
      },
    });
  }

  // Load chart & fiscal year periods for strict validation & period-lock checks
  const accountsRes = await tx.query<AccountRow>(
    `SELECT id, code, name, statement_line_key
       FROM account
      WHERE company_id = $1 AND active = true AND is_postable = true`,
    [params.companyId],
  );
  const accountByCode = new Map<string, AccountRow>();
  for (const a of accountsRes.rows) {
    accountByCode.set(a.code, a);
  }

  const periodsRes = await tx.query<PeriodRow>(
    `SELECT id, fiscal_year, code, period_no, lock_status
       FROM fiscal_period
      WHERE company_id = $1
        AND fiscal_year = $2
        AND is_adjustment = false`,
    [params.companyId, params.request.fiscalYear],
  );
  const periodByCode = new Map<string, PeriodRow>();
  for (const p of periodsRes.rows) {
    periodByCode.set(p.code, p);
  }

  const refIssues: string[] = [];
  const dedupedEdits = new Map<string, { account: AccountRow; period: PeriodRow; amountStr: string; storageStr: string }>();

  for (const edit of params.request.edits) {
    const cleanAcc = edit.accountCode.trim();
    const cleanPeriod = edit.periodCode.trim();
    const acc = accountByCode.get(cleanAcc);
    if (acc === undefined) {
      refIssues.push(`UNKNOWN_OR_NON_POSTABLE_ACCOUNT:${cleanAcc}`);
      continue;
    }
    const per = periodByCode.get(cleanPeriod);
    if (per === undefined) {
      refIssues.push(`UNKNOWN_PERIOD:${cleanPeriod} (FY ${String(params.request.fiscalYear)})`);
      continue;
    }
    if (per.lock_status === 'hard_closed') {
      throw new AppError('PERIOD_LOCKED', {
        userMessage: `Period ${per.code} is hard-closed and blocks spreadsheet edits.`,
        details: { periodCode: per.code, accountCode: acc.code },
      });
    }

    const parsed = money(edit.amount);
    const rounded = round(parsed, scale, 'HALF_UP');
    if (!rounded.eq(parsed)) {
      refIssues.push(
        `EXCESS_DECIMALS:${cleanAcc}::${cleanPeriod} exceeds ${currency} scale ${String(scale)}`,
      );
      continue;
    }

    const key = `${acc.id}::${per.id}`;
    dedupedEdits.set(key, {
      account: acc,
      period: per,
      amountStr: serialize(parsed, scale),
      storageStr: serialize(parsed, STORAGE_SCALE),
    });
  }

  if (refIssues.length > 0) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Spreadsheet push contains invalid account codes, period codes, or decimal scales; nothing was written.',
      details: { issues: refIssues },
    });
  }

  const entityRes = await tx.query<{ id: string }>(
    `SELECT id FROM entity WHERE company_id = $1 ORDER BY code ASC LIMIT 1`,
    [params.companyId],
  );
  const defaultEntityId = entityRes.rows[0]?.id;
  if (defaultEntityId === undefined) {
    throw new AppError('VALIDATION_FAILED', { userMessage: 'Company has no active entity configured.' });
  }

  // Snapshot existing version lines cleanly
  const oldLinesRes = await tx.query<PlanLineRow>(
    `SELECT account_id, period_id, entity_id, department_id, amount
       FROM plan_line
      WHERE company_id = $1 AND version_id = $2`,
    [params.companyId, sv.plan_version_id],
  );

  const prevTotals = new Map<string, ReturnType<typeof money>>();
  for (const row of oldLinesRes.rows) {
    const key = `${row.account_id}::${row.period_id}`;
    const prev = prevTotals.get(key);
    const val = money(String(row.amount));
    prevTotals.set(key, prev === undefined ? val : add(prev, val));
  }

  // Bump immutable plan_version atomically (sv.version_no -> nextVersionNo)
  const maxVerRes = await tx.query<{ max_ver: number | null }>(
    `SELECT MAX(version_no) AS max_ver
       FROM plan_version
      WHERE company_id = $1 AND scenario_id = $2`,
    [params.companyId, sv.scenario_id],
  );
  const nextVersionNo = Number(maxVerRes.rows[0]?.max_ver ?? sv.version_no) + 1;
  const nextLabel = `${sv.scenario_name} v${String(nextVersionNo)}`;

  await tx.query(
    `UPDATE plan_version
        SET is_current = false
      WHERE company_id = $1 AND scenario_id = $2 AND is_current = true`,
    [params.companyId, sv.scenario_id],
  );

  const newVerRes = await tx.query<{ id: string }>(
    `INSERT INTO plan_version (company_id, scenario_id, version_no, label, is_current, created_at)
     VALUES ($1, $2, $3, $4, true, $5::timestamptz)
     RETURNING id`,
    [params.companyId, sv.scenario_id, nextVersionNo, nextLabel, params.occurredAt],
  );
  const newVersionId = newVerRes.rows[0]!.id;

  // Carry over untouched lines from prior version verbatim
  for (const row of oldLinesRes.rows) {
    const cellKey = `${row.account_id}::${row.period_id}`;
    if (dedupedEdits.has(cellKey)) continue;
    await tx.query(
      `INSERT INTO plan_line
         (company_id, scenario_id, version_id, account_id, period_id, entity_id, department_id, amount)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        params.companyId,
        sv.scenario_id,
        newVersionId,
        row.account_id,
        row.period_id,
        row.entity_id,
        row.department_id,
        serialize(money(String(row.amount)), STORAGE_SCALE),
      ],
    );
  }

  // Write updated cells
  const updatedCells: SpreadsheetUpdatedCell[] = [];
  for (const [cellKey, edit] of dedupedEdits.entries()) {
    await tx.query(
      `INSERT INTO plan_line
         (company_id, scenario_id, version_id, account_id, period_id, entity_id, department_id, amount)
       VALUES ($1, $2, $3, $4, $5, $6, NULL, $7)`,
      [
        params.companyId,
        sv.scenario_id,
        newVersionId,
        edit.account.id,
        edit.period.id,
        defaultEntityId,
        edit.storageStr,
      ],
    );
    const prevDec = prevTotals.get(cellKey);
    updatedCells.push({
      canonicalKey: canonicalCellKey(edit.account.code, edit.period.code),
      accountCode: edit.account.code,
      periodCode: edit.period.code,
      previousAmount: prevDec === undefined ? null : serialize(prevDec, scale),
      newAmount: edit.amountStr,
    });
  }

  const auditAction =
    params.source === 'excel' ? 'spreadsheets.excel_push' : 'spreadsheets.sheets_push';

  const auditEntry = await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: auditAction,
    targetTable: 'plan_version',
    targetId: newVersionId,
    oldPayload: {
      planVersionId: sv.plan_version_id,
      versionNo: sv.version_no,
      updatedCells: updatedCells.map((c) => ({
        canonicalKey: c.canonicalKey,
        previousAmount: c.previousAmount,
      })),
    },
    newPayload: {
      source: params.source,
      scenarioId: sv.scenario_id,
      scenarioName: sv.scenario_name,
      planVersionId: newVersionId,
      versionNo: nextVersionNo,
      idempotencyKey: trimmedKey,
      updatedCells: updatedCells.map((c) => ({
        canonicalKey: c.canonicalKey,
        newAmount: c.newAmount,
      })),
    },
    occurredAt: params.occurredAt,
  });

  if (auditEntry.id === undefined) {
    throw new AppError('INTERNAL_ERROR', { userMessage: 'Audit entry identifier missing after insert.' });
  }

  const responsePayload: SpreadsheetPushResponse = {
    companyId: params.companyId,
    source: params.source,
    fiscalYear: params.request.fiscalYear,
    scenarioId: sv.scenario_id,
    scenarioName: sv.scenario_name,
    previousVersionNo: sv.version_no,
    planVersionId: newVersionId,
    versionNo: nextVersionNo,
    appliedCount: updatedCells.length,
    updatedCells,
    auditEntryId: auditEntry.id,
    idempotencyKey: trimmedKey,
  };

  await tx.query(
    `INSERT INTO job (
       company_id, kind, idempotency_key, status, attempts, payload, result_ref, created_by, completed_at
     )
     VALUES ($1, 'sync.run', $2, 'completed', 1, $3::jsonb, $4::jsonb, $5, $6::timestamptz)`,
    [
      params.companyId,
      namespacedJobKey,
      JSON.stringify({ requestHash, source: params.source, versionNo: nextVersionNo }),
      JSON.stringify(responsePayload),
      params.actorId,
      params.occurredAt,
    ],
  );

  return responsePayload;
}
