import { canonicalJson, sha256Hex } from '../audit/index.js';

export interface AccountLine {
  readonly code: string;
  readonly amount: string;
}

export interface WorkspaceEnvelope {
  readonly companyId: string;
  readonly schemaVersion: number;
  readonly currency: string;
  readonly periodCount: number;
  readonly accounts: readonly AccountLine[];
}

export type SyncConflictStatus = 'in_sync' | 'local_ahead' | 'remote_ahead' | 'conflict' | 'blocked';
export type SyncAction = 'noop' | 'push_ready' | 'pull_ready' | 'manual_review' | 'AUDIT_CHAIN_BROKEN';

export interface SyncLayerState {
  readonly baseSha256: string;
  readonly localSha256: string;
  readonly cloudSha256: string;
  readonly driveSha256: string;
  readonly auditChainValid: boolean;
}

export interface RollingBackupSnapshotMeta {
  readonly id: string;
  readonly createdAt: string;
  readonly sha256: string;
}

export interface RollingBackupRetentionResult {
  readonly keptIds: readonly string[];
  readonly evictedIds: readonly string[];
}

const HEX_64_RE = /^[0-9a-f]{64}$/;

function validateSha256Hex(hash: string): void {
  if (!HEX_64_RE.test(hash)) {
    throw new Error(`INVALID_SHA256_HEX: "${hash}"`);
  }
}

export function computeEnvelopeSha256(envelope: WorkspaceEnvelope): {
  readonly canonical: string;
  readonly sha256: string;
} {
  if (!envelope || typeof envelope.companyId !== 'string' || !Array.isArray(envelope.accounts)) {
    throw new Error('INVALID_WORKSPACE_ENVELOPE');
  }
  const canonical = canonicalJson(envelope);
  const sha256 = sha256Hex(canonical);
  return { canonical, sha256 };
}

export function evaluateThreeLayerSync(input: SyncLayerState): {
  readonly status: SyncConflictStatus;
  readonly action: SyncAction;
  readonly requiresManualChoice: boolean;
} {
  validateSha256Hex(input.baseSha256);
  validateSha256Hex(input.localSha256);
  validateSha256Hex(input.cloudSha256);
  validateSha256Hex(input.driveSha256);

  if (!input.auditChainValid) {
    return {
      status: 'blocked',
      action: 'AUDIT_CHAIN_BROKEN',
      requiresManualChoice: false,
    };
  }

  const { baseSha256, localSha256, cloudSha256, driveSha256 } = input;

  const localChanged = localSha256 !== baseSha256;
  const cloudChanged = cloudSha256 !== baseSha256;
  const driveChanged = driveSha256 !== baseSha256;
  const remoteChanged = cloudChanged || driveChanged;

  const cloudMatchesDrive = cloudSha256 === driveSha256;

  if (!localChanged && !remoteChanged) {
    return { status: 'in_sync', action: 'noop', requiresManualChoice: false };
  }

  if (localChanged && !remoteChanged) {
    return { status: 'local_ahead', action: 'push_ready', requiresManualChoice: false };
  }

  if (!localChanged && remoteChanged) {
    if (cloudMatchesDrive || !cloudChanged || !driveChanged) {
      return { status: 'remote_ahead', action: 'pull_ready', requiresManualChoice: false };
    }
  }

  return {
    status: 'conflict',
    action: 'manual_review',
    requiresManualChoice: true,
  };
}

export function selectRollingBackupsToKeep(
  snapshots: readonly RollingBackupSnapshotMeta[],
  maxRetained = 5,
): RollingBackupRetentionResult {
  const sorted = [...snapshots].sort((a, b) => {
    const timeDiff = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    if (timeDiff !== 0) return timeDiff;
    return b.id.localeCompare(a.id);
  });

  const retained = sorted.slice(0, maxRetained);
  const evicted = sorted.slice(maxRetained);

  return {
    keptIds: retained.map((s) => s.id),
    evictedIds: evicted.map((s) => s.id),
  };
}
