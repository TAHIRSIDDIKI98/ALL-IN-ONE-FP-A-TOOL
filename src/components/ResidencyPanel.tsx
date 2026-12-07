import React, { useEffect, useState } from 'react';
import type { ApiClient } from '../api/client.js';
import type { ResidencyPolicyEvent, DataRegion } from '../../shared/residency.js';

interface ResidencyPanelProps {
  readonly client: ApiClient;
  readonly companyId: string;
  readonly isOwner: boolean;
}

export function ResidencyPanel({ client, companyId, isOwner }: ResidencyPanelProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dataRegion, setDataRegion] = useState<string>('us');
  const [events, setEvents] = useState<readonly ResidencyPolicyEvent[]>([]);
  const [targetRegion, setTargetRegion] = useState<DataRegion>('us');
  const [overrideReason, setOverrideReason] = useState<string>('');
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadResidency = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await client.getDataResidency(companyId);
      setDataRegion(res.dataRegion);
      setEvents(res.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load residency overview.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadResidency();
  }, [companyId]);

  const handleEgressCheck = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner) return;
    try {
      setChecking(true);
      setError(null);
      setNotice(null);
      const res = await client.checkResidencyEgress(companyId, {
        targetRegion,
        ...(overrideReason.trim().length > 0 ? { explicitOverrideReason: overrideReason.trim() } : {}),
      });
      setNotice(`Egress check evaluated successfully. Allowed: ${res.evaluation.allowed ? 'YES' : 'NO'}`);
      setOverrideReason('');
      await loadResidency();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Residency egress check failed or was blocked.');
    } finally {
      setChecking(false);
    }
  };

  if (loading) {
    return (
      <section
        aria-labelledby="residency-panel-heading"
        className="p-6 bg-white border border-slate-200 rounded-lg shadow-sm text-slate-600"
      >
        <h2 id="residency-panel-heading" className="text-lg font-semibold text-slate-900">
          Data Residency &amp; Sovereignty
        </h2>
        <p role="status" aria-live="polite" className="mt-2 text-sm text-slate-500">
          Loading data residency policy &amp; audit log...
        </p>
      </section>
    );
  }

  // Explicit failure state (`M5-A07`): never render a half-populated regional verdict.
  if (error !== null && events.length === 0) {
    return (
      <section
        aria-labelledby="residency-panel-heading"
        className="p-6 bg-white border border-slate-200 rounded-lg shadow-sm space-y-3"
      >
        <h2 id="residency-panel-heading" className="text-lg font-semibold text-slate-900">
          Data Residency &amp; Sovereignty
        </h2>
        <div role="alert" className="p-4 bg-red-50 border border-red-200 text-red-700 text-sm rounded">
          {error}
        </div>
        <button
          type="button"
          onClick={() => void loadResidency()}
          className="px-4 py-2 bg-slate-900 text-white text-xs font-medium rounded hover:bg-slate-800"
        >
          Retry residency overview
        </button>
      </section>
    );
  }

  return (
    <div className="p-6 bg-white border border-slate-200 rounded-lg shadow-sm space-y-6">
      <div className="flex items-center justify-between border-b border-slate-100 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Data Residency & Sovereignty</h2>
          <p className="text-sm text-slate-500">Pinned tenant region, immutable residency policy, and egress auditing.</p>
        </div>
        <div className="flex items-center gap-2">
          <span className="px-3 py-1 bg-slate-100 text-slate-800 text-xs font-medium uppercase tracking-wider rounded border border-slate-300">
            Pinned Region: {dataRegion.toUpperCase()}
          </span>
        </div>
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

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="p-4 border border-slate-200 rounded bg-slate-50 space-y-3">
          <h3 className="text-sm font-medium text-slate-800">Residency Immutability (GEO1)</h3>
          <p className="text-xs text-slate-500 leading-relaxed">
            Company data residency region is locked at creation to comply with sovereign audit standards (GDPR/CCPA/EU-US DPF). Post-creation changes are strictly rejected with 409 REGION_IMMUTABLE.
          </p>
        </div>

        {isOwner && (
          <form onSubmit={handleEgressCheck} className="p-4 border border-slate-200 rounded bg-slate-50 space-y-3">
            <h3 className="text-sm font-medium text-slate-800">Simulate Egress Check (GEO2)</h3>
            <div>
              <label htmlFor="residency-target-region" className="block text-xs font-medium text-slate-700 mb-1">Target Region</label>
              <select
                id="residency-target-region"
                value={targetRegion}
                onChange={(e) => setTargetRegion(e.target.value as DataRegion)}
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs bg-white"
              >
                <option value="us">United States (US)</option>
                <option value="eu">European Union (EU)</option>
                <option value="ap">Asia-Pacific (AP)</option>
              </select>
            </div>
            <div>
              <label htmlFor="residency-override-reason" className="block text-xs font-medium text-slate-700 mb-1">Explicit Override Reason (Optional)</label>
              <input
                id="residency-override-reason"
                type="text"
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="e.g. Audit exception #4482"
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs bg-white"
              />
            </div>
            <button
              type="submit"
              disabled={checking}
              className="px-4 py-2 bg-slate-900 text-white text-xs font-medium rounded hover:bg-slate-800 disabled:opacity-50"
            >
              Evaluate Egress Policy
            </button>
          </form>
        )}
      </div>

      <div className="space-y-3 pt-4 border-t border-slate-100">
        <h3 className="text-sm font-medium text-slate-800">Residency Audit Trail ({events.length} events)</h3>
        {events.length === 0 ? (
          <div className="p-4 text-center text-xs text-slate-500 bg-slate-50 rounded border border-slate-200">
            No residency policy events recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto rounded border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 text-left font-medium text-slate-700">
                <tr>
                  <th className="px-3 py-2">Kind</th>
                  <th className="px-3 py-2">Source</th>
                  <th className="px-3 py-2">Target</th>
                  <th className="px-3 py-2">Allowed</th>
                  <th className="px-3 py-2">Reason</th>
                  <th className="px-3 py-2">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {events.map((ev) => (
                  <tr key={ev.id}>
                    <td className="px-3 py-2 font-mono">{ev.eventKind}</td>
                    <td className="px-3 py-2 uppercase">{ev.sourceRegion}</td>
                    <td className="px-3 py-2 uppercase">{ev.targetRegion}</td>
                    <td className="px-3 py-2">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-medium ${ev.allowed ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>
                        {ev.allowed ? 'ALLOWED' : 'BLOCKED'}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-slate-600">{ev.reason}</td>
                    <td className="px-3 py-2 font-mono text-slate-500">{new Date(ev.createdAt).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
