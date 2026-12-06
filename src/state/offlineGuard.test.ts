import { describe, it, expect } from 'vitest';
import { resolveOfflineMutationGuard, resolveOptimisticConflictRollback } from './offlineGuard.js';

describe('Offline Guard & Optimistic Conflict Rollback (STATE3)', () => {
  it('blocks mutations when offline', () => {
    const onlineRes = resolveOfflineMutationGuard(true);
    expect(onlineRes.allowed).toBe(true);

    const offlineRes = resolveOfflineMutationGuard(false);
    expect(offlineRes.allowed).toBe(false);
    expect(offlineRes.message).toContain('read-only cached view');
  });

  it('rolls back draft value on MODEL_VERSION_LOCKED conflict', () => {
    const res = resolveOptimisticConflictRollback({
      draftValue: 'draft-100',
      serverValue: 'server-99',
      errorCode: 'MODEL_VERSION_LOCKED',
    });
    expect(res.conflictDetected).toBe(true);
    expect(res.value).toBe('server-99');
    expect(res.notice).toContain('MODEL_VERSION_LOCKED');
  });

  it('preserves draft value when no conflict occurs', () => {
    const res = resolveOptimisticConflictRollback({
      draftValue: 'draft-100',
      serverValue: 'server-99',
      errorCode: 'OK',
    });
    expect(res.conflictDetected).toBe(false);
    expect(res.value).toBe('draft-100');
  });
});
