import React, { useEffect, useState, type ReactElement } from 'react';
import type { ApiClient } from '../api/client.js';
import type {
  ApiKeyRecordDto,
  WebhookSubscriptionRecordDto,
} from '../../shared/publicApi.js';

interface ApiWebhooksPanelProps {
  readonly client: ApiClient;
  readonly companyId: string;
  readonly isOwner: boolean;
  readonly forcedState?: 'loading' | 'empty' | 'error';
  readonly initialKeys?: readonly ApiKeyRecordDto[];
  readonly initialWebhooks?: readonly WebhookSubscriptionRecordDto[];
  readonly initialFlags?: Readonly<Record<string, boolean>>;
}

export function ApiWebhooksPanel({
  client,
  companyId,
  isOwner,
  forcedState,
  initialKeys,
  initialWebhooks,
  initialFlags,
}: ApiWebhooksPanelProps): ReactElement {
  const hasInitial =
    initialKeys !== undefined || initialWebhooks !== undefined || initialFlags !== undefined;
  const [loading, setLoading] = useState(!hasInitial && forcedState === undefined);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [keys, setKeys] = useState<readonly ApiKeyRecordDto[]>(initialKeys ?? []);
  const [webhooks, setWebhooks] = useState<readonly WebhookSubscriptionRecordDto[]>(initialWebhooks ?? []);
  const [flags, setFlags] = useState<Readonly<Record<string, boolean>>>(initialFlags ?? {});

  const [newKeyName, setNewKeyName] = useState('');
  const [revealedRawToken, setRevealedRawToken] = useState<string | null>(null);

  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [pingReceipt, setPingReceipt] = useState<{ readonly webhookId: string; readonly signature: string } | null>(null);

  const [newFlagKey, setNewFlagKey] = useState('public-api-v1');
  const [submitting, setSubmitting] = useState(false);

  const loadDeveloperSurface = async (): Promise<void> => {
    try {
      setLoading(true);
      setError(null);
      const [keyList, webhookList, flagMap] = await Promise.all([
        client.listApiKeys(companyId),
        client.listWebhooks(companyId),
        client.listFeatureFlags(companyId),
      ]);
      setKeys(keyList);
      setWebhooks(webhookList);
      setFlags(flagMap);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load API keys, webhooks, and feature flags.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!hasInitial && forcedState === undefined) {
      void loadDeveloperSurface();
    }
  }, [companyId]);

  const handleCreateKey = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!isOwner || newKeyName.trim().length === 0) return;
    try {
      setSubmitting(true);
      setError(null);
      setNotice(null);
      const res = await client.createApiKey(companyId, {
        name: newKeyName.trim(),
        scopes: ['read:statements', 'read:trial_balance'],
      });
      setRevealedRawToken(res.rawToken);
      setNewKeyName('');
      setNotice('API key minted. Copy the token now; it is hashed server-side and cannot be retrieved again after dismissal.');
      await loadDeveloperSurface();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create API key.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevokeKey = async (keyId: string): Promise<void> => {
    if (!isOwner) return;
    try {
      setSubmitting(true);
      setError(null);
      await client.revokeApiKey(companyId, keyId);
      setNotice('API key revoked immediately.');
      await loadDeveloperSurface();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke API key.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateWebhook = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!isOwner || webhookUrl.trim().length === 0 || webhookSecret.trim().length < 8) return;
    try {
      setSubmitting(true);
      setError(null);
      await client.createWebhook(companyId, {
        url: webhookUrl.trim(),
        events: ['import.committed', 'period.closed'],
        secret: webhookSecret.trim(),
      });
      setWebhookUrl('');
      setWebhookSecret('');
      setNotice('Webhook subscription registered. Signing secret is stored write-only as a SHA-256 hash.');
      await loadDeveloperSurface();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register webhook subscription.');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePingWebhook = async (webhookId: string): Promise<void> => {
    if (!isOwner) return;
    try {
      setSubmitting(true);
      setError(null);
      const receipt = await client.pingWebhook(companyId, webhookId);
      setPingReceipt({ webhookId, signature: receipt.signature });
      setNotice(`Signed webhook test ping ${receipt.status}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send test ping.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleFlag = async (flagKey: string, nextEnabled: boolean): Promise<void> => {
    if (!isOwner || flagKey.trim().length === 0) return;
    try {
      setSubmitting(true);
      setError(null);
      await client.setFeatureFlag(companyId, { flagKey: flagKey.trim(), enabled: nextEnabled });
      setFlags((prev) => ({ ...prev, [flagKey.trim()]: nextEnabled }));
      setNotice(`Feature flag ${flagKey.trim()} set to ${nextEnabled ? 'enabled' : 'disabled'}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update feature flag.');
    } finally {
      setSubmitting(false);
    }
  };

  if (forcedState === 'loading' || loading) {
    return (
      <div role="status" className="rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-600 shadow-sm">
        Loading Public API keys, HMAC webhooks, and feature flags...
      </div>
    );
  }

  if (forcedState === 'error' || error !== null) {
    return (
      <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-6 space-y-3">
        <h2 className="text-base font-semibold text-red-900">Developer API &amp; Webhooks</h2>
        <p className="text-sm text-red-800">{error ?? 'Failed to load developer settings.'}</p>
        <button
          type="button"
          onClick={() => void loadDeveloperSurface()}
          className="rounded border border-red-300 bg-white px-3 py-1.5 text-xs font-medium text-red-800 hover:bg-red-100"
        >
          Retry failed action
        </button>
      </div>
    );
  }

  const flagEntries = Object.entries(flags);
  const isEmpty = forcedState === 'empty' || (keys.length === 0 && webhooks.length === 0 && flagEntries.length === 0);

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Public API v1, HMAC Webhooks &amp; Feature Flags</h2>
          <p className="text-sm text-slate-500">
            Manage show-once X-API-Key tokens, signed webhook endpoints, and tenant feature flags (§8.11).
          </p>
        </div>
        <span className="rounded border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-mono text-slate-700">
          OpenAPI 3.1 · /v1/*
        </span>
      </div>

      {notice && (
        <div className="rounded border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
          {notice}
        </div>
      )}

      {revealedRawToken && (
        <div className="rounded border border-amber-300 bg-amber-50 p-4 space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wide text-amber-900">
            Show-Once API Token (Copy Now — Never Readable Again)
          </div>
          <code className="block break-all rounded border border-amber-200 bg-white p-2 font-mono text-xs text-slate-900">
            {revealedRawToken}
          </code>
          <button
            type="button"
            onClick={() => setRevealedRawToken(null)}
            className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
          >
            Dismiss token
          </button>
        </div>
      )}

      {isEmpty && (
        <div className="rounded border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
          No API keys, webhook subscriptions, or tenant feature flags are configured yet.
        </div>
      )}

      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-slate-800">API Keys</h3>
        {keys.length > 0 && (
          <div className="overflow-x-auto rounded border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 text-left font-medium text-slate-700">
                <tr>
                  <th className="px-3 py-2">Name</th>
                  <th className="px-3 py-2">Prefix</th>
                  <th className="px-3 py-2">Scopes</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {keys.map((k) => (
                  <tr key={k.id}>
                    <td className="px-3 py-2 font-medium text-slate-900">{k.name}</td>
                    <td className="px-3 py-2 font-mono text-slate-700">{k.keyPrefix}…</td>
                    <td className="px-3 py-2 font-mono text-slate-600">{k.scopes.join(', ')}</td>
                    <td className="px-3 py-2">
                      <span className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-[11px] font-medium uppercase text-slate-800">
                        {k.revokedAt ? 'revoked' : 'active'}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right">
                      {isOwner && !k.revokedAt && (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handleRevokeKey(k.id)}
                          className="rounded border border-red-300 bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
                        >
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {isOwner && (
          <form onSubmit={handleCreateKey} className="flex flex-wrap items-end gap-3 rounded border border-slate-200 bg-slate-50 p-3">
            <div className="flex-1 min-w-[200px]">
              <label htmlFor="api-key-name" className="block text-xs font-medium text-slate-700">
                New API Key Label
              </label>
              <input
                id="api-key-name"
                type="text"
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                placeholder="BI Warehouse Export Key"
                required
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              Create API Key
            </button>
          </form>
        )}
      </div>

      <div className="space-y-3 border-t border-slate-100 pt-4">
        <h3 className="text-sm font-semibold text-slate-800">HMAC Webhook Subscriptions</h3>
        {webhooks.length > 0 && (
          <div className="overflow-x-auto rounded border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 text-left font-medium text-slate-700">
                <tr>
                  <th className="px-3 py-2">Target URL</th>
                  <th className="px-3 py-2">Events</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2 text-right">Test</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {webhooks.map((wh) => (
                  <tr key={wh.id}>
                    <td className="px-3 py-2 font-mono text-slate-800">{wh.url}</td>
                    <td className="px-3 py-2 font-mono text-slate-600">{wh.events.join(', ')}</td>
                    <td className="px-3 py-2">
                      <span className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-[11px] font-medium uppercase text-slate-800">
                        {wh.status}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right">
                      {isOwner && (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handlePingWebhook(wh.id)}
                          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                        >
                          Send Test Ping
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {pingReceipt && (
          <div className="rounded border border-slate-200 bg-slate-50 p-3 text-xs space-y-1">
            <div className="font-medium text-slate-800">Latest Signed Ping Receipt</div>
            <div className="font-mono text-[11px] break-all text-slate-600">{pingReceipt.signature}</div>
          </div>
        )}

        {isOwner && (
          <form onSubmit={handleCreateWebhook} className="grid gap-3 rounded border border-slate-200 bg-slate-50 p-3 sm:grid-cols-3">
            <div>
              <label htmlFor="webhook-url" className="block text-xs font-medium text-slate-700">
                HTTPS Webhook URL
              </label>
              <input
                id="webhook-url"
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://hooks.company.example/onefpa"
                required
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono"
              />
            </div>
            <div>
              <label htmlFor="webhook-secret" className="block text-xs font-medium text-slate-700">
                Signing Secret (min 8 chars, write-only)
              </label>
              <input
                id="webhook-secret"
                type="password"
                value={webhookSecret}
                onChange={(e) => setWebhookSecret(e.target.value)}
                placeholder="whsec_••••••••"
                required
                minLength={8}
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono"
              />
            </div>
            <div className="flex items-end">
              <button
                type="submit"
                disabled={submitting}
                className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                Register Webhook
              </button>
            </div>
          </form>
        )}
      </div>

      <div className="space-y-3 border-t border-slate-100 pt-4">
        <h3 className="text-sm font-semibold text-slate-800">Tenant Feature Flags (API4)</h3>
        {flagEntries.length > 0 && (
          <div className="overflow-x-auto rounded border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 text-left font-medium text-slate-700">
                <tr>
                  <th className="px-3 py-2">Flag Key</th>
                  <th className="px-3 py-2">State</th>
                  <th className="px-3 py-2 text-right">Toggle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {flagEntries.map(([flagKey, enabled]) => (
                  <tr key={flagKey}>
                    <td className="px-3 py-2 font-mono text-slate-800">{flagKey}</td>
                    <td className="px-3 py-2">
                      <span className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-[11px] font-medium uppercase text-slate-800">
                        {enabled ? 'enabled' : 'disabled'}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right">
                      {isOwner && (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handleToggleFlag(flagKey, !enabled)}
                          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                        >
                          {enabled ? 'Disable' : 'Enable'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {isOwner ? (
          <div className="flex flex-wrap items-end gap-3 rounded border border-slate-200 bg-slate-50 p-3">
            <div className="flex-1 min-w-[200px]">
              <label htmlFor="flag-key-input" className="block text-xs font-medium text-slate-700">
                Feature Flag Key
              </label>
              <input
                id="flag-key-input"
                type="text"
                value={newFlagKey}
                onChange={(e) => setNewFlagKey(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono"
              />
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleToggleFlag(newFlagKey, true)}
              className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              Enable Flag
            </button>
          </div>
        ) : (
          <p className="text-xs italic text-slate-500">
            API key minting, webhook configuration, and feature flag overrides are restricted to company owners.
          </p>
        )}
      </div>
    </section>
  );
}
