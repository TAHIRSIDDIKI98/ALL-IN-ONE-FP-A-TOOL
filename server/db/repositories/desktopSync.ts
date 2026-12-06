import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from '../migrate.js';
import { appendAuditLog } from '../../audit/index.js';
import { evaluateSyncCheckpoint } from '../../../core/ops/desktopSync.js';
import type {
  DesktopConflictPolicy,
  DesktopSyncCheckpoint,
  DesktopSyncDirection,
  DesktopSyncState,
} from '../../../shared/desktopSync.js';
import { AppError } from '../../../shared/errors.js';

/**
 * Desktop sync checkpoints (`WI-0098A`, `0038 desktop_sync_checkpoint`, `DESK1`, `D7`).
 *
 * The stored checkpoint is the *last agreed* snapshot pair. Whether a push/pull is allowed is decided
 * by `evaluateSyncCheckpoint` from `/core` — this repository never decides policy, and it never
 * overwrites a divergent checkpoint without an explicit operator resolution.
 */

interface CheckpointRow extends Record<string, unknown> {
  readonly id: string;
  readonly company_id: string;
  readonly remote_label: string;
  readonly direction: string;
  readonly last_audit_hash: string;
  readonly local_snapshot_sha256: string;
  readonly remote_snapshot_sha256: string;
  readonly conflict_policy: string;
  readonly status: string;
  readonly synced_at: string | Date;
}

function toRecord(row: CheckpointRow): DesktopSyncCheckpoint {
  return {
    id: row.id,
    companyId: row.company_id,
    remoteLabel: row.remote_label,
    direction: row.direction as DesktopSyncDirection,
    lastAuditHash: row.last_audit_hash,
    localSnapshotSha256: row.local_snapshot_sha256,
    remoteSnapshotSha256: row.remote_snapshot_sha256,
    conflictPolicy: row.conflict_policy as DesktopConflictPolicy,
    status: row.status as DesktopSyncState,
    syncedAt: typeof row.synced_at === 'string' ? row.synced_at : new Date(row.synced_at).toISOString(),
  };
}

const SELECT_COLUMNS = `id, company_id, remote_label, direction, last_audit_hash,
  local_snapshot_sha256, remote_snapshot_sha256, conflict_policy, status, synced_at`;

/** Latest checkpoint per company (there may be several remotes over time). */
export async function getLatestCheckpoint(
  db: SqlExecutor,
  companyId: string,
  remoteLabel?: string,
): Promise<DesktopSyncCheckpoint | null> {
  const params: unknown[] = [companyId];
  let filter = '';
  if (remoteLabel !== undefined && remoteLabel.trim().length > 0) {
    params.push(remoteLabel.trim());
    filter = ' AND remote_label = $2';
  }
  const res = await db.query<CheckpointRow>(
    `SELECT ${SELECT_COLUMNS} FROM desktop_sync_checkpoint
     WHERE company_id = $1${filter}
     ORDER BY synced_at DESC, created_at DESC LIMIT 1`,
    params,
  );
  const row = res.rows[0];
  return row === undefined ? null : toRecord(row);
}

export interface RecordCheckpointParams {
  readonly companyId: string;
  readonly actorId: string;
  readonly remoteLabel: string;
  readonly direction: DesktopSyncDirection;
  readonly localSnapshotSha256: string;
  readonly remoteSnapshotSha256: string;
  readonly status: DesktopSyncState;
  readonly conflictPolicy?: DesktopConflictPolicy;
  readonly lastAuditHash: string;
  readonly occurredAt: string;
  readonly auditAction: 'desktop.sync_pushed' | 'desktop.sync_pulled';
}

/** Inserts one checkpoint and its audit entry. Never updates an existing row (append-only history). */
export async function recordSyncCheckpoint(
  tx: SqlExecutor,
  params: RecordCheckpointParams,
): Promise<DesktopSyncCheckpoint> {
  const id = randomUUID();
  await tx.query(
    `INSERT INTO desktop_sync_checkpoint
       (id, company_id, remote_label, direction, last_audit_hash, local_snapshot_sha256,
        remote_snapshot_sha256, conflict_policy, status, synced_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      id,
      params.companyId,
      params.remoteLabel,
      params.direction,
      params.lastAuditHash,
      params.localSnapshotSha256,
      params.remoteSnapshotSha256,
      params.conflictPolicy ?? 'manual_review',
      params.status,
      params.occurredAt,
    ],
  );

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: params.auditAction,
    targetTable: 'desktop_sync_checkpoint',
    targetId: id,
    oldPayload: null,
    occurredAt: params.occurredAt,
    newPayload: {
      remoteLabel: params.remoteLabel,
      direction: params.direction,
      status: params.status,
      localSnapshotSha256: params.localSnapshotSha256,
      remoteSnapshotSha256: params.remoteSnapshotSha256,
    },
  });

  const res = await tx.query<CheckpointRow>(
    `SELECT ${SELECT_COLUMNS} FROM desktop_sync_checkpoint WHERE company_id = $1 AND id = $2`,
    [params.companyId, id],
  );
  const row = res.rows[0];
  if (row === undefined) {
    throw new AppError('INTERNAL_ERROR', {
      userMessage: 'The desktop sync checkpoint could not be read back after insert.',
    });
  }
  return toRecord(row);
}

/**
 * Evaluates the requested push/pull against the stored checkpoint.
 *
 * A broken audit chain is `409 AUDIT_CHAIN_BROKEN`; divergence is `409 SYNC_CONFLICT_MANUAL_REVIEW`
 * unless the caller supplies an explicit `resolution` (which is the human decision, not a heuristic).
 */
export function planSync(params: {
  readonly previous: DesktopSyncCheckpoint | null;
  readonly localSnapshotSha256: string;
  readonly remoteSnapshotSha256: string;
  readonly auditChainValid: boolean;
  readonly direction: 'push' | 'pull';
  readonly resolution?: 'prefer_local' | 'prefer_remote';
}): {
  readonly state: DesktopSyncState;
  readonly action: string;
  readonly conflictPolicy: DesktopConflictPolicy;
} {
  // The comparison itself is direction-independent: `base` is the last agreed snapshot (the stored
  // remote hash), `local` and `remote` are the two stores as they are right now. `direction` only
  // says which store the caller intends to write afterwards.
  const base = params.previous?.remoteSnapshotSha256 ?? params.localSnapshotSha256;
  const evaluation = evaluateSyncCheckpoint({
    baseHash: base,
    localHash: params.localSnapshotSha256,
    remoteHash: params.remoteSnapshotSha256,
    auditChainValid: params.auditChainValid,
  });

  if (evaluation.state === 'blocked') {
    throw new AppError('AUDIT_CHAIN_BROKEN', {
      userMessage: 'The audit chain does not verify, so desktop sync is blocked until it is repaired.',
    });
  }

  if (evaluation.state === 'conflict') {
    if (params.resolution === undefined) {
      throw new AppError('SYNC_CONFLICT_MANUAL_REVIEW', {
        userMessage:
          'Local and remote snapshots have diverged. Review both sides, then retry with an explicit resolution.',
        details: {
          availableResolutions: ['prefer_local', 'prefer_remote'],
          direction: params.direction,
        },
      });
    }
    return {
      state: 'conflict',
      action: evaluation.action,
      conflictPolicy: params.resolution,
    };
  }

  return {
    state: evaluation.state,
    action: evaluation.action,
    conflictPolicy: 'manual_review',
  };
}
