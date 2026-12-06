import { useCallback, useEffect, useState, type ReactElement } from 'react';
import type { SpineRoutePath } from '../../shared/spine.js';
import {
  ApiClientError,
  createApiClient,
  type BiManifestDto,
} from '../api/client.js';
import { InlineEmptyState, InlineErrorState } from './StateFrame.js';

type PanelState = 'loading' | 'empty' | 'error' | 'populated';

interface PanelFailure {
  readonly code: string;
  readonly message: string;
}

export function BiServingPanel(props: {
  readonly companyId: string;
  readonly authToken: string;
  readonly onNavigate: (path: SpineRoutePath) => void;
  readonly initialState?: PanelState;
  readonly initialManifests?: readonly BiManifestDto[];
  readonly initialFailure?: PanelFailure | null;
}): ReactElement {
  const [state, setState] = useState<PanelState>(props.initialState ?? 'loading');
  const [manifests, setManifests] = useState<readonly BiManifestDto[]>(
    props.initialManifests ?? [],
  );
  const [failure, setFailure] = useState<PanelFailure | null>(props.initialFailure ?? null);

  const load = useCallback(async (): Promise<void> => {
    setState('loading');
    setFailure(null);
    try {
      const list = await createApiClient({
        getToken: () => props.authToken,
      }).listBiExportManifests(props.companyId);
      setManifests(list);
      setState(list.length === 0 ? 'empty' : 'populated');
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to load BI export manifests.';
      setFailure({ code: error instanceof ApiClientError ? error.code : 'INTERNAL_ERROR', message: msg });
      setState('error');
    }
  }, [props.authToken, props.companyId]);

  useEffect(() => {
    if (props.initialState !== undefined) return;
    void load();
  }, [load, props.initialState]);

  return (
    <section
      aria-labelledby="bi-serving-panel-heading"
      className="space-y-4 rounded border border-slate-200 bg-slate-50 p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="bi-serving-panel-heading" className="text-base font-semibold text-slate-900">
            BI Serving Star Schema &amp; Read-Only Data Warehouse Exports (PowerBI · Tableau · Looker)
          </h2>
          <p className="text-xs text-slate-600">
            Access read-only analytical views (`dim_account`, `dim_period`, `dim_entity`, `fact_gl_actuals`, `fact_plan`) via API v1 with `read:bi-exports` scope. All write operations (`POST`/`PUT`/`PATCH`/`DELETE`) are strictly prohibited (`BI_READONLY_VIOLATION`).
          </p>
        </div>
        <p className="font-mono text-xs tabular-nums text-slate-700">
          {manifests.length} recorded export manifests
        </p>
      </div>

      {state === 'loading' && (
        <div role="status" aria-live="polite" className="text-sm text-slate-600">
          Loading BI export manifests...
        </div>
      )}

      {state === 'error' && failure !== null && (
        <InlineErrorState code={failure.code} message={failure.message} onRetry={() => void load()} />
      )}

      {state === 'empty' && (
        <InlineEmptyState
          disclosure="No BI export manifests recorded yet. Query /v1/bi/exports/:dataset using a valid API key with read:bi-exports scope to generate certified star schema datasets."
          ctaLabel="Refresh Manifests"
          onAction={() => void load()}
        />
      )}

      {state === 'populated' && (
        <div className="overflow-x-auto rounded border border-slate-200 bg-white">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <caption className="sr-only">Recorded BI export manifests</caption>
            <thead className="bg-slate-50 text-left text-slate-600">
              <tr>
                <th className="px-3 py-2">Dataset</th>
                <th className="px-3 py-2 text-right">Row Count</th>
                <th className="px-3 py-2 text-right">Total Debit</th>
                <th className="px-3 py-2 text-right">Total Credit</th>
                <th className="px-3 py-2 font-mono">Payload SHA-256</th>
                <th className="px-3 py-2">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono">
              {manifests.map((m) => (
                <tr key={m.id}>
                  <td className="px-3 py-1.5 font-semibold text-slate-900">{m.datasetName}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{m.rowCount}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{m.totalDebit}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{m.totalCredit}</td>
                  <td className="px-3 py-1.5 text-slate-500">{m.payloadSha256.slice(0, 16)}…</td>
                  <td className="px-3 py-1.5 text-slate-600">{new Date(m.createdAt).toISOString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
