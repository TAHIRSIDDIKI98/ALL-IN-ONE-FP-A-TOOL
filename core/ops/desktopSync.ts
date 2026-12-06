// Ported from the Wave 10 desktop contract (DEC-047, ADR-0006 §11.7). Class A.
// Changes: hash-only three-way evaluation with an explicit manual-review conflict state; the system
// never resolves divergence silently. Oracle: fixtures/oracles/desktop/desktop_parity_oracle.json
// (`syncCheckpointVectors`).

export type DesktopSyncState =
  | 'in_sync'
  | 'local_ahead'
  | 'remote_ahead'
  | 'conflict'
  | 'blocked';

export type DesktopSyncAction =
  | 'noop'
  | 'push_ready'
  | 'pull_ready'
  | 'manual_review'
  | 'AUDIT_CHAIN_BROKEN';

export interface DesktopSyncEvaluation {
  readonly state: DesktopSyncState;
  readonly action: DesktopSyncAction;
}

/**
 * Three-way snapshot comparison (`WI-0098A`).
 *
 * `baseHash` is the last agreed snapshot (from the stored checkpoint), `localHash` the desktop store
 * and `remoteHash` the cloud store. Order of decisions matters:
 *
 * 1. A broken audit chain blocks everything — a desynchronised tamper-evidence trail must never be
 *    "synced over" (`D7`).
 * 2. Equal hashes are a no-op.
 * 3. Exactly one side moved → that side is ready to push/pull.
 * 4. Both sides moved → `conflict` + `manual_review`. There is deliberately **no** last-write-wins
 *    branch: divergent financial data is a human decision.
 */
export function evaluateSyncCheckpoint(params: {
  readonly baseHash: string;
  readonly localHash: string;
  readonly remoteHash: string;
  readonly auditChainValid: boolean;
}): DesktopSyncEvaluation {
  if (!params.auditChainValid) {
    return { state: 'blocked', action: 'AUDIT_CHAIN_BROKEN' };
  }

  const base = params.baseHash.trim();
  const local = params.localHash.trim();
  const remote = params.remoteHash.trim();
  if (base.length === 0 || local.length === 0 || remote.length === 0) {
    throw new Error('DESKTOP_SYNC_HASH_REQUIRED: all three snapshot hashes are required.');
  }

  if (local === remote) {
    return { state: 'in_sync', action: 'noop' };
  }
  if (local !== base && remote === base) {
    return { state: 'local_ahead', action: 'push_ready' };
  }
  if (remote !== base && local === base) {
    return { state: 'remote_ahead', action: 'pull_ready' };
  }
  return { state: 'conflict', action: 'manual_review' };
}

/** True when the state forbids an automatic sync without an explicit operator resolution. */
export function requiresManualReview(evaluation: DesktopSyncEvaluation): boolean {
  return evaluation.state === 'conflict' || evaluation.state === 'blocked';
}
