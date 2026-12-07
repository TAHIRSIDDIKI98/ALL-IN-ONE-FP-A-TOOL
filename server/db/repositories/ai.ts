/**
 * OneFP&A AI Intelligence & Commentary Repository (`/server/db/repositories/ai.ts`)
 * MASTER_PROMPT §10.3, SPEC.md §7.3 WI-0048B, §7.4 R2, DEC-026.
 */

import { AppError } from '../../../shared/errors.js';
import type { FinancialStatements } from '../../../shared/reports.js';
import type { NarrativeStatus } from '../../../shared/ai.js';
import { canTransitionNarrativeStatus, type EngineFact } from '../../../core/ai/index.js';
import { STATEMENT_LINE_MAP } from '../../../core/statements/index.js';
import { appendAuditLog } from '../../audit/index.js';
import type { SqlExecutor } from '../migrate.js';

export interface AiPolicyConfigRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  ai_enabled: boolean;
  consent_notice_version: string;
  consent_recorded_at: string | Date | null;
  consent_recorded_by: string | null;
  max_requests_per_hour: number;
  updated_at: string | Date;
}

export interface NarrativeCommentaryRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  period_id: string;
  statement_line_key: string;
  version_no: number;
  status: NarrativeStatus;
  provenance: 'ai_draft' | 'deterministic_fallback' | 'human_edited';
  disclosure: string;
  sentences_json: unknown;
  citation_coverage_pct: string;
  created_by: string | null;
  approved_by: string | null;
  approved_at: string | Date | null;
  created_at: string | Date;
}

export interface AiEgressAuditRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  actor_id: string | null;
  feature: string;
  endpoint: string;
  model_used: string;
  mode: string;
  prompt_bytes: number;
  redaction_count: number;
  fallback_reason: string | null;
  prompt_hash: string;
  created_at: string | Date;
}

const SUMMARY_METRIC_ALIASES: Readonly<
  Record<string, { readonly label: string; readonly read: (s: FinancialStatements) => string }>
> = {
  revenue: { label: 'Revenue', read: (s) => s.pnl.revenue },
  'pnl.revenue': { label: 'Revenue', read: (s) => s.pnl.revenue },
  'pl.revenue': { label: 'Revenue', read: (s) => s.pnl.revenue },
  cogs: { label: 'Cost of Goods Sold', read: (s) => s.pnl.cogs },
  'pnl.cogs': { label: 'Cost of Goods Sold', read: (s) => s.pnl.cogs },
  'pl.cogs': { label: 'Cost of Goods Sold', read: (s) => s.pnl.cogs },
  grossProfit: { label: 'Gross Profit', read: (s) => s.pnl.grossProfit },
  gross_profit: { label: 'Gross Profit', read: (s) => s.pnl.grossProfit },
  'pnl.grossProfit': { label: 'Gross Profit', read: (s) => s.pnl.grossProfit },
  'pl.gross_profit': { label: 'Gross Profit', read: (s) => s.pnl.grossProfit },
  opex: { label: 'Operating Expenses', read: (s) => s.pnl.opex },
  'pnl.opex': { label: 'Operating Expenses', read: (s) => s.pnl.opex },
  'pl.opex': { label: 'Operating Expenses', read: (s) => s.pnl.opex },
  ebitda: { label: 'EBITDA', read: (s) => s.pnl.ebitda },
  'pnl.ebitda': { label: 'EBITDA', read: (s) => s.pnl.ebitda },
  'pl.ebitda': { label: 'EBITDA', read: (s) => s.pnl.ebitda },
  depreciation: { label: 'Depreciation & Amortization', read: (s) => s.pnl.depreciation },
  'pnl.depreciation': { label: 'Depreciation & Amortization', read: (s) => s.pnl.depreciation },
  ebit: { label: 'EBIT', read: (s) => s.pnl.ebit },
  'pnl.ebit': { label: 'EBIT', read: (s) => s.pnl.ebit },
  nonOperatingNet: { label: 'Non-Operating Net', read: (s) => s.pnl.nonOperatingNet },
  'pnl.nonOperatingNet': { label: 'Non-Operating Net', read: (s) => s.pnl.nonOperatingNet },
  ebt: { label: 'Pre-Tax Income', read: (s) => s.pnl.ebt },
  'pnl.ebt': { label: 'Pre-Tax Income', read: (s) => s.pnl.ebt },
  tax: { label: 'Income Tax', read: (s) => s.pnl.tax },
  'pnl.tax': { label: 'Income Tax', read: (s) => s.pnl.tax },
  netIncome: { label: 'Net Income', read: (s) => s.pnl.netIncome },
  net_income: { label: 'Net Income', read: (s) => s.pnl.netIncome },
  'pnl.netIncome': { label: 'Net Income', read: (s) => s.pnl.netIncome },
  'pl.net_income': { label: 'Net Income', read: (s) => s.pnl.netIncome },
  totalAssets: { label: 'Total Assets', read: (s) => s.balanceSheet.totalAssets },
  'bs.totalAssets': { label: 'Total Assets', read: (s) => s.balanceSheet.totalAssets },
  totalLiabilities: { label: 'Total Liabilities', read: (s) => s.balanceSheet.totalLiabilities },
  'bs.totalLiabilities': { label: 'Total Liabilities', read: (s) => s.balanceSheet.totalLiabilities },
  totalEquity: { label: 'Total Equity', read: (s) => s.balanceSheet.totalEquity },
  'bs.totalEquity': { label: 'Total Equity', read: (s) => s.balanceSheet.totalEquity },
  cashBalance: { label: 'Cash Balance', read: (s) => s.balanceSheet.cashBalance },
  'bs.cashBalance': { label: 'Cash Balance', read: (s) => s.balanceSheet.cashBalance },
  'bs.cash': { label: 'Cash Balance', read: (s) => s.balanceSheet.cashBalance },
  operatingCashFlow: { label: 'Operating Cash Flow', read: (s) => s.cashFlow.operatingCashFlow },
  'cf.operatingCashFlow': { label: 'Operating Cash Flow', read: (s) => s.cashFlow.operatingCashFlow },
  investingCashFlow: { label: 'Investing Cash Flow', read: (s) => s.cashFlow.investingCashFlow },
  'cf.investingCashFlow': { label: 'Investing Cash Flow', read: (s) => s.cashFlow.investingCashFlow },
  freeCashFlow: { label: 'Free Cash Flow', read: (s) => s.cashFlow.freeCashFlow },
  'cf.freeCashFlow': { label: 'Free Cash Flow', read: (s) => s.cashFlow.freeCashFlow },
  financingCashFlow: { label: 'Financing Cash Flow', read: (s) => s.cashFlow.financingCashFlow },
  'cf.financingCashFlow': { label: 'Financing Cash Flow', read: (s) => s.cashFlow.financingCashFlow },
  beginningCash: { label: 'Beginning Cash', read: (s) => s.cashFlow.beginningCash },
  'cf.beginningCash': { label: 'Beginning Cash', read: (s) => s.cashFlow.beginningCash },
  endingCash: { label: 'Ending Cash', read: (s) => s.cashFlow.endingCash },
  'cf.endingCash': { label: 'Ending Cash', read: (s) => s.cashFlow.endingCash },
};

/**
 * Resolves a canonical statement line key or top-level summary key from `FinancialStatements`,
 * reading `statements.pnl.byKey` / `statements.balanceSheet.byKey` first (FD-002).
 */
export function resolveStatementFact(
  statements: FinancialStatements,
  statementLineKey: string,
  periodCode: string,
  basis: string,
): EngineFact {
  const catalogSpec = STATEMENT_LINE_MAP.get(statementLineKey);
  const pnlByKeyVal = statements.pnl.byKey[statementLineKey];
  const bsByKeyVal = statements.balanceSheet.byKey[statementLineKey];
  const alias = SUMMARY_METRIC_ALIASES[statementLineKey];

  let value: string | undefined = pnlByKeyVal ?? bsByKeyVal;
  let label = catalogSpec?.label ?? statementLineKey;

  if (value === undefined && alias) {
    value = alias.read(statements);
    label = catalogSpec?.label ?? alias.label;
  }

  return {
    citationKey: `statement:${statementLineKey}:${periodCode}`,
    statementLineKey,
    periodCode,
    label,
    value: value ?? '0.00',
    basis,
  };
}

/**
 * Populates canonical + nested statement values for guarded formula evaluation (`FD-002`).
 */
export function buildAllStatementFormulaFacts(
  statements: FinancialStatements,
  periodCode: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [aliasKey, spec] of Object.entries(SUMMARY_METRIC_ALIASES)) {
    const val = spec.read(statements);
    out[aliasKey] = val;
    out[`statement:${aliasKey}`] = val;
    out[`statement:${aliasKey}:${periodCode}`] = val;
  }
  for (const [k, v] of Object.entries(statements.pnl.byKey)) {
    out[k] = v;
    out[`statement:${k}`] = v;
    out[`statement:${k}:${periodCode}`] = v;
  }
  for (const [k, v] of Object.entries(statements.balanceSheet.byKey)) {
    out[k] = v;
    out[`statement:${k}`] = v;
    out[`statement:${k}:${periodCode}`] = v;
  }
  return out;
}

/**
 * Queries real hourly egress count from `ai_egress_audit` for per-tenant rate limiting (`FD-001`, `AI8`, `SEC6`).
 */
export async function countAiEgressLastHour(
  db: SqlExecutor,
  companyId: string,
  nowUtc: string = new Date().toISOString(),
): Promise<number> {
  const res = await db.query<{ cnt: string | number }>(
    `SELECT COUNT(*)::int AS cnt
     FROM ai_egress_audit
     WHERE company_id = $1
       AND created_at >= ($2::timestamptz - interval '1 hour')`,
    [companyId, nowUtc],
  );
  return parseInt(String(res.rows[0]?.cnt ?? '0'), 10);
}

export async function getAiPolicyConfig(db: SqlExecutor, companyId: string): Promise<AiPolicyConfigRow> {
  const res = await db.query<AiPolicyConfigRow>(
    `SELECT * FROM ai_policy_config WHERE company_id = $1`,
    [companyId],
  );
  if (res.rows.length === 0) {
    await db.query(
      `INSERT INTO ai_policy_config (company_id, ai_enabled, max_requests_per_hour)
       VALUES ($1, false, 60)
       ON CONFLICT (company_id) DO NOTHING`,
      [companyId],
    );
    const retry = await db.query<AiPolicyConfigRow>(
      `SELECT * FROM ai_policy_config WHERE company_id = $1`,
      [companyId],
    );
    return retry.rows[0]!;
  }
  return res.rows[0]!;
}

export async function updateAiPolicyConfig(
  db: SqlExecutor,
  companyId: string,
  actorId: string,
  aiEnabled: boolean,
): Promise<AiPolicyConfigRow> {
  const current = await getAiPolicyConfig(db, companyId);
  const res = await db.query<AiPolicyConfigRow>(
    `UPDATE ai_policy_config
     SET ai_enabled = $2,
         consent_recorded_at = CASE WHEN $2 = true AND ai_enabled = false THEN now() ELSE consent_recorded_at END,
         consent_recorded_by = CASE WHEN $2 = true AND ai_enabled = false THEN $3 ELSE consent_recorded_by END,
         updated_at = now()
     WHERE company_id = $1
     RETURNING *`,
    [companyId, aiEnabled, actorId],
  );

  await appendAuditLog(db, {
    companyId,
    actorId,
    action: 'ai.policy.update',
    targetTable: 'ai_policy_config',
    targetId: companyId,
    oldPayload: { aiEnabled: current.ai_enabled },
    newPayload: { aiEnabled },
    occurredAt: new Date().toISOString(),
  });

  return res.rows[0]!;
}

export async function logAiEgressAudit(
  db: SqlExecutor,
  companyId: string,
  actorId: string | null,
  params: {
    feature: string;
    endpoint: string;
    modelUsed: string;
    mode: 'llm' | 'deterministic_fallback';
    promptBytes: number;
    redactionCount: number;
    fallbackReason?: string;
    promptHash: string;
  },
): Promise<AiEgressAuditRow> {
  const res = await db.query<AiEgressAuditRow>(
    `INSERT INTO ai_egress_audit (
       company_id, actor_id, feature, endpoint, model_used, mode,
       prompt_bytes, redaction_count, fallback_reason, prompt_hash
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING *`,
    [
      companyId,
      actorId,
      params.feature,
      params.endpoint,
      params.modelUsed,
      params.mode,
      params.promptBytes,
      params.redactionCount,
      params.fallbackReason || null,
      params.promptHash,
    ],
  );
  return res.rows[0]!;
}

export interface ReserveAiEgressSlotResult {
  readonly reserved: boolean;
  readonly policy: AiPolicyConfigRow;
  readonly currentRequestCount: number;
  readonly auditRow: AiEgressAuditRow;
}

/**
 * Atomically checks and reserves an AI egress quota slot BEFORE any outbound LLM call (`NEON-025`).
 * Acquires a company-scoped transaction advisory lock, locks `ai_policy_config`, counts hourly
 * egress rows, and inserts an immutable audit reservation row (or a `RATE_LIMITED` row) in one TX.
 */
export async function reserveAiEgressSlot(
  tx: SqlExecutor,
  companyId: string,
  actorId: string | null,
  params: {
    feature: 'variance_commentary' | 'nlq_query' | 'formula_builder';
    endpoint: string;
    modelUsed: string;
    plannedMode: 'llm' | 'deterministic_fallback';
    promptBytes: number;
    redactionCount: number;
    promptHash: string;
    fallbackReason?: string;
    nowUtc?: string;
  },
): Promise<ReserveAiEgressSlotResult> {
  try {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`ai_quota:${companyId}`]);
  } catch (err) {
    const code = err instanceof Error && 'code' in err ? String((err as { code?: unknown }).code) : '';
    const msg = err instanceof Error ? err.message : '';
    if (code !== '42883' && !msg.includes('pg_advisory_xact_lock')) {
      throw err;
    }
  }

  await tx.query(
    `INSERT INTO ai_policy_config (company_id, ai_enabled, max_requests_per_hour)
     VALUES ($1, false, 60)
     ON CONFLICT (company_id) DO NOTHING`,
    [companyId],
  );
  const policyRes = await tx.query<AiPolicyConfigRow>(
    `SELECT * FROM ai_policy_config WHERE company_id = $1 FOR UPDATE`,
    [companyId],
  );
  const policy = policyRes.rows[0]!;
  const nowUtc = params.nowUtc ?? new Date().toISOString();
  const currentRequestCount = await countAiEgressLastHour(tx, companyId, nowUtc);

  if (currentRequestCount >= policy.max_requests_per_hour) {
    const auditRow = await logAiEgressAudit(tx, companyId, actorId, {
      feature: params.feature,
      endpoint: params.endpoint,
      modelUsed: params.modelUsed,
      mode: 'deterministic_fallback',
      promptBytes: 0,
      redactionCount: 0,
      fallbackReason: 'RATE_LIMITED',
      promptHash: 'rate_limited',
    });
    return {
      reserved: false,
      policy,
      currentRequestCount,
      auditRow,
    };
  }

  const auditRow = await logAiEgressAudit(tx, companyId, actorId, {
    feature: params.feature,
    endpoint: params.endpoint,
    modelUsed: params.modelUsed,
    mode: params.plannedMode,
    promptBytes: params.promptBytes,
    redactionCount: params.redactionCount,
    ...(params.fallbackReason ? { fallbackReason: params.fallbackReason } : {}),
    promptHash: params.promptHash,
  });

  return {
    reserved: true,
    policy,
    currentRequestCount,
    auditRow,
  };
}

export async function createNarrativeCommentary(
  db: SqlExecutor,
  companyId: string,
  actorId: string | null,
  params: {
    periodId: string;
    statementLineKey: string;
    status: NarrativeStatus;
    provenance: 'ai_draft' | 'deterministic_fallback' | 'human_edited';
    disclosure: string;
    sentencesJson: unknown;
    citationCoveragePct: string;
  },
): Promise<NarrativeCommentaryRow> {
  const maxRes = await db.query<{ max_v: number | null }>(
    `SELECT MAX(version_no) as max_v FROM narrative_commentary
     WHERE company_id = $1 AND period_id = $2 AND statement_line_key = $3`,
    [companyId, params.periodId, params.statementLineKey],
  );
  const nextVersion = (maxRes.rows[0]?.max_v || 0) + 1;

  const res = await db.query<NarrativeCommentaryRow>(
    `INSERT INTO narrative_commentary (
       company_id, period_id, statement_line_key, version_no, status,
       provenance, disclosure, sentences_json, citation_coverage_pct, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)
     RETURNING *`,
    [
      companyId,
      params.periodId,
      params.statementLineKey,
      nextVersion,
      params.status,
      params.provenance,
      params.disclosure,
      JSON.stringify(params.sentencesJson),
      params.citationCoveragePct,
      actorId,
    ],
  );

  const inserted = res.rows[0]!;

  await appendAuditLog(db, {
    companyId,
    actorId: actorId || '00000000-0000-0000-0000-000000000000',
    action: 'ai.commentary.create',
    targetTable: 'narrative_commentary',
    targetId: inserted.id,
    oldPayload: null,
    newPayload: { versionNo: nextVersion, status: params.status },
    occurredAt: new Date().toISOString(),
  });

  return inserted;
}

export async function getNarrativeCommentaries(
  db: SqlExecutor,
  companyId: string,
  periodId: string,
  statementLineKey: string,
): Promise<readonly NarrativeCommentaryRow[]> {
  const res = await db.query<NarrativeCommentaryRow>(
    `SELECT * FROM narrative_commentary
     WHERE company_id = $1 AND period_id = $2 AND statement_line_key = $3
     ORDER BY version_no DESC`,
    [companyId, periodId, statementLineKey],
  );
  return res.rows;
}

export async function transitionNarrativeStatus(
  db: SqlExecutor,
  companyId: string,
  actorId: string,
  commentaryId: string,
  targetStatus: NarrativeStatus,
  role: 'owner' | 'editor' | 'reviewer' | 'viewer',
  editedText?: string,
): Promise<NarrativeCommentaryRow> {
  const curRes = await db.query<NarrativeCommentaryRow>(
    `SELECT * FROM narrative_commentary WHERE company_id = $1 AND id = $2`,
    [companyId, commentaryId],
  );
  if (curRes.rows.length === 0) {
    throw new AppError('NOT_FOUND', { userMessage: 'Commentary not found' });
  }
  const current = curRes.rows[0]!;

  const transitionRes = canTransitionNarrativeStatus(current.status, targetStatus, role);

  if (!transitionRes.allowed) {
    if (transitionRes.reason === 'MODEL_VERSION_LOCKED') {
      throw new AppError('MODEL_VERSION_LOCKED', {
        userMessage: 'This commentary version is locked and immutable.',
      });
    }
    if (
      transitionRes.reason === 'VIEWER_CANNOT_MUTATE' ||
      transitionRes.reason === 'EDITOR_CANNOT_APPROVE' ||
      transitionRes.reason === 'ONLY_OWNER_CAN_LOCK'
    ) {
      throw new AppError('TENANT_FORBIDDEN', {
        userMessage: `Role "${role}" cannot transition commentary from ${current.status} to ${targetStatus}.`,
      });
    }
    throw new AppError('VALIDATION_FAILED', {
      userMessage: `Cannot transition commentary status from ${current.status} to ${targetStatus} as ${role}: ${transitionRes.reason}`,
    });
  }

  // NAR1/NAR4: Human edits create a new immutable version row rather than overwriting prior drafts.
  if (targetStatus === 'human_edited') {
    const existingSentences = Array.isArray(current.sentences_json) ? current.sentences_json : [];
    let nextSentences = existingSentences;
    if (editedText !== undefined && editedText.trim().length > 0) {
      const inlineCitations = Array.from(
        new Set(
          Array.from(editedText.matchAll(/\[cite:([^\]]+)\]/g))
            .map((m) => m[1]?.trim() ?? '')
            .filter((k) => k.length > 0),
        ),
      );
      const fallbackCitations =
        existingSentences.length > 0 &&
        existingSentences[0] &&
        typeof existingSentences[0] === 'object' &&
        Array.isArray((existingSentences[0] as { citationKeys?: unknown }).citationKeys)
          ? ((existingSentences[0] as { citationKeys: unknown[] }).citationKeys.filter(
              (c): c is string => typeof c === 'string',
            ))
          : [];
      nextSentences = [
        {
          text: editedText.trim(),
          citationKeys: inlineCitations.length > 0 ? inlineCitations : fallbackCitations,
        },
      ];
    }

    const inserted = await createNarrativeCommentary(db, companyId, actorId, {
      periodId: current.period_id,
      statementLineKey: current.statement_line_key,
      status: 'human_edited',
      provenance: 'human_edited',
      disclosure: current.disclosure,
      sentencesJson: nextSentences,
      citationCoveragePct: current.citation_coverage_pct,
    });
    return inserted;
  }

  const isApprovedOrLocked = targetStatus === 'approved' || targetStatus === 'locked';

  const res = await db.query<NarrativeCommentaryRow>(
    `UPDATE narrative_commentary
     SET status = $3,
         approved_by = CASE WHEN $4 = true THEN $5 ELSE approved_by END,
         approved_at = CASE WHEN $4 = true THEN now() ELSE approved_at END
     WHERE company_id = $1 AND id = $2
     RETURNING *`,
    [companyId, commentaryId, targetStatus, isApprovedOrLocked, actorId],
  );

  const updated = res.rows[0]!;

  await appendAuditLog(db, {
    companyId,
    actorId,
    action: 'ai.commentary.transition',
    targetTable: 'narrative_commentary',
    targetId: commentaryId,
    oldPayload: { status: current.status, versionNo: current.version_no },
    newPayload: { status: targetStatus, versionNo: updated.version_no },
    occurredAt: new Date().toISOString(),
  });

  return updated;
}

export async function getApprovedCommentaries(
  db: SqlExecutor,
  companyId: string,
  periodId: string,
): Promise<readonly NarrativeCommentaryRow[]> {
  const res = await db.query<NarrativeCommentaryRow>(
    `SELECT DISTINCT ON (statement_line_key) *
     FROM narrative_commentary
     WHERE company_id = $1 AND period_id = $2 AND status IN ('approved', 'locked')
     ORDER BY statement_line_key, version_no DESC`,
    [companyId, periodId],
  );
  return res.rows;
}
