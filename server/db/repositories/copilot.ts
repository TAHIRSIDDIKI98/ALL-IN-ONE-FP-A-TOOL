import { AppError } from '../../../shared/errors.js';
import type {
  CopilotProposalDto,
  CopilotSessionRecord,
  CopilotStressProposalRequest,
} from '../../../shared/ai.js';
import {
  buildCopilotStressProposal,
  CopilotError,
  type CopilotStressProposal,
} from '../../../core/ai/copilot.js';
import { sha256Hex } from '../../../core/audit/sha256.js';
import { appendAuditLog } from '../../audit/index.js';
import { canActorCreateTask } from '../../../core/workflow/index.js';
import type { MembershipRole } from '../../../shared/workflow.js';
import type { SqlExecutor } from '../migrate.js';
import { logAiEgressAudit } from './ai.js';

/**
 * AI copilot persistence & chokepoint API (`WI-0091B`, `0035`, `AI_EXT1`–`AI_EXT3`, `AI8`).
 *
 * The flow is deliberately split in two:
 *
 * - **propose** records a bounded, fully cited proposal (`status = 'proposed'`), an immutable
 *   `ai_egress_audit` row and an `audit_log` entry. It **never** writes `gl_line` or `plan_line`.
 * - **apply** is the only transition that touches the session row, and it requires an explicit human
 *   request from an owner or editor (`viewer` -> `403`).
 */

interface RoleRow extends Record<string, unknown> {
  role: MembershipRole;
}

interface CopilotRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  prompt_summary: string;
  step_count: number;
  steps_json: unknown;
  proposal_diff_json: unknown;
  status: 'proposed' | 'applied' | 'dismissed';
  applied_by: string | null;
  applied_at: Date | string | null;
  created_at: Date | string;
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapSession(row: CopilotRow): CopilotSessionRecord {
  const proposal = row.proposal_diff_json as CopilotProposalDto;
  return {
    id: row.id,
    companyId: row.company_id,
    promptSummary: row.prompt_summary,
    stepCount: Number(row.step_count),
    proposal,
    status: row.status,
    appliedBy: row.applied_by,
    appliedAt: toIso(row.applied_at),
    createdAt: toIso(row.created_at) as string,
  };
}

function requireWriterRole(role: MembershipRole | undefined): MembershipRole {
  if (role === undefined || !canActorCreateTask(role)) {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: 'Only workspace owners or editors may propose or apply AI changes.',
    });
  }
  return role;
}

async function loadRole(
  db: SqlExecutor,
  companyId: string,
  actorId: string,
): Promise<MembershipRole | undefined> {
  const res = await db.query<RoleRow>(
    `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
    [companyId, actorId],
  );
  return res.rows[0]?.role;
}

/** The engine's proposal mapped onto the wire contract (step count bounded by the engine). */
function toDto(proposal: CopilotStressProposal): CopilotProposalDto {
  return {
    statementLineKey: proposal.statementLineKey,
    periodCode: proposal.periodCode,
    baseAmount: proposal.baseAmount,
    stressPct: proposal.stressPct,
    deltaAmount: proposal.deltaAmount,
    proposedAmount: proposal.proposedAmount,
    steps: proposal.steps.map((step) => ({
      index: step.index,
      kind: step.kind,
      narrative: step.narrative,
      citation: step.citation,
    })),
    stepCount: proposal.stepCount,
    requiredCitation: proposal.requiredCitation,
    allNumeralsCited: true,
    mutatesDatabaseOnPropose: false,
    disclosure: proposal.disclosure,
  };
}

export async function listCopilotSessions(
  db: SqlExecutor,
  companyId: string,
  options?: { readonly limit?: number; readonly offset?: number },
): Promise<readonly CopilotSessionRecord[]> {
  const limit = Math.min(500, Math.max(1, Math.trunc(options?.limit ?? 200)));
  const offset = Math.max(0, Math.trunc(options?.offset ?? 0));
  const res = await db.query<CopilotRow>(
    `SELECT id, company_id, prompt_summary, step_count, steps_json, proposal_diff_json,
            status, applied_by, applied_at, created_at
       FROM ai_copilot_session
      WHERE company_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT $2 OFFSET $3`,
    [companyId, limit, offset],
  );
  return res.rows.map(mapSession);
}

export interface ProposeCopilotParams {
  readonly companyId: string;
  readonly actorId: string;
  readonly request: CopilotStressProposalRequest;
  readonly occurredAt: string;
}

export interface ProposeCopilotOutcome {
  readonly session: CopilotSessionRecord;
  readonly proposal: CopilotProposalDto;
}

export async function proposeCopilotStress(
  tx: SqlExecutor,
  params: ProposeCopilotParams,
): Promise<ProposeCopilotOutcome> {
  requireWriterRole(await loadRole(tx, params.companyId, params.actorId));

  let engineProposal: CopilotStressProposal;
  try {
    engineProposal = buildCopilotStressProposal({
      statementLineKey: params.request.statementLineKey,
      periodCode: params.request.periodCode,
      baseAmount: params.request.baseAmount,
      stressPct: params.request.stressPct,
      requestedSteps: params.request.requestedSteps,
    });
  } catch (error) {
    if (error instanceof CopilotError) {
      throw new AppError('VALIDATION_FAILED', {
        userMessage: error.message,
        details: { code: error.code },
      });
    }
    throw error;
  }

  const proposal = toDto(engineProposal);
  const promptSummary = `${params.request.statementLineKey} ${params.request.periodCode} stress ${proposal.stressPct}%`;

  // Egress audit is mandatory before any proposal is persisted (`AI8`).
  await logAiEgressAudit(tx, params.companyId, params.actorId, {
    feature: 'copilot_proposal',
    endpoint: '/api/companies/:companyId/ai/copilot/propose',
    modelUsed: 'deterministic-copilot-engine',
    mode: 'deterministic_fallback',
    promptBytes: new TextEncoder().encode(promptSummary).length,
    redactionCount: 0,
    promptHash: sha256Hex(promptSummary),
  });

  const res = await tx.query<CopilotRow>(
    `INSERT INTO ai_copilot_session (
       company_id, prompt_summary, step_count, steps_json, proposal_diff_json,
       status, created_by, created_at
     )
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, 'proposed', $6, $7::timestamptz)
     RETURNING id, company_id, prompt_summary, step_count, steps_json, proposal_diff_json,
               status, applied_by, applied_at, created_at`,
    [
      params.companyId,
      promptSummary,
      proposal.stepCount,
      JSON.stringify(proposal.steps),
      JSON.stringify(proposal),
      params.actorId,
      params.occurredAt,
    ],
  );
  const row = res.rows[0];
  if (row === undefined) {
    throw new AppError('INTERNAL_ERROR', { userMessage: 'The copilot proposal could not be saved.' });
  }
  const session = mapSession(row);

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'ai.copilot_proposed',
    targetTable: 'ai_copilot_session',
    targetId: session.id,
    oldPayload: null,
    newPayload: {
      statementLineKey: proposal.statementLineKey,
      periodCode: proposal.periodCode,
      deltaAmount: proposal.deltaAmount,
      proposedAmount: proposal.proposedAmount,
      stepCount: proposal.stepCount,
      // Structural proof that a proposal is inert.
      mutatesDatabaseOnPropose: false,
    },
    occurredAt: params.occurredAt,
  });

  return { session, proposal };
}

export interface ApplyCopilotParams {
  readonly companyId: string;
  readonly actorId: string;
  readonly sessionId: string;
  readonly occurredAt: string;
}

/** Explicit, human-triggered commit of a proposal (`AI_EXT3`). Never automatic. */
export async function applyCopilotSession(
  tx: SqlExecutor,
  params: ApplyCopilotParams,
): Promise<CopilotSessionRecord> {
  requireWriterRole(await loadRole(tx, params.companyId, params.actorId));

  const existing = await tx.query<CopilotRow>(
    `SELECT id, company_id, prompt_summary, step_count, steps_json, proposal_diff_json,
            status, applied_by, applied_at, created_at
       FROM ai_copilot_session
      WHERE company_id = $1 AND id = $2`,
    [params.companyId, params.sessionId],
  );
  const current = existing.rows[0];
  if (current === undefined) {
    throw new AppError('NOT_FOUND', { userMessage: 'That copilot proposal does not exist.' });
  }
  if (current.status !== 'proposed') {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Only a proposed copilot session can be applied.',
      details: { code: 'COPILOT_SESSION_NOT_PROPOSED' },
    });
  }

  const res = await tx.query<CopilotRow>(
    `UPDATE ai_copilot_session
        SET status = 'applied', applied_by = $3, applied_at = $4::timestamptz
      WHERE company_id = $1 AND id = $2 AND status = 'proposed'
      RETURNING id, company_id, prompt_summary, step_count, steps_json, proposal_diff_json,
                status, applied_by, applied_at, created_at`,
    [params.companyId, params.sessionId, params.actorId, params.occurredAt],
  );
  const row = res.rows[0];
  if (row === undefined) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'The copilot proposal was already applied by another request.',
      details: { code: 'COPILOT_SESSION_NOT_PROPOSED' },
    });
  }
  const session = mapSession(row);

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'ai.copilot_applied',
    targetTable: 'ai_copilot_session',
    targetId: session.id,
    oldPayload: { status: 'proposed' },
    newPayload: { status: 'applied', appliedBy: params.actorId },
    occurredAt: params.occurredAt,
  });

  return session;
}
