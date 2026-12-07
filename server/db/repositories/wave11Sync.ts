import type { SqlExecutor } from '../migrate.js';
import { selectRollingBackupsToKeep } from '../../../core/ops/workspaceSync.js';
import { appendAuditLog } from '../../audit/index.js';

export interface WorkspaceSyncEnvelopeRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  user_uid: string;
  schema_version: number;
  payload_sha256: string;
  manifest_json: string;
  encrypted_payload: string;
  created_at: string | Date;
  updated_at: string | Date;
}

export interface WorkspaceBackupSnapshotRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  user_uid: string;
  snapshot_sha256: string;
  snapshot_json: string;
  label: string;
  created_at: string | Date;
}

export interface AiChatThreadRow extends Record<string, unknown> {
  id: string;
  thread_id: string;
  company_id: string;
  user_uid: string;
  messages_json: string;
  created_at: string | Date;
  updated_at: string | Date;
}

export async function getLatestWorkspaceEnvelope(db: SqlExecutor, companyId: string): Promise<WorkspaceSyncEnvelopeRow | null> {
  const res = await db.query<WorkspaceSyncEnvelopeRow>(
    `SELECT id, company_id, user_uid, schema_version, payload_sha256, manifest_json, encrypted_payload, created_at, updated_at
       FROM workspace_sync_envelope
      WHERE company_id = $1
      ORDER BY updated_at DESC
      LIMIT 1`,
    [companyId],
  );
  return res.rows[0] ?? null;
}

export async function upsertWorkspaceEnvelope(
  db: SqlExecutor,
  data: {
    id: string;
    companyId: string;
    userUid: string;
    schemaVersion: number;
    payloadSha256: string;
    manifestJson: string;
    encryptedPayload: string;
  },
): Promise<WorkspaceSyncEnvelopeRow | null> {
  const now = new Date().toISOString();
  await db.query(
    `INSERT INTO workspace_sync_envelope (id, company_id, user_uid, schema_version, payload_sha256, manifest_json, encrypted_payload, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
     ON CONFLICT (company_id, id) DO UPDATE
     SET schema_version = EXCLUDED.schema_version,
         payload_sha256 = EXCLUDED.payload_sha256,
         manifest_json = EXCLUDED.manifest_json,
         encrypted_payload = EXCLUDED.encrypted_payload,
         updated_at = EXCLUDED.updated_at`,
    [data.id, data.companyId, data.userUid, data.schemaVersion, data.payloadSha256, data.manifestJson, data.encryptedPayload, now],
  );

  await appendAuditLog(db, {
    companyId: data.companyId,
    actorId: data.userUid,
    action: 'workspace_envelope.upserted',
    targetTable: 'workspace_sync_envelope',
    targetId: data.id,
    oldPayload: null,
    newPayload: { payloadSha256: data.payloadSha256, schemaVersion: data.schemaVersion },
    occurredAt: now,
  });

  return getLatestWorkspaceEnvelope(db, data.companyId);
}

export async function listWorkspaceBackupSnapshots(db: SqlExecutor, companyId: string): Promise<readonly WorkspaceBackupSnapshotRow[]> {
  const res = await db.query<WorkspaceBackupSnapshotRow>(
    `SELECT id, company_id, user_uid, snapshot_sha256, snapshot_json, label, created_at
       FROM workspace_backup_snapshot
      WHERE company_id = $1
      ORDER BY created_at DESC`,
    [companyId],
  );
  return res.rows;
}

export async function recordWorkspaceBackupSnapshot(
  db: SqlExecutor,
  data: {
    id: string;
    companyId: string;
    userUid: string;
    snapshotSha256: string;
    snapshotJson: string;
    label: string;
  },
): Promise<WorkspaceBackupSnapshotRow | null> {
  const now = new Date().toISOString();
  await db.query(
    `INSERT INTO workspace_backup_snapshot (id, company_id, user_uid, snapshot_sha256, snapshot_json, label, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (company_id, id) DO NOTHING`,
    [data.id, data.companyId, data.userUid, data.snapshotSha256, data.snapshotJson, data.label, now],
  );

  const snapshots = await listWorkspaceBackupSnapshots(db, data.companyId);
  const retention = selectRollingBackupsToKeep(
    snapshots.map((s) => ({
      id: s.id,
      createdAt: typeof s.created_at === 'string' ? s.created_at : new Date(s.created_at).toISOString(),
      sha256: s.snapshot_sha256,
    })),
    5,
  );

  if (retention.evictedIds.length > 0) {
    for (const evictedId of retention.evictedIds) {
      await db.query(
        `DELETE FROM workspace_backup_snapshot WHERE company_id = $1 AND id = $2`,
        [data.companyId, evictedId],
      );
    }
  }

  await appendAuditLog(db, {
    companyId: data.companyId,
    actorId: data.userUid,
    action: 'workspace_backup_snapshot.recorded',
    targetTable: 'workspace_backup_snapshot',
    targetId: data.id,
    oldPayload: null,
    newPayload: { snapshotSha256: data.snapshotSha256, label: data.label },
    occurredAt: now,
  });

  const res = await db.query<WorkspaceBackupSnapshotRow>(
    `SELECT id, company_id, user_uid, snapshot_sha256, snapshot_json, label, created_at
       FROM workspace_backup_snapshot
      WHERE company_id = $1 AND id = $2
      LIMIT 1`,
    [data.companyId, data.id],
  );
  return res.rows[0] ?? null;
}

export async function upsertAiChatThread(
  db: SqlExecutor,
  data: {
    id: string;
    threadId: string;
    companyId: string;
    userUid: string;
    messagesJson: string;
  },
): Promise<AiChatThreadRow | null> {
  const now = new Date().toISOString();
  await db.query(
    `INSERT INTO ai_chat_thread (id, thread_id, company_id, user_uid, messages_json, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $6)
     ON CONFLICT (company_id, thread_id) DO UPDATE
     SET messages_json = EXCLUDED.messages_json,
         updated_at = EXCLUDED.updated_at`,
    [data.id, data.threadId, data.companyId, data.userUid, data.messagesJson, now],
  );

  const res = await db.query<AiChatThreadRow>(
    `SELECT id, thread_id, company_id, user_uid, messages_json, created_at, updated_at
       FROM ai_chat_thread
      WHERE company_id = $1 AND thread_id = $2
      LIMIT 1`,
    [data.companyId, data.threadId],
  );
  return res.rows[0] ?? null;
}

export async function listAiChatThreads(db: SqlExecutor, companyId: string): Promise<readonly AiChatThreadRow[]> {
  const res = await db.query<AiChatThreadRow>(
    `SELECT id, thread_id, company_id, user_uid, messages_json, created_at, updated_at
       FROM ai_chat_thread
      WHERE company_id = $1
      ORDER BY updated_at DESC`,
    [companyId],
  );
  return res.rows;
}
