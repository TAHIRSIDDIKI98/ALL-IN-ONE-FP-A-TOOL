import React, { useEffect, useState, useTransition } from 'react';
import type { ApiClient } from '../api/client.js';
import type { SsoProviderRecord } from '../../shared/sso.js';

interface SsoConfigPanelProps {
  readonly companyId: string;
  readonly client: ApiClient;
  readonly isOwner: boolean;
}

export const SsoConfigPanel: React.FC<SsoConfigPanelProps> = ({
  companyId,
  client,
  isOwner,
}) => {
  const [config, setConfig] = useState<SsoProviderRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  // Form state
  const [protocol, setProtocol] = useState<'saml' | 'oidc'>('saml');
  const [issuerUrl, setIssuerUrl] = useState('');
  const [allowedDomainsInput, setAllowedDomainsInput] = useState('');
  const [certificateFingerprint, setCertificateFingerprint] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [enforced, setEnforced] = useState(false);

  const loadConfig = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await client.getSsoConfig(companyId);
      setConfig(data);
      if (data) {
        setProtocol(data.protocol);
        setIssuerUrl(data.issuerUrl);
        setAllowedDomainsInput(data.allowedDomains.join(', '));
        setCertificateFingerprint(data.certificateFingerprint);
        setClientId(data.clientId);
        setEnforced(data.enforced);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load SSO configuration.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadConfig();
  }, [companyId]);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const allowedDomains = allowedDomainsInput
      .split(',')
      .map((d) => d.trim())
      .filter((d) => d.length > 0);

    if (allowedDomains.length === 0) {
      setErrorMsg('At least one allowed email domain is required.');
      return;
    }

    const trimmedSecret = clientSecret.trim();
    if (config === null && trimmedSecret.length === 0) {
      setErrorMsg('Client secret is required for initial SSO configuration.');
      return;
    }

    startTransition(async () => {
      try {
        const updated = await client.upsertSsoConfig(companyId, {
          protocol,
          issuerUrl: issuerUrl.trim(),
          allowedDomains,
          certificateFingerprint: certificateFingerprint.trim(),
          clientId: clientId.trim(),
          ...(trimmedSecret.length > 0 ? { clientSecret: trimmedSecret } : {}),
          enforced,
        });
        setConfig(updated);
        setClientSecret(''); // Clear write-only secret immediately SEC4
        setSuccessMsg('Enterprise SSO configuration saved successfully.');
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to save SSO configuration.');
      }
    });
  };

  if (loading) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-slate-900">Enterprise SSO (SAML / OIDC)</h2>
        <p className="mt-2 text-sm text-slate-600">Loading SSO settings...</p>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">Enterprise SSO (SAML / OIDC)</h2>
        <p className="mt-1 text-sm text-slate-600">
          Configure Identity Provider integration, allowed email domains, and enforcement (§8.6).
        </p>
      </div>

      {errorMsg && (
        <div className="rounded border border-red-300 bg-red-50 p-3 text-xs text-red-800">
          {errorMsg}
        </div>
      )}

      {successMsg && (
        <div className="rounded border border-emerald-300 bg-emerald-50 p-3 text-xs text-emerald-800">
          {successMsg}
        </div>
      )}

      {!isOwner ? (
        <div className="rounded border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
          {config ? (
            <div className="space-y-1">
              <div><strong className="font-medium text-slate-900">Protocol:</strong> {config.protocol.toUpperCase()}</div>
              <div><strong className="font-medium text-slate-900">Issuer URL:</strong> {config.issuerUrl}</div>
              <div><strong className="font-medium text-slate-900">Allowed Domains:</strong> {config.allowedDomains.join(', ')}</div>
              <div><strong className="font-medium text-slate-900">Enforced:</strong> {config.enforced ? 'Yes' : 'No'}</div>
            </div>
          ) : (
            <span>Enterprise SSO is not configured for this company.</span>
          )}
        </div>
      ) : (
        <form onSubmit={handleSave} className="space-y-4 rounded border border-slate-200 bg-slate-50 p-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="sso-config-protocol" className="block text-xs font-medium text-slate-700">Protocol</label>
              <select
                id="sso-config-protocol"
                value={protocol}
                onChange={(e) => setProtocol(e.target.value as 'saml' | 'oidc')}
                className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
              >
                <option value="saml">SAML 2.0</option>
                <option value="oidc">OpenID Connect (OIDC)</option>
              </select>
            </div>
            <div>
              <label htmlFor="sso-config-issuer-url" className="block text-xs font-medium text-slate-700">Issuer URL (https://)</label>
              <input
                id="sso-config-issuer-url"
                type="url"
                value={issuerUrl}
                onChange={(e) => setIssuerUrl(e.target.value)}
                placeholder="https://idp.company.com/sso"
                required
                className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="sso-config-allowed-domains" className="block text-xs font-medium text-slate-700">Allowed Domains (comma separated)</label>
              <input
                id="sso-config-allowed-domains"
                type="text"
                value={allowedDomainsInput}
                onChange={(e) => setAllowedDomainsInput(e.target.value)}
                placeholder="company.com, subsidiary.com"
                required
                className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
              />
            </div>
            <div>
              <label htmlFor="sso-config-cert-fingerprint" className="block text-xs font-medium text-slate-700">Certificate Fingerprint</label>
              <input
                id="sso-config-cert-fingerprint"
                type="text"
                value={certificateFingerprint}
                onChange={(e) => setCertificateFingerprint(e.target.value)}
                placeholder="AA:BB:CC:DD:EE:FF"
                required
                className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-xs font-mono"
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="sso-config-client-id" className="block text-xs font-medium text-slate-700">Client ID / Entity ID</label>
              <input
                id="sso-config-client-id"
                type="text"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder="urn:onefpa:client"
                required
                className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-xs font-mono"
              />
            </div>
            <div>
              <label htmlFor="sso-config-client-secret" className="block text-xs font-medium text-slate-700">Client Secret (Write-only)</label>
              <input
                id="sso-config-client-secret"
                type="password"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                required={config === null}
                placeholder={config ? 'Leave blank to preserve existing secret' : 'Enter client secret'}
                className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-xs font-mono"
              />
            </div>
          </div>

          <div className="flex items-center gap-2 pt-2">
            <input
              type="checkbox"
              id="enforced-sso"
              checked={enforced}
              onChange={(e) => setEnforced(e.target.checked)}
              className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
            />
            <label htmlFor="enforced-sso" className="text-xs font-medium text-slate-700">
              Enforce SSO (require IdP authentication for all tenant users)
            </label>
          </div>

          <div>
            <button
              type="submit"
              className="rounded bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              Save SSO Configuration
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
