import React, { useEffect, useState } from 'react';
import type { ApiClient } from '../api/client.js';

import type { BenchmarkSeriesRecord, PartnerBenchmarkFeedRecord } from '../../shared/benchmarks.js';

interface BenchmarksPanelProps {
  readonly client: ApiClient;
  readonly companyId: string;
  readonly isOwner: boolean;
}

export function BenchmarksPanel({ client, companyId, isOwner }: BenchmarksPanelProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [series, setSeries] = useState<readonly BenchmarkSeriesRecord[]>([]);
  const [metricKey, setMetricKey] = useState('gross_margin_pct');
  const [vertical, setVertical] = useState('saas');
  const [samplesInput, setSamplesInput] = useState('78.00, 68.00, 82.00, 72.00, 75.00');
  const [publishing, setPublishing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [partnerFeeds, setPartnerFeeds] = useState<readonly PartnerBenchmarkFeedRecord[]>([]);

  const loadBenchmarks = async () => {
    try {
      setLoading(true);
      setError(null);
      const [res, partnerRes] = await Promise.all([
        client.listBenchmarks(companyId),
        // A licensed partner surface is additive; if it is absent the public surface still renders.
        client.listPartnerBenchmarkFeeds(companyId).catch(() => [] as readonly PartnerBenchmarkFeedRecord[]),
      ]);
      setSeries(res.series);
      setPartnerFeeds(partnerRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load benchmarks.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadBenchmarks();
  }, [companyId]);

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner) return;
    try {
      setPublishing(true);
      setError(null);
      setNotice(null);
      const samples = samplesInput.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
      const res = await client.publishBenchmarkCohort(companyId, {
        metricKey,
        vertical,
        samples,
        minCohortSize: 5,
      });
      if (res.result.status === 'suppressed') {
        setNotice(`Cohort suppressed due to k-anonymity rule (k=${res.result.cohortSize} < 5, INSUFFICIENT_COHORT_SIZE).`);
      } else {
        setNotice(`Cohort published successfully (k=${res.result.cohortSize}). Median: ${res.result.p50}`);
      }
      await loadBenchmarks();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish benchmark cohort.');
    } finally {
      setPublishing(false);
    }
  };

  if (loading) {
    return (
      <section
        aria-labelledby="benchmarks-panel-heading"
        className="p-6 bg-white border border-slate-200 rounded-lg shadow-sm text-slate-600"
      >
        <h2 id="benchmarks-panel-heading" className="text-lg font-semibold text-slate-900">
          Public Benchmarks v1 (k &ge; 5 Anonymity)
        </h2>
        <p role="status" aria-live="polite" className="mt-2 text-sm text-slate-500">
          Loading public benchmark series &amp; k-anonymity engine...
        </p>
      </section>
    );
  }

  // Explicit failure state (`M5-A07`): a failed read never degrades into an empty cohort table.
  if (error !== null && series.length === 0) {
    return (
      <section
        aria-labelledby="benchmarks-panel-heading"
        className="p-6 bg-white border border-slate-200 rounded-lg shadow-sm space-y-3"
      >
        <h2 id="benchmarks-panel-heading" className="text-lg font-semibold text-slate-900">
          Public Benchmarks v1 (k &ge; 5 Anonymity)
        </h2>
        <div role="alert" className="p-4 bg-red-50 border border-red-200 text-red-700 text-sm rounded">
          {error}
        </div>
        <button
          type="button"
          onClick={() => void loadBenchmarks()}
          className="px-4 py-2 bg-slate-900 text-white text-xs font-medium rounded hover:bg-slate-800"
        >
          Retry benchmark series
        </button>
      </section>
    );
  }

  return (
    <div className="p-6 bg-white border border-slate-200 rounded-lg shadow-sm space-y-6">
      <div className="flex items-center justify-between border-b border-slate-100 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Public Benchmarks v1 (k &ge; 5 Anonymity)</h2>
          <p className="text-sm text-slate-500">Peer benchmarking with strict privacy guarantees and honest cohort suppression.</p>
        </div>
        <span className="px-3 py-1 bg-slate-100 text-slate-800 text-xs font-medium uppercase tracking-wider rounded border border-slate-300">
          {series.length} Series Stored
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

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="p-4 border border-slate-200 rounded bg-slate-50 space-y-3">
          <h3 className="text-sm font-medium text-slate-800">k-Anonymity Engine (VERT2)</h3>
          <p className="text-xs text-slate-500 leading-relaxed">
            Cohorts with fewer than 5 samples are strictly suppressed with errorCode INSUFFICIENT_COHORT_SIZE. Percentiles are computed via linear interpolation on sorted Decimal samples.
          </p>
        </div>

        {isOwner && (
          <form onSubmit={handlePublish} className="p-4 border border-slate-200 rounded bg-slate-50 space-y-3">
            <h3 className="text-sm font-medium text-slate-800">Publish Cohort Sample</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="benchmarks-vertical" className="block text-xs font-medium text-slate-700 mb-1">Vertical</label>
                <input
                  id="benchmarks-vertical"
                  type="text"
                  value={vertical}
                  onChange={(e) => setVertical(e.target.value)}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs bg-white"
                  required
                />
              </div>
              <div>
                <label htmlFor="benchmarks-metric-key" className="block text-xs font-medium text-slate-700 mb-1">Metric Key</label>
                <input
                  id="benchmarks-metric-key"
                  type="text"
                  value={metricKey}
                  onChange={(e) => setMetricKey(e.target.value)}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs bg-white"
                  required
                />
              </div>
            </div>
            <div>
              <label htmlFor="benchmarks-samples" className="block text-xs font-medium text-slate-700 mb-1">Samples (comma separated)</label>
              <input
                id="benchmarks-samples"
                type="text"
                value={samplesInput}
                onChange={(e) => setSamplesInput(e.target.value)}
                placeholder="78.00, 68.00, 82.00, 72.00, 75.00"
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs bg-white font-mono"
                required
              />
            </div>
            <button
              type="submit"
              disabled={publishing}
              className="px-4 py-2 bg-slate-900 text-white text-xs font-medium rounded hover:bg-slate-800 disabled:opacity-50"
            >
              Compute & Publish Cohort
            </button>
          </form>
        )}
      </div>

      <div className="space-y-3 pt-4 border-t border-slate-100">
        <h3 className="text-sm font-medium text-slate-800">Stored Benchmark Series</h3>
        {series.length === 0 ? (
          <div className="p-4 text-center text-xs text-slate-500 bg-slate-50 rounded border border-slate-200">
            No benchmark series published yet.
          </div>
        ) : (
          <div className="overflow-x-auto rounded border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 text-left font-medium text-slate-700">
                <tr>
                  <th className="px-3 py-2">Vertical</th>
                  <th className="px-3 py-2">Metric</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Cohort Size (k)</th>
                  <th className="px-3 py-2">P25</th>
                  <th className="px-3 py-2">P50 (Median)</th>
                  <th className="px-3 py-2">P75</th>
                  <th className="px-3 py-2">Mean</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {series.map((s) => (
                  <tr key={s.id}>
                    <td className="px-3 py-2 font-medium text-slate-900">{s.vertical}</td>
                    <td className="px-3 py-2 font-mono text-slate-700">{s.metricKey}</td>
                    <td className="px-3 py-2">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-medium ${s.status === 'published' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                        {s.status.toUpperCase()}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-mono tabular-nums">{s.cohortSize}</td>
                    <td className="px-3 py-2 font-mono tabular-nums">{s.p25 !== null ? s.p25 : '—'}</td>
                    <td className="px-3 py-2 font-mono tabular-nums font-semibold">{s.p50 !== null ? s.p50 : '—'}</td>
                    <td className="px-3 py-2 font-mono tabular-nums">{s.p75 !== null ? s.p75 : '—'}</td>
                    <td className="px-3 py-2 font-mono tabular-nums">{s.meanValue !== null ? s.meanValue : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Licensed Partner Benchmarks (WI-0093B, VERT3): mandatory attribution beside the v1 cohorts. */}
      <div className="bg-white border border-slate-200 rounded-lg shadow-sm p-5 space-y-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Licensed Partner Benchmarks (VERT3)</h2>
          <p className="text-sm text-slate-500">
            Partner-licensed percentile bands, shown beside the k-anonymous public cohorts and never
            mixed into them. Every row names its partner, license and vintage.
          </p>
        </div>

        {partnerFeeds.length === 0 ? (
          <p className="text-sm text-slate-600">
            No licensed partner feed has been ingested for this workspace yet. Public cohorts above are
            unaffected; nothing is fabricated here.
          </p>
        ) : (
          partnerFeeds.map((feed) => (
            <div key={feed.id} className="space-y-2 border-t border-slate-100 pt-3">
              <p className="text-xs text-slate-600">
                Partner <span className="font-medium text-slate-900">{feed.partnerName}</span> · License{' '}
                <span className="font-mono">{feed.licenseId}</span> · Vintage{' '}
                <span className="font-mono">{feed.vintage}</span> · Vertical{' '}
                <span className="font-mono">{feed.vertical}</span> ·{' '}
                {feed.status === 'active' ? 'Active license' : 'Quarantined'}
              </p>
              <div className="overflow-x-auto">
                <table className="min-w-full text-sm tabular-nums">
                  <caption className="text-left text-xs text-slate-500">
                    Licensed percentile bands for {feed.partnerName} ({feed.vintage}).
                  </caption>
                  <thead>
                    <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                      <th scope="col" className="px-3 py-2">Metric</th>
                      <th scope="col" className="px-3 py-2">P25</th>
                      <th scope="col" className="px-3 py-2">P50 (Median)</th>
                      <th scope="col" className="px-3 py-2">P75</th>
                      <th scope="col" className="px-3 py-2">Cohort</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {feed.points.map((point) => (
                      <tr key={`${feed.id}-${point.metricKey}`}>
                        <td className="px-3 py-2 font-mono text-slate-700">{point.metricKey}</td>
                        <td className="px-3 py-2 font-mono">{point.p25}</td>
                        <td className="px-3 py-2 font-mono font-semibold">{point.p50}</td>
                        <td className="px-3 py-2 font-mono">{point.p75}</td>
                        <td className="px-3 py-2 font-mono tabular-nums">{point.cohortSize}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
