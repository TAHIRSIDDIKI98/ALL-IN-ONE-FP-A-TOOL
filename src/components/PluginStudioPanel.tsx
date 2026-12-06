import { useCallback, useEffect, useState, type ReactElement } from 'react';
import type { ApiClient } from '../api/client.js';
import type { MarketplaceListingRecord } from '../../shared/marketplace.js';
import type { PluginRunRecord } from '../../shared/plugins.js';

type PanelState = 'loading' | 'empty' | 'error' | 'populated';

interface PluginStudioPanelProps {
  readonly client: ApiClient;
  readonly companyId: string | null;
  readonly isOwner: boolean;
}

/**
 * Plugin studio — deterministic dry-run evaluation and fuel meter (`WI-0090B`, `EXT1`–`EXT2`).
 *
 * The panel is mounted inside the existing Model Grid planning view (`DEC-015`), so the seven-screen
 * spine is unchanged. Two invariants are structural here:
 *
 * 1. **Dry run only.** Every run the panel lists is a proposal; nothing is posted to `gl_line` or
 *    `plan_line`, and the UI says so next to the output.
 * 2. **No client arithmetic.** `fuelUsed` / `fuelLimit` and every program output are server-issued
 *    integers/decimal strings, rendered verbatim (`TASTE2`). No `.rounded-full` pills (`TASTE1`),
 *    no second `<h1>` (`U1`).
 */
export function PluginStudioPanel({ client, companyId, isOwner }: PluginStudioPanelProps): ReactElement {
  const [state, setState] = useState<PanelState>('loading');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [listings, setListings] = useState<readonly MarketplaceListingRecord[]>([]);
  const [runs, setRuns] = useState<readonly PluginRunRecord[]>([]);
  const [selectedListingId, setSelectedListingId] = useState<string>('');
  const [running, setRunning] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    if (companyId === null) {
      setState('empty');
      return;
    }
    setState('loading');
    setErrorMessage(null);
    try {
      const [listingRes, runRes] = await Promise.all([
        client.listMarketplaceListings(companyId),
        client.listPluginRuns(companyId),
      ]);
      setListings(listingRes.listings);
      setRuns(runRes);
      setSelectedListingId((current) =>
        current !== '' ? current : (listingRes.listings.find((l) => l.status === 'active')?.id ?? ''),
      );
      setState(listingRes.listings.length === 0 && runRes.length === 0 ? 'empty' : 'populated');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Failed to load plugin runs.');
      setState('error');
    }
  }, [client, companyId]);

  useEffect(() => {
    void load();
  }, [load]);

  const evaluate = useCallback(async (): Promise<void> => {
    if (companyId === null || selectedListingId === '') return;
    setRunning(true);
    setErrorMessage(null);
    try {
      await client.evaluatePlugin(companyId, selectedListingId, {
        // A canonical gross-margin proposal: (revenue - cogs) * 1.00 over supplied inputs.
        program: {
          op: 'mul',
          left: { op: 'sub', left: { var: 'revenue' }, right: { var: 'cogs' } },
          right: { lit: '1.00' },
        },
        inputs: { revenue: '250000.00', cogs: '75000.00' },
        fuelLimit: 100,
      });
      await load();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'The plugin program could not be evaluated.');
      setState('error');
    } finally {
      setRunning(false);
    }
  }, [client, companyId, load, selectedListingId]);

  if (state === 'loading') {
    return (
      <section aria-labelledby="plugin-studio-heading" className="rounded border border-slate-200 bg-white p-4">
        <h2 id="plugin-studio-heading" className="text-base font-semibold text-slate-900">
          Plugin Studio (Dry Run)
        </h2>
        <p role="status" aria-live="polite" className="mt-2 text-sm text-slate-600">
          Loading sandboxed plugin runs and their fuel budgets...
        </p>
      </section>
    );
  }

  if (state === 'error') {
    return (
      <section aria-labelledby="plugin-studio-heading" className="rounded border border-slate-200 bg-white p-4">
        <h2 id="plugin-studio-heading" className="text-base font-semibold text-slate-900">
          Plugin Studio (Dry Run)
        </h2>
        <p role="alert" className="mt-2 text-sm text-red-700">
          {errorMessage ?? 'The plugin studio could not be loaded.'}
        </p>
        <button
          type="button"
          onClick={() => void load()}
          className="mt-3 rounded border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Retry
        </button>
      </section>
    );
  }

  const activeListing = listings.find((listing) => listing.id === selectedListingId) ?? null;

  return (
    <section aria-labelledby="plugin-studio-heading" className="rounded border border-slate-200 bg-white p-4">
      <h2 id="plugin-studio-heading" className="text-base font-semibold text-slate-900">
        Plugin Studio (Dry Run)
      </h2>
      <p className="mt-1 text-sm text-slate-600">
        Every evaluation is a proposal. Plugin output never posts to journal or plan lines; only the run
        record and its fuel meter are stored.
      </p>
      <p className="mt-1 text-xs font-medium text-slate-500">
        {isOwner ? 'Owner write access' : 'Read-only: only owners and editors may run a program.'}
      </p>

      {state === 'empty' ? (
        <div className="mt-4" role="note">
          <h3 className="text-sm font-semibold text-slate-900">No plugin runs yet</h3>
          <p className="mt-1 text-sm text-slate-600">
            Install a marketplace listing with an active status and run its arithmetic here. Until then
            there is no proposal, no fuel reading, and nothing is invented.
          </p>
        </div>
      ) : null}

      {state === 'populated' ? (
        <>
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <label htmlFor="plugin-listing" className="block text-xs font-medium text-slate-600">
              Marketplace listing
              <select
                id="plugin-listing"
                className="mt-1 block rounded border border-slate-300 bg-white px-2 py-1.5 text-sm"
                value={selectedListingId}
                onChange={(event) => setSelectedListingId(event.target.value)}
              >
                {listings.map((listing) => (
                  <option key={listing.id} value={listing.id}>
                    {listing.name} v{listing.version} ({listing.status})
                  </option>
                ))}
                {listings.length === 0 ? <option value="">No listings installed</option> : null}
              </select>
            </label>
            <button
              type="button"
              onClick={() => void evaluate()}
              disabled={running || !isOwner || selectedListingId === ''}
              className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {running ? 'Evaluating...' : 'Run dry-run evaluation'}
            </button>
            {activeListing !== null ? (
              <p className="text-xs text-slate-500" data-testid="plugin-active-listing">
                Listing status: {activeListing.status}
              </p>
            ) : null}
          </div>

          <table className="mt-4 w-full border-collapse text-sm tabular-nums">
            <caption className="text-left text-xs text-slate-500">
              Sandboxed runs, newest first. Fuel is the interpreter&apos;s own step count.
            </caption>
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
                <th scope="col" className="py-2 pr-3">Status</th>
                <th scope="col" className="py-2 pr-3">Proposal output</th>
                <th scope="col" className="py-2 pr-3">Fuel</th>
                <th scope="col" className="py-2">Error</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => {
                const output = run.outputJson['value'];
                return (
                  <tr key={run.id} className="border-b border-slate-100">
                    <td className="py-2 pr-3">{run.status === 'ok' ? 'Proposal' : 'Aborted'}</td>
                    <td className="py-2 pr-3">
                      {typeof output === 'string' ? output : 'No value (division by zero returns null)'}
                    </td>
                    <td className="py-2 pr-3">
                      {run.fuelUsed} / {run.fuelLimit}
                    </td>
                    <td className="py-2">
                      {run.errorCode === null ? 'None' : run.errorCode}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {runs.some((run) => run.errorCode === 'PLUGIN_SANDBOX_VIOLATION') ? (
            <p role="alert" className="mt-3 rounded border border-red-200 bg-red-50 p-2 text-sm text-red-700">
              A program referenced a banned host identifier. The sandbox refused it; nothing was executed.
            </p>
          ) : null}
          {runs.some((run) => run.errorCode === 'PLUGIN_FUEL_EXCEEDED') ? (
            <p role="alert" className="mt-3 rounded border border-amber-200 bg-amber-50 p-2 text-sm text-amber-800">
              A program exhausted its fuel budget and was aborted deterministically at the 500-step ceiling.
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
