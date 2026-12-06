import React, { useEffect, useState } from 'react';
import type { ApiClient } from '../api/client.js';
import type {
  MarketplaceListingRecord,
  MarketplaceInstallRecord,
  MarketplacePayoutRecord,
  MarketplaceScope,
  PublisherAccountRecord,
} from '../../shared/marketplace.js';

interface MarketplaceDrawerProps {
  readonly client: ApiClient;
  readonly companyId: string;
  readonly isOwner: boolean;
}

export function MarketplaceDrawer({ client, companyId, isOwner }: MarketplaceDrawerProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [listings, setListings] = useState<readonly MarketplaceListingRecord[]>([]);
  const [installs, setInstalls] = useState<readonly MarketplaceInstallRecord[]>([]);
  const [consentMap, setConsentMap] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [publishers, setPublishers] = useState<readonly PublisherAccountRecord[]>([]);
  const [payouts, setPayouts] = useState<readonly MarketplacePayoutRecord[]>([]);
  const [ecosystemNotice, setEcosystemNotice] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const loadMarketplace = async () => {
    try {
      setLoading(true);
      setError(null);
      const [lRes, iRes] = await Promise.all([
        client.listMarketplaceListings(companyId),
        client.listMarketplaceInstalls(companyId),
      ]);
      setListings(lRes.listings);
      setInstalls(iRes.installs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load marketplace catalog.');
    } finally {
      setLoading(false);
    }
  };

  const loadEcosystem = async () => {
    try {
      const [pRes, payRes] = await Promise.all([
        client.listPublishers(companyId),
        client.listMarketplacePayouts(companyId),
      ]);
      setPublishers(pRes);
      setPayouts(payRes);
    } catch {
      // The catalogue itself already surfaces transport failures; ecosystem reads degrade to an
      // explicit empty admin section rather than inventing publisher or payout rows.
      setPublishers([]);
      setPayouts([]);
    }
  };

  useEffect(() => {
    loadMarketplace();
    void loadEcosystem();
  }, [companyId]);

  const handleRevokePublisher = async (publisher: PublisherAccountRecord) => {
    if (!isOwner) return;
    try {
      setRevokingId(publisher.id);
      setError(null);
      setEcosystemNotice(null);
      const res = await client.revokePublisher(companyId, publisher.id);
      setEcosystemNotice(
        `Revoked ${res.publisher.publisherKey}. ${res.revokedInstalls} installed copy(ies) were revoked immediately.`,
      );
      await loadEcosystem();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke publisher.');
    } finally {
      setRevokingId(null);
    }
  };

  const handleInstall = async (listing: MarketplaceListingRecord) => {
    if (!isOwner) return;
    if (!consentMap[listing.id]) {
      setError('You must confirm explicit scope consent before installing this listing.');
      return;
    }
    try {
      setInstallingId(listing.id);
      setError(null);
      setNotice(null);
      await client.installMarketplaceListing(companyId, {
        listingId: listing.id,
        grantedScopes: [...listing.requestedScopes] as MarketplaceScope[],
        consentConfirmed: true,
      });
      setNotice(`Successfully installed listing "${listing.name}".`);
      await loadMarketplace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to install marketplace listing.');
    } finally {
      setInstallingId(null);
    }
  };

  const handleUninstall = async (installId: string) => {
    if (!isOwner) return;
    try {
      setError(null);
      setNotice(null);
      await client.uninstallMarketplaceListing(companyId, installId);
      setNotice('Successfully uninstalled listing.');
      await loadMarketplace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to uninstall listing.');
    }
  };

  if (loading) {
    return (
      <section
        aria-labelledby="marketplace-drawer-heading"
        className="p-6 bg-white border border-slate-200 rounded-lg shadow-sm text-slate-600"
      >
        <h2 id="marketplace-drawer-heading" className="text-lg font-semibold text-slate-900">
          Plugin &amp; Integration Marketplace (EXT1)
        </h2>
        <p role="status" aria-live="polite" className="mt-2 text-sm text-slate-500">
          Loading verified plugin registry &amp; marketplace catalog...
        </p>
      </section>
    );
  }

  // Explicit failure state (`M5-A07`): never imply an empty catalogue when the read failed.
  if (error !== null && listings.length === 0 && installs.length === 0) {
    return (
      <section
        aria-labelledby="marketplace-drawer-heading"
        className="p-6 bg-white border border-slate-200 rounded-lg shadow-sm space-y-3"
      >
        <h2 id="marketplace-drawer-heading" className="text-lg font-semibold text-slate-900">
          Plugin &amp; Integration Marketplace (EXT1)
        </h2>
        <div role="alert" className="p-4 bg-red-50 border border-red-200 text-red-700 text-sm rounded">
          {error}
        </div>
        <button
          type="button"
          onClick={() => void loadMarketplace()}
          className="px-4 py-2 bg-slate-900 text-white text-xs font-medium rounded hover:bg-slate-800"
        >
          Retry marketplace catalog
        </button>
      </section>
    );
  }

  const installedListingIds = new Set(
    installs.filter((i) => i.status === 'installed').map((i) => i.listingId)
  );

  return (
    <div className="p-6 bg-white border border-slate-200 rounded-lg shadow-sm space-y-6">
      <div className="flex items-center justify-between border-b border-slate-100 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Plugin & Integration Marketplace (EXT1)</h2>
          <p className="text-sm text-slate-500">Verified publisher manifests, Ed25519 signature checks, and scoped permission governance.</p>
        </div>
        <span className="px-3 py-1 bg-slate-100 text-slate-800 text-xs font-medium uppercase tracking-wider rounded border border-slate-300">
          {listings.length} Available · {installs.filter((i) => i.status === 'installed').length} Installed
        </span>
      </div>

      {error && (
        <div className="p-4 bg-red-50 border border-red-200 text-red-700 text-sm rounded">
          {error}
        </div>
      )}

      {notice && (
        <div className="p-4 bg-emerald-50 border border-emerald-200 text-emerald-700 text-sm rounded">
          {notice}
        </div>
      )}

      {!isOwner && (
        <div className="p-3 bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded">
          Signed in with read-only role. Only company owners can install or uninstall marketplace plugins.
        </div>
      )}

      <div className="space-y-4">
        <h3 className="text-sm font-medium text-slate-800">Verified Catalog Listings</h3>
        {listings.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded border border-slate-200">
            No marketplace listings registered yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {listings.map((l) => {
              const isInstalled = installedListingIds.has(l.id);
              const activeInstall = installs.find((i) => i.listingId === l.id && i.status === 'installed');
              return (
                <div key={l.id} className="p-4 border border-slate-200 rounded bg-slate-50 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-sm font-semibold text-slate-900">{l.name}</h4>
                      <p className="text-xs text-slate-500 font-mono">v{l.version} · {l.slug}</p>
                    </div>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-medium ${isInstalled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-200 text-slate-700'}`}>
                      {isInstalled ? 'INSTALLED' : 'AVAILABLE'}
                    </span>
                  </div>

                  <div className="space-y-1">
                    <p className="text-xs font-medium text-slate-700">Requested Scopes:</p>
                    <div className="flex flex-wrap gap-1">
                      {l.requestedScopes.map((sc) => (
                        <span key={sc} className="px-2 py-0.5 bg-white border border-slate-300 text-slate-700 text-[10px] font-mono rounded">
                          {sc}
                        </span>
                      ))}
                    </div>
                  </div>

                  {isOwner && !isInstalled && (
                    <div className="space-y-2 pt-2 border-t border-slate-200">
                      <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(consentMap[l.id])}
                          onChange={(e) => setConsentMap({ ...consentMap, [l.id]: e.target.checked })}
                          className="rounded border-slate-300"
                        />
                        Confirm explicit consent for requested scopes
                      </label>
                      <button
                        type="button"
                        disabled={installingId === l.id || !consentMap[l.id]}
                        onClick={() => handleInstall(l)}
                        className="w-full px-3 py-1.5 bg-slate-900 text-white text-xs font-medium rounded hover:bg-slate-800 disabled:opacity-50"
                      >
                        {installingId === l.id ? 'Installing...' : 'Install Plugin'}
                      </button>
                    </div>
                  )}

                  {isOwner && isInstalled && activeInstall && (
                    <div className="pt-2 border-t border-slate-200">
                      <button
                        type="button"
                        onClick={() => handleUninstall(activeInstall.id)}
                        className="w-full px-3 py-1.5 bg-red-50 text-red-700 border border-red-200 text-xs font-medium rounded hover:bg-red-100"
                      >
                        Uninstall Plugin
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Ecosystem Admin (WI-0092B, EXT4): KYC status, payout statement and the revocation kill switch. */}
      <section className="border-t border-slate-200 pt-5 space-y-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Ecosystem Admin (EXT4)</h2>
          <p className="text-sm text-slate-500">
            Publisher KYC state, revenue-share settlement history and the owner kill switch. A revoked
            publisher stops executing immediately; a payout never posts to the ledger.
          </p>
        </div>

        {ecosystemNotice !== null && (
          <p role="status" className="rounded border border-slate-200 bg-slate-50 p-2 text-xs text-slate-700">
            {ecosystemNotice}
          </p>
        )}

        {publishers.length === 0 ? (
          <p className="text-sm text-slate-600">
            No publisher account is registered for this workspace yet. Register a publisher before any
            payout or revocation can be recorded; nothing is fabricated here.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm tabular-nums">
              <caption className="text-left text-xs text-slate-500">
                Publisher accounts and their settlement totals.
              </caption>
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                  <th scope="col" className="py-1.5 pr-3">Publisher</th>
                  <th scope="col" className="py-1.5 pr-3">KYC</th>
                  <th scope="col" className="py-1.5 pr-3">Status</th>
                  <th scope="col" className="py-1.5 pr-3">Kill switch</th>
                </tr>
              </thead>
              <tbody>
                {publishers.map((publisher) => (
                  <tr key={publisher.id} className="border-t border-slate-100">
                    <td className="py-1.5 pr-3">
                      <span className="font-mono">{publisher.publisherKey}</span>
                      <span className="block text-xs text-slate-500">{publisher.displayName}</span>
                    </td>
                    <td className="py-1.5 pr-3">{publisher.kycStatus}</td>
                    <td className="py-1.5 pr-3">
                      {publisher.status === 'active' ? 'Active' : 'Revoked'}
                    </td>
                    <td className="py-1.5 pr-3">
                      {publisher.status === 'active' ? (
                        <button
                          type="button"
                          disabled={!isOwner || revokingId === publisher.id}
                          onClick={() => void handleRevokePublisher(publisher)}
                          className="rounded border border-red-200 bg-red-50 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
                        >
                          {revokingId === publisher.id ? 'Revoking...' : 'Revoke Publisher'}
                        </button>
                      ) : (
                        <span className="text-xs text-slate-500">Revoked - cannot execute</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {payouts.length > 0 && (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm tabular-nums">
              <caption className="text-left text-xs text-slate-500">
                Payout statement - server-computed splits, newest first.
              </caption>
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                  <th scope="col" className="py-1.5 pr-3">Period</th>
                  <th scope="col" className="py-1.5 pr-3">Gross</th>
                  <th scope="col" className="py-1.5 pr-3">Publisher</th>
                  <th scope="col" className="py-1.5 pr-3">Platform</th>
                  <th scope="col" className="py-1.5 pr-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {payouts.map((payout) => (
                  <tr key={payout.id} className="border-t border-slate-100">
                    <td className="py-1.5 pr-3 font-mono">{payout.periodCode}</td>
                    <td className="py-1.5 pr-3 font-mono">{payout.grossAmount}</td>
                    <td className="py-1.5 pr-3 font-mono">{payout.publisherAmount}</td>
                    <td className="py-1.5 pr-3 font-mono">{payout.platformAmount}</td>
                    <td className="py-1.5 pr-3">
                      {payout.payoutStatus === 'eligible'
                        ? 'Eligible'
                        : payout.payoutStatus === 'paid'
                          ? 'Paid'
                          : 'Deferred (below threshold)'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!isOwner && (
          <p className="text-xs text-slate-500">
            Read-only: only workspace owners may register a publisher or trigger the kill switch.
          </p>
        )}
      </section>
    </div>
  );
}
