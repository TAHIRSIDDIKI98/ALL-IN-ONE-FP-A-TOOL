import { describe, it, expect } from 'vitest';
import { enqueueMobileAction, deduplicateMobileQueue, validateMobileTokenStorage, type MobileAction } from './mobile.js';

describe('Mobile Companion Queue & Secure Keystore Validation', () => {
  it('enqueues and deduplicates mobile offline actions correctly', () => {
    const a1: MobileAction = { idempotencyKey: 'key-1', actionType: 'approve', payload: {}, createdAt: '2026-12-06T00:00:00Z' };
    const a2: MobileAction = { idempotencyKey: 'key-2', actionType: 'submit', payload: {}, createdAt: '2026-12-06T00:01:00Z' };
    const a1Duplicate: MobileAction = { idempotencyKey: 'key-1', actionType: 'approve', payload: {}, createdAt: '2026-12-06T00:02:00Z' };

    let q = enqueueMobileAction([], a1);
    q = enqueueMobileAction(q, a2);
    q = enqueueMobileAction(q, a1Duplicate);

    expect(q.length).toBe(3);
    const deduped = deduplicateMobileQueue(q);
    expect(deduped.length).toBe(2);
    expect(deduped[0]?.idempotencyKey).toBe('key-1');
    expect(deduped[1]?.idempotencyKey).toBe('key-2');
  });

  it('validates token storage backends securely', () => {
    expect(validateMobileTokenStorage({ storageBackend: 'ios_keychain' }).ok).toBe(true);
    expect(validateMobileTokenStorage({ storageBackend: 'android_keystore' }).ok).toBe(true);
    expect(validateMobileTokenStorage({ storageBackend: 'web_memory' }).ok).toBe(true);

    expect(validateMobileTokenStorage({ storageBackend: 'localStorage' }).code).toBe('MOBILE_INSECURE_TOKEN_STORAGE');
    expect(validateMobileTokenStorage({ storageBackend: 'plaintext' }).code).toBe('MOBILE_INSECURE_TOKEN_STORAGE');
    expect(validateMobileTokenStorage({ storageBackend: 'ios_keychain', tokenLiteral: 'ey12345' }).code).toBe('MOBILE_INSECURE_TOKEN_STORAGE');
  });
});
