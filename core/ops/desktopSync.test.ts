import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluateSyncCheckpoint, requiresManualReview } from './desktopSync.js';

/**
 * Desktop sync checkpoint evaluation (`WI-0098A`) against all five recorded oracle vectors.
 * Read with `fs` (not a JSON import) to stay inside the `/core` purity gate.
 */

interface SyncVector {
  readonly id: string;
  readonly baseHash: string;
  readonly localHash: string;
  readonly remoteHash: string;
  readonly auditChainValid: boolean;
  readonly expectedState: string;
  readonly expectedAction: string;
}

const oracle = JSON.parse(
  readFileSync(resolve(process.cwd(), 'fixtures/oracles/desktop/desktop_parity_oracle.json'), 'utf8'),
) as { readonly syncCheckpointVectors: readonly SyncVector[] };

describe('WI-0098A desktop sync checkpoint evaluation', () => {
  it('matches every oracle vector exactly', () => {
    expect(oracle.syncCheckpointVectors.length).toBe(5);
    for (const vector of oracle.syncCheckpointVectors) {
      const result = evaluateSyncCheckpoint({
        baseHash: vector.baseHash,
        localHash: vector.localHash,
        remoteHash: vector.remoteHash,
        auditChainValid: vector.auditChainValid,
      });
      expect(result, vector.id).toEqual({
        state: vector.expectedState,
        action: vector.expectedAction,
      });
    }
  });

  it('blocks on a broken audit chain even when the hashes agree', () => {
    const result = evaluateSyncCheckpoint({
      baseHash: 'aaaa1111',
      localHash: 'aaaa1111',
      remoteHash: 'aaaa1111',
      auditChainValid: false,
    });
    expect(result).toEqual({ state: 'blocked', action: 'AUDIT_CHAIN_BROKEN' });
    expect(requiresManualReview(result)).toBe(true);
  });

  it('never resolves divergence silently', () => {
    const conflict = evaluateSyncCheckpoint({
      baseHash: 'aaaa1111',
      localHash: 'bbbb2222',
      remoteHash: 'cccc3333',
      auditChainValid: true,
    });
    expect(conflict.state).toBe('conflict');
    expect(conflict.action).toBe('manual_review');
    expect(requiresManualReview(conflict)).toBe(true);
    expect(requiresManualReview({ state: 'local_ahead', action: 'push_ready' })).toBe(false);
    expect(requiresManualReview({ state: 'in_sync', action: 'noop' })).toBe(false);
  });

  it('rejects an empty hash instead of guessing', () => {
    expect(() =>
      evaluateSyncCheckpoint({
        baseHash: '',
        localHash: 'bbbb2222',
        remoteHash: 'aaaa1111',
        auditChainValid: true,
      }),
    ).toThrow(/DESKTOP_SYNC_HASH_REQUIRED/);
  });
});
