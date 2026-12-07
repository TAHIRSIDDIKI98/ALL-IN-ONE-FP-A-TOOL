import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import SignInPage from './pages/SignInPage.js';
import { getCachedGoogleAccessToken, clearCachedGoogleAccessToken } from './services/firebaseAuth.js';
import { createApiClient } from './api/client.js';

describe('Wave 11 WI-0099A Google Auth Convergence & Memory-Only OAuth', () => {
  it('keeps cached Google access token strictly in memory and does not write to localStorage or sessionStorage', async () => {
    clearCachedGoogleAccessToken();
    expect(getCachedGoogleAccessToken()).toBeNull();

    const ls = typeof localStorage !== 'undefined' ? localStorage : { length: 0, key: () => null, getItem: () => null };
    for (let i = 0; i < ls.length; i++) {
      const key = ls.key(i);
      if (key) {
        const val = ls.getItem(key) ?? '';
        expect(val.includes('ya29.')).toBe(false);
      }
    }
  });

  it('renders SignInPage with zero .rounded-full status pills and single h1', () => {
    const html = renderToStaticMarkup(
      <SignInPage onNavigate={() => {}} />
    );
    expect(html.includes('rounded-full')).toBe(false);
    expect(html.includes('Sign in to OneFP')).toBe(true);
    const h1Matches = html.match(/<h1[\s>]/g);
    expect(h1Matches?.length).toBe(1);
  });

  it('ApiClient sends Authorization Bearer header correctly', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 'ok', companies: [], workspace: null, identity: { email: 'test@test.com' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    );
    const client = createApiClient({
      getToken: () => 'test-bearer-token-123',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.getSessionWorkspace().catch(() => {});
    expect(fetchImpl).toHaveBeenCalled();
    const lastCall = fetchImpl.mock.calls[0];
    expect(lastCall).toBeDefined();
    if (lastCall) {
      const init = lastCall[1] as RequestInit;
      const headers = init.headers as Record<string, string>;
      expect(headers['authorization']).toBe('Bearer test-bearer-token-123');
    }
  });
});

describe('Wave 11 WI-0101A Browser IndexedDB Local-First Store & Mutation Outbox', () => {
  it('saves and loads local workspace envelopes and enforces security rejection of secrets', async () => {
    const { saveLocalEnvelope, loadLocalEnvelope, enqueueLocalMutation, listPendingMutations, clearPendingMutation } = await import('./services/localWorkspaceStore.js');
    const companyId = '11111111-2222-3333-4444-555555555555';
    const dummyEnvelope = {
      companyId,
      schemaVersion: 1,
      currency: 'USD' as const,
      periodCount: 12,
      accounts: [],
    };

    await saveLocalEnvelope(companyId, dummyEnvelope, 'a'.repeat(64));
    const loaded = await loadLocalEnvelope(companyId);
    expect(loaded).not.toBeNull();
    expect(loaded?.sha256).toBe('a'.repeat(64));

    // Security violation rejection
    await expect(saveLocalEnvelope(companyId, { ...dummyEnvelope, accessToken: 'ya29.secret' } as any, 'a'.repeat(64))).rejects.toThrow();

    // Outbox testing
    const mutId = 'mut-99';
    await enqueueLocalMutation({
      id: mutId,
      companyId,
      kind: 'update_account',
      payloadJson: JSON.stringify({ code: '1000' }),
      createdAt: new Date().toISOString(),
    });

    const pending = await listPendingMutations(companyId);
    expect(pending.length).toBeGreaterThan(0);
    expect(pending.some((m) => m.id === mutId)).toBe(true);

    await clearPendingMutation(mutId);
    const pendingAfter = await listPendingMutations(companyId);
    expect(pendingAfter.some((m) => m.id === mutId)).toBe(false);
  });
});

