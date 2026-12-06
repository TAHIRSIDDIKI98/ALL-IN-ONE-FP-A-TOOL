import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from '../migrate.js';
import { appendAuditLog } from '../../audit/index.js';
import type { DataRegion, ResidencyPolicyEvent } from '../../../shared/residency.js';

export async function getCompanyDataRegion(db: SqlExecutor, companyId: string): Promise<DataRegion> {
  const res = await db.query(`SELECT data_region FROM company WHERE id = $1`, [companyId]);
  const row = res.rows[0] as { data_region: string } | undefined;
  if (!row) throw new Error('COMPANY_NOT_FOUND');
  return (row.data_region as DataRegion) || 'us';
}

export async function listResidencyEvents(db: SqlExecutor, companyId: string): Promise<ResidencyPolicyEvent[]> {
  const res = await db.query(
    `SELECT id, company_id AS "companyId", event_kind AS "eventKind", source_region AS "sourceRegion",
            target_region AS "targetRegion", allowed, reason, actor_id AS "actorId", created_at AS "createdAt"
     FROM residency_policy_event WHERE company_id = $1 ORDER BY created_at DESC`,
    [companyId],
  );
  return (res.rows as Array<{
    id: string;
    companyId: string;
    eventKind: string;
    sourceRegion: string;
    targetRegion: string;
    allowed: boolean;
    reason: string;
    actorId: string;
    createdAt: string | Date;
  }>).map((r) => ({
    id: r.id,
    companyId: r.companyId,
    eventKind: r.eventKind as ResidencyPolicyEvent['eventKind'],
    sourceRegion: r.sourceRegion as DataRegion,
    targetRegion: r.targetRegion as DataRegion,
    allowed: r.allowed,
    reason: r.reason,
    actorId: r.actorId,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(r.createdAt).toISOString(),
  }));
}

export async function recordResidencyEvent(
  db: SqlExecutor,
  companyId: string,
  actorId: string,
  eventKind: ResidencyPolicyEvent['eventKind'],
  sourceRegion: DataRegion,
  targetRegion: DataRegion,
  allowed: boolean,
  reason: string,
  occurredAt: string,
): Promise<ResidencyPolicyEvent> {
  const id = randomUUID();
  const res = await db.query(
    `INSERT INTO residency_policy_event (id, company_id, event_kind, source_region, target_region, allowed, reason, actor_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, company_id AS "companyId", event_kind AS "eventKind", source_region AS "sourceRegion",
               target_region AS "targetRegion", allowed, reason, actor_id AS "actorId", created_at AS "createdAt"`,
    [id, companyId, eventKind, sourceRegion, targetRegion, allowed, reason, actorId],
  );
  const r = res.rows[0] as {
    id: string;
    companyId: string;
    eventKind: string;
    sourceRegion: string;
    targetRegion: string;
    allowed: boolean;
    reason: string;
    actorId: string;
    createdAt: string | Date;
  };

  const ev: ResidencyPolicyEvent = {
    id: r.id,
    companyId: r.companyId,
    eventKind: r.eventKind as ResidencyPolicyEvent['eventKind'],
    sourceRegion: r.sourceRegion as DataRegion,
    targetRegion: r.targetRegion as DataRegion,
    allowed: r.allowed,
    reason: r.reason,
    actorId: r.actorId,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(r.createdAt).toISOString(),
  };

  await appendAuditLog(db, {
    companyId,
    actorId,
    action: 'residency.policy_event_recorded',
    targetTable: 'residency_policy_event',
    targetId: ev.id,
    oldPayload: null,
    newPayload: ev,
    occurredAt,
  });

  return ev;
}
