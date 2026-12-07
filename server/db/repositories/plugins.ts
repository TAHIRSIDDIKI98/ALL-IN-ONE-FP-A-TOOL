import { AppError } from '../../../shared/errors.js';
import type { EvaluatePluginRequest, PluginRunRecord } from '../../../shared/plugins.js';
import { evaluatePluginAst, type PluginEvaluationResult } from '../../../core/plugins/sandbox.js';
import { appendAuditLog } from '../../audit/index.js';
import { assertPublisherActive } from './payouts.js';
import { canActorCreateTask } from '../../../core/workflow/index.js';
import type { MembershipRole } from '../../../shared/workflow.js';
import type { SqlExecutor } from '../migrate.js';

/**
 * Plugin runtime persistence & dry-run evaluation (`WI-0090B`, `0034`, `EXT1`–`EXT2`).
 *
 * - Evaluation always runs through the deterministic `core/plugins/sandbox.ts` VM: no `eval`, no
 *   `new Function`, no Node `vm`, and fuel is clamped to `MAX_PLUGIN_FUEL` (500) server-side.
 * - A run is strictly a **dry-run proposal**. Nothing here ever writes `gl_line` or `plan_line`; the
 *   only write is the `plugin_execution_run` audit trail plus the chained `audit_log` entry.
 * - Plugins may only be evaluated against an `active` listing the calling tenant already owns.
 */

interface RoleRow extends Record<string, unknown> {
  role: MembershipRole;
}

interface ListingRow extends Record<string, unknown> {
  id: string;
  status: 'active' | 'suspended';
}

interface PluginRunRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  listing_id: string;
  fuel_limit: number;
  fuel_used: number;
  status: 'ok' | 'error';
  output_json: Record<string, unknown>;
  error_code: string | null;
  created_at: Date | string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapRun(row: PluginRunRow): PluginRunRecord {
  return {
    id: row.id,
    companyId: row.company_id,
    listingId: row.listing_id,
    fuelLimit: Number(row.fuel_limit),
    fuelUsed: Number(row.fuel_used),
    status: row.status,
    outputJson: row.output_json,
    errorCode: row.error_code,
    createdAt: toIso(row.created_at),
  };
}

function requireWriterRole(role: MembershipRole | undefined): MembershipRole {
  if (role === undefined || !canActorCreateTask(role)) {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: 'Only workspace owners or editors may evaluate plugin programs.',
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

export async function listPluginRuns(
  db: SqlExecutor,
  companyId: string,
  options?: { readonly limit?: number; readonly offset?: number },
): Promise<readonly PluginRunRecord[]> {
  const limit = Math.min(500, Math.max(1, Math.trunc(options?.limit ?? 200)));
  const offset = Math.max(0, Math.trunc(options?.offset ?? 0));
  const res = await db.query<PluginRunRow>(
    `SELECT id, company_id, listing_id, fuel_limit, fuel_used, status, output_json, error_code, created_at
       FROM plugin_execution_run
      WHERE company_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT $2 OFFSET $3`,
    [companyId, limit, offset],
  );
  return res.rows.map(mapRun);
}

export interface EvaluatePluginParams {
  readonly companyId: string;
  readonly actorId: string;
  readonly listingId: string;
  readonly request: EvaluatePluginRequest;
  readonly occurredAt: string;
}

export interface EvaluatePluginOutcome {
  readonly run: PluginRunRecord;
  readonly evaluation: PluginEvaluationResult;
}

export async function evaluatePluginListing(
  tx: SqlExecutor,
  params: EvaluatePluginParams,
): Promise<EvaluatePluginOutcome> {
  requireWriterRole(await loadRole(tx, params.companyId, params.actorId));

  const listingRes = await tx.query<ListingRow>(
    `SELECT id, status FROM marketplace_listing WHERE company_id = $1 AND id = $2`,
    [params.companyId, params.listingId],
  );
  const listing = listingRes.rows[0];
  if (listing === undefined) {
    throw new AppError('NOT_FOUND', { userMessage: 'That marketplace listing does not exist.' });
  }
  if (listing.status !== 'active') {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Suspended marketplace listings cannot be evaluated.',
      details: { code: 'PLUGIN_LISTING_SUSPENDED' },
    });
  }

  // A revoked publisher is a hard stop (`EXT4`): the kill switch must block execution immediately.
  await assertPublisherActive(tx, params.companyId, params.listingId);

  const installRes = await tx.query<{ id: string }>(
    `SELECT id
       FROM marketplace_install
      WHERE company_id = $1 AND listing_id = $2 AND status = 'installed'
      ORDER BY created_at DESC
      LIMIT 1`,
    [params.companyId, params.listingId],
  );
  if (installRes.rows.length === 0) {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: 'This marketplace plugin must be installed before it can be evaluated.',
      details: { code: 'PLUGIN_NOT_INSTALLED' },
    });
  }

  // The VM clamps to MAX_PLUGIN_FUEL internally; the persisted limit records the clamped ceiling so
  // the stored fuel meter can never disagree with what the interpreter actually enforced.
  const requested = params.request.fuelLimit;
  const fuelLimit = Math.max(1, Math.min(requested, 500));
  const evaluation = evaluatePluginAst({
    program: params.request.program,
    inputs: params.request.inputs,
    fuelLimit,
  });

  const outputJson =
    evaluation.status === 'ok'
      ? { status: 'ok', value: evaluation.value, fuelUsed: evaluation.fuelUsed }
      : {
          status: 'error',
          errorCode: evaluation.errorCode,
          message: evaluation.message,
          fuelUsed: evaluation.fuelUsed,
        };

  const runRes = await tx.query<PluginRunRow>(
    `INSERT INTO plugin_execution_run (
       company_id, listing_id, fuel_limit, fuel_used, status, output_json, error_code,
       executed_by, created_at
     )
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9::timestamptz)
     RETURNING id, company_id, listing_id, fuel_limit, fuel_used, status, output_json, error_code, created_at`,
    [
      params.companyId,
      params.listingId,
      fuelLimit,
      evaluation.fuelUsed,
      evaluation.status,
      JSON.stringify(outputJson),
      evaluation.status === 'error' ? evaluation.errorCode : null,
      params.actorId,
      params.occurredAt,
    ],
  );
  const row = runRes.rows[0];
  if (row === undefined) {
    throw new AppError('INTERNAL_ERROR', { userMessage: 'The plugin run could not be saved.' });
  }
  const run = mapRun(row);

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'plugin.run_evaluated',
    targetTable: 'plugin_execution_run',
    targetId: run.id,
    oldPayload: null,
    newPayload: {
      listingId: run.listingId,
      status: run.status,
      fuelUsed: run.fuelUsed,
      fuelLimit: run.fuelLimit,
      errorCode: run.errorCode,
      // Dry-run only: the audit trail states explicitly that no actuals or plans were written.
      dryRun: true,
      writesGlLine: false,
    },
    occurredAt: params.occurredAt,
  });

  return { run, evaluation };
}
