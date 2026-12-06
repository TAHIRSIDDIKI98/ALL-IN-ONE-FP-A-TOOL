import React, { useEffect, useState } from 'react';
import type { ApiClient } from '../api/client.js';
import type { MarketplaceListingRecord, MarketplaceInstallRecord, MarketplaceScope } from '../../shared/marketplace.js';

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

  useEffect(() => {
    loadMarketplace();
  }, [companyId]);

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
      <div className="p-6 bg-white border border-slate-200 rounded-lg shadow-sm text-slate-600">
        Loading verified plugin registry & marketplace catalog...
      </div>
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
    </div>
  );
}
