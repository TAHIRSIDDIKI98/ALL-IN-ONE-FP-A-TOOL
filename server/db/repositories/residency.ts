import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from '../migrate.js';
import { appendAuditLog } from '../../audit/index.js';
import type { ResidencyPolicyEvent } from '../../../shared/residency.js';

export async function getCompanyDataRegion(db: SqlExecutor, companyId: string): Promise<string> {
  const res = await db.query<{ data_region: string }>(
    `SELECT data_region FROM company WHERE id = $1`,
    [companyId],
  );
  return res.rows[0]?.data_region ?? 'us';
}

export async function listResidencyEvents(
  db: SqlExecutor,
  companyId: string,
  options?: { readonly limit?: number; readonly offset?: number },
): Promise<readonly ResidencyPolicyEvent[]> {
  const limit = Math.min(500, Math.max(1, Math.trunc(options?.limit ?? 200)));
  const offset = Math.max(0, Math.trunc(options?.offset ?? 0));
  const res = await db.query<{
    id: string;
    company_id: string;
    event_kind: string;
    source_region: string;
    target_region: string;
    allowed: boolean;
    reason: string;
    actor_id: string;
    created_at: string | Date;
  }>(
    `SELECT id, company_id, event_kind, source_region,
            target_region, allowed, reason, actor_id, created_at
     FROM residency_policy_event WHERE company_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
    [companyId, limit, offset],
  );

  return res.rows.map((r) => ({
    id: r.id,
    companyId: r.company_id,
    eventKind: r.event_kind as ResidencyPolicyEvent['eventKind'],
    sourceRegion: r.source_region as ResidencyPolicyEvent['sourceRegion'],
    targetRegion: r.target_region as ResidencyPolicyEvent['targetRegion'],
    allowed: Boolean(r.allowed),
    reason: r.reason,
    actorId: r.actor_id,
    createdAt: typeof r.created_at === 'string' ? r.created_at : new Date(r.created_at).toISOString(),
  }));
}

export async function logResidencyPolicyEvent(
  db: SqlExecutor,
  companyId: string,
  actorId: string,
  eventKind: ResidencyPolicyEvent['eventKind'],
  sourceRegion: string,
  targetRegion: string,
  allowed: boolean,
  reason: string,
  occurredAt: string,
): Promise<ResidencyPolicyEvent> {
  const id = randomUUID();
  const res = await db.query<{
    id: string;
    company_id: string;
    event_kind: string;
    source_region: string;
    target_region: string;
    allowed: boolean;
    reason: string;
    actor_id: string;
    created_at: string | Date;
  }>(
    `INSERT INTO residency_policy_event (id, company_id, event_kind, source_region, target_region, allowed, reason, actor_id, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id, company_id, event_kind, source_region,
               target_region, allowed, reason, actor_id, created_at`,
    [id, companyId, eventKind, sourceRegion, targetRegion, allowed, reason, actorId, occurredAt],
  );

  const r = res.rows[0]!;
  const event: ResidencyPolicyEvent = {
    id: r.id,
    companyId: r.company_id,
    eventKind: r.event_kind as ResidencyPolicyEvent['eventKind'],
    sourceRegion: r.source_region as ResidencyPolicyEvent['sourceRegion'],
    targetRegion: r.target_region as ResidencyPolicyEvent['targetRegion'],
    allowed: Boolean(r.allowed),
    reason: r.reason,
    actorId: r.actor_id,
    createdAt: typeof r.created_at === 'string' ? r.created_at : new Date(r.created_at).toISOString(),
  };

  await appendAuditLog(db, {
    companyId,
    actorId,
    action: 'residency.policy_evaluated',
    targetTable: 'residency_policy_event',
    targetId: event.id,
    oldPayload: null,
    newPayload: event,
    occurredAt,
  });

  return event;
}
