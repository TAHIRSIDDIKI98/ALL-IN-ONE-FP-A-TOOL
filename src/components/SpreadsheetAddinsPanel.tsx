import { useCallback, useState, type ReactElement } from 'react';
import type { SpreadsheetMode, SpreadsheetPullResponse, SpreadsheetPushResponse } from '../../shared/spreadsheets.js';
import { ApiClientError, createApiClient } from '../api/client.js';
import { InlineErrorState, LoadingState } from './StateFrame.js';

/**
 * Spreadsheet Add-ins Panel (Excel Office.js taskpane & Google Sheets sidebar)
 * (MASTER_PROMPT §2.6, §7.13, §7.14, §11.3 CC1–CC2, WI-0057B, WI-0058B).
 *
 * Reuses canonical server Zod schemas and pure backend engines with zero client math
 * and strict tabular-nums numeric formatting.
 */
export function SpreadsheetAddinsPanel(props: {
  readonly companyId: string | null;
  readonly authToken: string | null;
  readonly fiscalYear: number;
  readonly currency: string;
  readonly forcedState?: 'loading' | 'empty' | 'error';
}): ReactElement {
  const { companyId, authToken, fiscalYear, currency } = props;

  const [mode, setMode] = useState<SpreadsheetMode>('excel');
  const [selectedYear, setSelectedYear] = useState(fiscalYear);
  const [idempotencyKeyInput, setIdempotencyKeyInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [error, setError] = useState<{ readonly code: string; readonly message: string } | null>(null);

  const [pullResult, setPullResult] = useState<SpreadsheetPullResponse | null>(null);
  const [edits, setEdits] = useState<ReadonlyMap<string, string>>(new Map());
  const [pushResult, setPushResult] = useState<SpreadsheetPushResponse | null>(null);

  const pullData = useCallback(async (): Promise<void> => {
    if (companyId === null || authToken === null) return;
    setLoading(true);
    setError(null);
    setPushResult(null);
    try {
      const client = createApiClient({ getToken: () => authToken });
      const res = await client.pullSpreadsheet(companyId, mode, { fiscalYear: selectedYear });
      setPullResult(res);
      setEdits(new Map(res.cells.map((c) => [`${c.accountCode}:${c.periodCode}`, c.amount])));
    } catch (err) {
      setError({
        code: err instanceof ApiClientError ? err.code : 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : 'Spreadsheet data could not be pulled.',
      });
    } finally {
      setLoading(false);
    }
  }, [authToken, companyId, mode, selectedYear]);

  const pushData = async (): Promise<void> => {
    if (companyId === null || authToken === null || pullResult === null) return;
    setPushing(true);
    setError(null);
    setPushResult(null);
    try {
      const client = createApiClient({ getToken: () => authToken });
      const cellsToPush = pullResult.cells.map((c) => ({
        accountCode: c.accountCode,
        periodCode: c.periodCode,
        amount: edits.get(`${c.accountCode}:${c.periodCode}`) ?? c.amount,
      }));

      const headers: Record<string, string> = {};
      if (idempotencyKeyInput.trim().length > 0) {
        headers['Idempotency-Key'] = idempotencyKeyInput.trim();
      }

      const res = await client.pushSpreadsheet(
        companyId,
        mode,
        {
          fiscalYear: selectedYear,
          scenarioId: pullResult.scenarioId,
          planVersionId: pullResult.planVersionId,
          expectedVersion: pullResult.modelversion,
          cells: cellsToPush,
        },
        headers,
      );
      setPushResult(res);
      await pullData();
    } catch (err) {
      setError({
        code: err instanceof ApiClientError ? err.code : 'MODEL_VERSION_LOCKED',
        message: err instanceof Error ? err.message : 'Spreadsheet push failed.',
      });
    } finally {
      setPushing(false);
    }
  };

  if (props.forcedState === 'loading' || loading || pushing) {
    return <LoadingState label={pushing ? 'Pushing spreadsheet edits with optimistic concurrency…' : 'Pulling workbook model cells from server…'} />;
  }

  if (props.forcedState === 'error') {
    return (
      <InlineErrorState
        code="MODEL_VERSION_LOCKED"
        message="Spreadsheet sync simulation encountered an error."
        onRetry={() => void pullData()}
      />
    );
  }

  if (companyId === null || authToken === null) {
    return (
      <div className="rounded border border-slate-200 bg-white p-6 text-sm text-slate-600">
        Sign in and create a company workspace to use the Excel and Google Sheets two-way add-ins.
      </div>
    );
  }

  return (
    <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            {mode === 'excel' ? 'Excel Office.js Taskpane Bridge' : 'Google Sheets Add-on Sidebar'}
          </h2>
          <p className="mt-0.5 text-xs text-slate-600">
            Two-way synchronization enforcing optimistic concurrency (<span className="font-mono">expectedVersion</span>) and <span className="font-mono">Idempotency-Key</span> support (§7.13–§7.14).
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setMode('excel')}
            className={`rounded px-3 py-1.5 text-xs font-medium ${
              mode === 'excel' ? 'bg-slate-900 text-white' : 'border border-slate-300 bg-white text-slate-700'
            }`}
          >
            Excel Taskpane
          </button>
          <button
            type="button"
            onClick={() => setMode('sheets')}
            className={`rounded px-3 py-1.5 text-xs font-medium ${
              mode === 'sheets' ? 'bg-slate-900 text-white' : 'border border-slate-300 bg-white text-slate-700'
            }`}
          >
            Google Sheets Sidebar
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded bg-slate-50 p-4">
        <div>
          <label htmlFor="addin-year" className="block text-xs font-medium text-slate-600">
            Fiscal Year
          </label>
          <input
            id="addin-year"
            type="number"
            value={selectedYear}
            onChange={(e) => setSelectedYear(Number(e.target.value) || fiscalYear)}
            className="mt-1 w-28 rounded border border-slate-300 px-3 py-1.5 text-sm"
          />
        </div>
        <div>
          <label htmlFor="addin-idempotency" className="block text-xs font-medium text-slate-600">
            Idempotency-Key (Optional)
          </label>
          <input
            id="addin-idempotency"
            type="text"
            value={idempotencyKeyInput}
            onChange={(e) => setIdempotencyKeyInput(e.target.value)}
            placeholder="key-uuid-or-ref"
            className="mt-1 w-56 rounded border border-slate-300 px-3 py-1.5 font-mono text-xs"
          />
        </div>
        <button
          type="button"
          onClick={() => void pullData()}
          className="rounded bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
        >
          Pull Grid Cells
        </button>
      </div>

      {error !== null && (
        <div className="rounded border border-red-300 bg-red-50 p-4 text-xs text-red-900">
          <p className="font-semibold">{error.code}</p>
          <p className="mt-1">{error.message}</p>
          {error.code === 'MODEL_VERSION_LOCKED' && (
            <button
              type="button"
              onClick={() => void pullData()}
              className="mt-2 rounded bg-red-900 px-3 py-1 text-xs font-medium text-white"
            >
              Reload Model Version &amp; Conflict
            </button>
          )}
        </div>
      )}

      {pushResult !== null && (
        <div className="rounded border border-emerald-300 bg-emerald-50 p-4 text-xs text-emerald-950">
          <p className="font-semibold">Successfully pushed {pushResult.writtenCount} cell edit(s) for FY{pushResult.fiscalYear}.</p>
          <p className="mt-0.5 font-mono">Total amount: {pushResult.totalAmount} {currency} · Model Version v{pushResult.modelVersion}</p>
        </div>
      )}

      {pullResult !== null && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <span>
              Plan version ID: <span className="font-mono">{pullResult.planVersionId ?? 'None'}</span> · Model Version: <span className="font-mono font-bold">v{pullResult.modelversion}</span> · Locked: {pullResult.locked ? 'Yes' : 'No'}
            </span>
            <button
              type="button"
              onClick={() => void pushData()}
              disabled={pullResult.locked || pullResult.cells.length === 0}
              className="rounded bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              Push Workbook Edits (v{pullResult.modelversion})
            </button>
          </div>

          <div className="max-h-96 overflow-auto rounded border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-xs font-mono">
              <thead className="bg-slate-50 text-slate-700">
                <tr>
                  <th className="px-3 py-2 text-left">Account Code</th>
                  <th className="px-3 py-2 text-left">Period</th>
                  <th className="px-3 py-2 text-right">Server Amount</th>
                  <th className="px-3 py-2 text-right">Workbook Edit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {pullResult.cells.map((cell) => {
                  const key = `${cell.accountCode}:${cell.periodCode}`;
                  const val = edits.get(key) ?? cell.amount;
                  return (
                    <tr key={key}>
                      <td className="px-3 py-2">{cell.accountCode}</td>
                      <td className="px-3 py-2">{cell.periodCode}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-500">{cell.amount}</td>
                      <td className="px-3 py-2 text-right">
                        <input
                          type="text"
                          value={val}
                          onChange={(e) => {
                            const next = new Map(edits);
                            next.set(key, e.target.value);
                            setEdits(next);
                          }}
                          className="w-32 rounded border border-slate-300 px-2 py-1 text-right font-mono tabular-nums text-xs"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
