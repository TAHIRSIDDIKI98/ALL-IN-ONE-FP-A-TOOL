import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react';
import {
  ApiClientError,
  createApiClient,
  type CreditFacilityInput,
  type TreasuryForecastPayload,
  type WeeklyCashLineInput,
} from '../api/client.js';
import {
  InlineEmptyState,
  InlineErrorState,
  LoadingState,
  PartialBanner,
} from './StateFrame.js';

export interface TreasuryPanelProps {
  readonly companyId: string;
  readonly authToken: string;
  readonly actorRole?: 'owner' | 'editor' | 'reviewer' | 'viewer';
  readonly forcedState?: 'loading' | 'empty' | 'error';
  readonly initialForecast?: TreasuryForecastPayload | null;
  readonly onOpenImport?: () => void;
  readonly onSelectCashCitation?: () => void;
}

function formatAccountingString(raw: string): string {
  return raw.startsWith('-') ? `(${raw.slice(1)})` : raw;
}

function defaultFacility(): CreditFacilityInput {
  return {
    facilityName: 'Senior Revolving Credit Facility',
    commitmentLimit: '0.00',
    currentDrawn: '0.00',
    interestRatePct: '6.5000',
    minCashBuffer: '0.00',
  };
}

function defaultWeeks(): readonly WeeklyCashLineInput[] {
  return Array.from({ length: 13 }, (_, idx) => ({
    weekIndex: idx + 1,
    weekLabel: `W${String(idx + 1).padStart(2, '0')}`,
    cashReceipts: '0.00',
    cashDisbursements: '0.00',
  }));
}

export function TreasuryPanel({
  companyId,
  authToken,
  actorRole = 'owner',
  forcedState,
  initialForecast,
  onOpenImport,
  onSelectCashCitation,
}: TreasuryPanelProps): ReactElement {
  const [forecast, setForecast] = useState<TreasuryForecastPayload | null>(
    initialForecast === undefined ? null : initialForecast,
  );
  const [loadState, setLoadState] = useState<'loading' | 'idle' | 'error'>(
    forcedState === 'loading'
      ? 'loading'
      : forcedState === 'error'
        ? 'error'
        : forcedState === 'empty' || initialForecast !== undefined
          ? 'idle'
          : 'loading',
  );
  const [loadError, setLoadError] = useState<{ code: string; message: string } | null>(
    forcedState === 'error'
      ? { code: 'TREASURY_LOAD_FAILED', message: 'Unable to load 13-week cash and treasury forecast.' }
      : null,
  );
  const [dismissedEmpty, setDismissedEmpty] = useState(false);

  const [facilityDraft, setFacilityDraft] = useState<CreditFacilityInput>(
    initialForecast?.facility ?? defaultFacility(),
  );
  const [weeksDraft, setWeeksDraft] = useState<readonly WeeklyCashLineInput[]>(
    initialForecast
      ? initialForecast.rows.map((r) => ({
          weekIndex: r.weekIndex,
          weekLabel: r.weekLabel,
          cashReceipts: r.cashReceipts,
          cashDisbursements: r.cashDisbursements,
        }))
      : defaultWeeks(),
  );

  const [actionBusy, setActionBusy] = useState<'facility' | 'weeks' | null>(null);
  const [actionError, setActionError] = useState<{ code: string; message: string } | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const loadForecast = useCallback(async () => {
    setLoadState('loading');
    setLoadError(null);
    const client = createApiClient({ getToken: () => authToken });
    try {
      const data = await client.getTreasuryForecast(companyId);
      setForecast(data);
      setFacilityDraft(data.facility);
      setWeeksDraft(
        data.rows.map((r) => ({
          weekIndex: r.weekIndex,
          weekLabel: r.weekLabel,
          cashReceipts: r.cashReceipts,
          cashDisbursements: r.cashDisbursements,
        })),
      );
      setLoadState('idle');
    } catch (error: unknown) {
      setLoadState('error');
      setLoadError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'INTERNAL_ERROR',
              message:
                error instanceof Error
                  ? error.message
                  : 'Unable to load 13-week cash and treasury forecast.',
            },
      );
    }
  }, [companyId, authToken]);

  useEffect(() => {
    if (forcedState !== undefined || initialForecast !== undefined) return;
    void loadForecast();
  }, [forcedState, initialForecast, loadForecast]);

  if (forcedState === 'loading' || loadState === 'loading') {
    return (
      <div role="tabpanel" aria-label="Treasury and Runway view" data-testid="treasury-panel">
        <LoadingState label="Loading 13-week direct cash forecast, credit facility, and runway from GL cash..." />
      </div>
    );
  }

  if (forcedState === 'error' || loadState === 'error' || forecast === null) {
    return (
      <div role="tabpanel" aria-label="Treasury and Runway view" data-testid="treasury-panel">
        <InlineErrorState
          code={loadError?.code ?? 'TREASURY_UNAVAILABLE'}
          message={loadError?.message ?? 'The 13-week Treasury module could not be loaded.'}
          onRetry={() => {
            void loadForecast();
          }}
        />
      </div>
    );
  }

  const isEmptyWorkspace =
    !forecast.hasPostedCash && !forecast.hasPersistedFacility && !forecast.hasPersistedWeeks;

  if (forcedState === 'empty' || (isEmptyWorkspace && !dismissedEmpty)) {
    return (
      <div role="tabpanel" aria-label="Treasury and Runway view" data-testid="treasury-panel">
        <InlineEmptyState
          disclosure="No posted GL cash balance (bs.asset.cash), credit facility terms, or 13-week weekly cash assumptions are stored yet. Configure a credit facility & weekly forecast or import GL cash actuals first."
          ctaLabel={
            forcedState === 'empty' && onOpenImport !== undefined
              ? 'Open Import Wizard'
              : 'Configure 13-Week Treasury'
          }
          onAction={() => {
            if (forcedState === 'empty' && onOpenImport !== undefined) {
              onOpenImport();
              return;
            }
            setDismissedEmpty(true);
          }}
        />
      </div>
    );
  }

  const canEdit = actorRole === 'owner' || actorRole === 'editor';
  const isPartialSetup =
    !forecast.hasPostedCash || !forecast.hasPersistedFacility || !forecast.hasPersistedWeeks;

  const partialReasons: string[] = [];
  if (!forecast.hasPostedCash) {
    partialReasons.push(
      'GL cash (bs.asset.cash) has not been posted yet so Week 1 opening cash starts at 0.00',
    );
  }
  if (!forecast.hasPersistedFacility) {
    partialReasons.push('credit facility uses default zero-limit terms until saved');
  }
  if (!forecast.hasPersistedWeeks) {
    partialReasons.push('weekly receipts & disbursements are unsaved 0.00 defaults');
  }

  const handleSaveFacility = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setActionBusy('facility');
    setActionError(null);
    setActionNotice(null);

    try {
      await createApiClient({ getToken: () => authToken }).saveCreditFacility(companyId, {
        facilityName: facilityDraft.facilityName.trim(),
        commitmentLimit: facilityDraft.commitmentLimit.trim(),
        currentDrawn: facilityDraft.currentDrawn.trim(),
        interestRatePct: facilityDraft.interestRatePct.trim(),
        minCashBuffer: facilityDraft.minCashBuffer.trim(),
      });
      await loadForecast();
      setActionNotice('Saved credit facility terms and recomputed 13-week revolver draws.');
    } catch (error: unknown) {
      setActionError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'FACILITY_SAVE_FAILED',
              message:
                error instanceof Error ? error.message : 'Unable to save credit facility.',
            },
      );
    } finally {
      setActionBusy(null);
    }
  };

  const handleSaveWeeks = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setActionBusy('weeks');
    setActionError(null);
    setActionNotice(null);

    try {
      await createApiClient({ getToken: () => authToken }).saveWeeklyCashLines(companyId, {
        ...(forecast.scenarioId ? { scenarioId: forecast.scenarioId } : {}),
        ...(forecast.planVersionId ? { planVersionId: forecast.planVersionId } : {}),
        lines: weeksDraft.map((w) => ({
          weekIndex: w.weekIndex,
          weekLabel: w.weekLabel.trim(),
          cashReceipts: w.cashReceipts.trim(),
          cashDisbursements: w.cashDisbursements.trim(),
        })),
      });
      await loadForecast();
      setActionNotice('Saved 13-week direct cash forecast and recalculated runway.');
    } catch (error: unknown) {
      setActionError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'WEEKS_SAVE_FAILED',
              message:
                error instanceof Error ? error.message : 'Unable to save 13-week cash forecast.',
            },
      );
    } finally {
      setActionBusy(null);
    }
  };

  const updateWeekField = (
    weekIndex: number,
    field: 'weekLabel' | 'cashReceipts' | 'cashDisbursements',
    value: string,
  ): void => {
    setWeeksDraft((prev) =>
      prev.map((row) => (row.weekIndex === weekIndex ? { ...row, [field]: value } : row)),
    );
  };

  return (
    <div
      role="tabpanel"
      aria-label="Treasury and Runway view"
      data-testid="treasury-panel"
      className="space-y-6"
    >
      <section
        aria-labelledby="treasury-panel-heading"
        className="space-y-6 rounded-md border border-slate-200 bg-white p-6"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h2 id="treasury-panel-heading" className="text-sm font-semibold text-slate-900">
              13-Week Direct Cash &amp; Treasury Runway
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              Server-computed 13-week direct receipts/disbursements, automatic revolver draw/paydown,
              minimum-cash covenant breach alerts, and cash runway tied to live GL cash.
            </p>
          </div>
          <div className="flex items-center gap-2 font-mono text-xs text-slate-600 tabular-nums">
            <span>Role: {actorRole}</span>
            {onOpenImport !== undefined && !forecast.hasPostedCash && (
              <button
                type="button"
                onClick={onOpenImport}
                className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Import GL Cash
              </button>
            )}
          </div>
        </div>

        {!canEdit && (
          <PartialBanner
            detail={`Signed in with "${actorRole}" role (read-only). Owner or editor access is required to modify credit facility terms or weekly cash projections.`}
          />
        )}

        {isPartialSetup && (
          <PartialBanner detail={`${partialReasons.join('; ')}.`} />
        )}

        {actionNotice !== null && (
          <div
            role="status"
            aria-live="polite"
            className="rounded border border-emerald-300 bg-emerald-50 px-4 py-2 text-xs text-emerald-950"
          >
            {actionNotice}
          </div>
        )}

        {actionError !== null && (
          <InlineErrorState
            code={actionError.code}
            message={actionError.message}
            onRetry={() => setActionError(null)}
          />
        )}

        {forecast.breaches.length > 0 && (
          <div
            role="alert"
            className="space-y-2 rounded border border-red-300 bg-red-50 px-4 py-3 text-xs text-red-900"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-red-900 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-white">
                COVENANT BREACH
              </span>
              <span className="font-semibold">
                Minimum cash buffer ({forecast.facility.minCashBuffer}) breached in{' '}
                {String(forecast.breaches.length)} week(s):
              </span>
            </div>
            <ul className="grid grid-cols-1 gap-1.5 font-mono tabular-nums sm:grid-cols-3">
              {forecast.breaches.map((breach) => (
                <li
                  key={breach.weekIndex}
                  className="flex items-center justify-between rounded border border-red-200 bg-white px-2.5 py-1 text-red-900"
                >
                  <span>
                    {breach.weekLabel} ({breach.covenantStatus})
                  </span>
                  <span>Deficit: {breach.deficitAmount}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Runway KPI & GL Cash Tie-Out Cards */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="rounded border border-slate-200 bg-slate-50 p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
              Week 1 Opening Cash (GL Tie-Out)
            </p>
            <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
              {formatAccountingString(forecast.openingCash)}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <span>
                {forecast.hasPostedCash
                  ? `Posted period ${forecast.openingCashPeriodCode ?? 'GL'}`
                  : 'No GL cash posted'}
              </span>
              {onSelectCashCitation !== undefined ? (
                <button
                  type="button"
                  onClick={onSelectCashCitation}
                  className="rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-700 hover:bg-slate-100"
                >
                  [cite:statement:bs.asset.cash]
                </button>
              ) : (
                <span className="rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-700">
                  [cite:statement:bs.asset.cash]
                </span>
              )}
            </div>
          </div>

          <div className="rounded border border-slate-200 bg-slate-50 p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
              Cash Runway
            </p>
            <p
              data-testid="treasury-runway-display"
              className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums"
            >
              {forecast.runway.runwayDisplay}
            </p>
            <p className="mt-2 font-mono text-xs text-slate-600 tabular-nums">
              {forecast.runway.runwayMonths !== null ? 'months · ' : ''}Avg monthly burn:{' '}
              {formatAccountingString(forecast.runway.averageMonthlyBurn)}
            </p>
          </div>

          <div className="rounded border border-slate-200 bg-slate-50 p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
              Credit Facility Status
            </p>
            <p className="mt-1 truncate text-sm font-semibold text-slate-900">
              {forecast.facility.facilityName}
            </p>
            <p className="mt-1.5 font-mono text-xs text-slate-700 tabular-nums">
              Limit: {forecast.facility.commitmentLimit} · Drawn: {forecast.facility.currentDrawn}
            </p>
            <p className="mt-0.5 font-mono text-xs text-slate-600 tabular-nums">
              Min Buffer: {forecast.facility.minCashBuffer} · APR: {forecast.facility.interestRatePct}%
            </p>
          </div>
        </div>

        {/* Credit Facility Form */}
        <form
          onSubmit={(e) => void handleSaveFacility(e)}
          className="space-y-3 rounded border border-slate-200 bg-slate-50/50 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-900">
              Revolving Credit Facility &amp; Liquidity Covenant
            </h3>
            <button
              type="submit"
              disabled={!canEdit || actionBusy !== null}
              className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {actionBusy === 'facility' ? 'Saving Facility...' : 'Save Credit Facility'}
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-6">
            <div className="sm:col-span-2">
              <label
                htmlFor="treasury-facility-name"
                className="block text-[11px] font-medium text-slate-700"
              >
                Facility Name
              </label>
              <input
                id="treasury-facility-name"
                type="text"
                value={facilityDraft.facilityName}
                onChange={(e) =>
                  setFacilityDraft((prev) => ({ ...prev, facilityName: e.target.value }))
                }
                disabled={!canEdit}
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                required
              />
            </div>
            <div>
              <label
                htmlFor="treasury-commitment-limit"
                className="block text-[11px] font-medium text-slate-700"
              >
                Commitment Limit
              </label>
              <input
                id="treasury-commitment-limit"
                type="text"
                value={facilityDraft.commitmentLimit}
                onChange={(e) =>
                  setFacilityDraft((prev) => ({ ...prev, commitmentLimit: e.target.value }))
                }
                disabled={!canEdit}
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums"
                required
              />
            </div>
            <div>
              <label
                htmlFor="treasury-current-drawn"
                className="block text-[11px] font-medium text-slate-700"
              >
                Opening Drawn
              </label>
              <input
                id="treasury-current-drawn"
                type="text"
                value={facilityDraft.currentDrawn}
                onChange={(e) =>
                  setFacilityDraft((prev) => ({ ...prev, currentDrawn: e.target.value }))
                }
                disabled={!canEdit}
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums"
                required
              />
            </div>
            <div>
              <label
                htmlFor="treasury-min-cash"
                className="block text-[11px] font-medium text-slate-700"
              >
                Min Cash Buffer
              </label>
              <input
                id="treasury-min-cash"
                type="text"
                value={facilityDraft.minCashBuffer}
                onChange={(e) =>
                  setFacilityDraft((prev) => ({ ...prev, minCashBuffer: e.target.value }))
                }
                disabled={!canEdit}
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums"
                required
              />
            </div>
            <div>
              <label
                htmlFor="treasury-interest-pct"
                className="block text-[11px] font-medium text-slate-700"
              >
                APR %
              </label>
              <input
                id="treasury-interest-pct"
                type="text"
                value={facilityDraft.interestRatePct}
                onChange={(e) =>
                  setFacilityDraft((prev) => ({ ...prev, interestRatePct: e.target.value }))
                }
                disabled={!canEdit}
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums"
                required
              />
            </div>
          </div>
        </form>

        {/* 13-Week Direct Cash Grid */}
        <form onSubmit={(e) => void handleSaveWeeks(e)} className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-900">
              13-Week Direct Cash Projection
            </h3>
            <button
              type="submit"
              disabled={!canEdit || actionBusy !== null}
              className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {actionBusy === 'weeks' ? 'Saving 13 Weeks...' : 'Save 13-Week Forecast'}
            </button>
          </div>
          <div className="overflow-x-auto rounded border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <caption className="sr-only">
                13-week direct cash receipts, disbursements, revolver activity, and ending cash
              </caption>
              <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-600">
                <tr>
                  <th scope="col" className="px-2.5 py-2">
                    Week
                  </th>
                  <th scope="col" className="px-2.5 py-2 text-right">
                    Opening Cash
                  </th>
                  <th scope="col" className="px-2.5 py-2 text-right">
                    Cash Receipts
                  </th>
                  <th scope="col" className="px-2.5 py-2 text-right">
                    Disbursements
                  </th>
                  <th scope="col" className="px-2.5 py-2 text-right">
                    Net Operating CF
                  </th>
                  <th scope="col" className="px-2.5 py-2 text-right">
                    Draw
                  </th>
                  <th scope="col" className="px-2.5 py-2 text-right">
                    Paydown
                  </th>
                  <th scope="col" className="px-2.5 py-2 text-right">
                    Ending Cash
                  </th>
                  <th scope="col" className="px-2.5 py-2 text-right">
                    Revolver Bal
                  </th>
                  <th scope="col" className="px-2.5 py-2">
                    Covenant
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white font-mono tabular-nums">
                {forecast.rows.map((row) => {
                  const draft = weeksDraft.find((w) => w.weekIndex === row.weekIndex) ?? {
                    weekIndex: row.weekIndex,
                    weekLabel: row.weekLabel,
                    cashReceipts: row.cashReceipts,
                    cashDisbursements: row.cashDisbursements,
                  };
                  return (
                    <tr
                      key={row.weekIndex}
                      className={row.covenantBreach ? 'bg-red-50/40' : 'hover:bg-slate-50/60'}
                    >
                      <th scope="row" className="px-2.5 py-1.5 text-left font-normal">
                        <input
                          type="text"
                          aria-label={`Week ${String(row.weekIndex)} label`}
                          value={draft.weekLabel}
                          onChange={(e) =>
                            updateWeekField(row.weekIndex, 'weekLabel', e.target.value)
                          }
                          disabled={!canEdit}
                          className="w-16 rounded border border-slate-300 bg-white px-1.5 py-1 text-xs font-semibold text-slate-900"
                        />
                      </th>
                      <td className="px-2.5 py-1.5 text-right text-slate-700">
                        {formatAccountingString(row.openingCash)}
                      </td>
                      <td className="px-2.5 py-1.5 text-right">
                        <input
                          type="text"
                          aria-label={`Week ${String(row.weekIndex)} cash receipts`}
                          value={draft.cashReceipts}
                          onChange={(e) =>
                            updateWeekField(row.weekIndex, 'cashReceipts', e.target.value)
                          }
                          disabled={!canEdit}
                          className="w-24 rounded border border-slate-300 bg-white px-1.5 py-1 text-right text-xs text-slate-900"
                        />
                      </td>
                      <td className="px-2.5 py-1.5 text-right">
                        <input
                          type="text"
                          aria-label={`Week ${String(row.weekIndex)} cash disbursements`}
                          value={draft.cashDisbursements}
                          onChange={(e) =>
                            updateWeekField(row.weekIndex, 'cashDisbursements', e.target.value)
                          }
                          disabled={!canEdit}
                          className="w-24 rounded border border-slate-300 bg-white px-1.5 py-1 text-right text-xs text-slate-900"
                        />
                      </td>
                      <td className="px-2.5 py-1.5 text-right text-slate-800">
                        {formatAccountingString(row.netOperatingCashflow)}
                      </td>
                      <td className="px-2.5 py-1.5 text-right text-amber-800">
                        {formatAccountingString(row.revolverDraw)}
                      </td>
                      <td className="px-2.5 py-1.5 text-right text-emerald-800">
                        {formatAccountingString(row.revolverPaydown)}
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-semibold text-slate-900">
                        {formatAccountingString(row.endingCash)}
                      </td>
                      <td className="px-2.5 py-1.5 text-right text-slate-700">
                        {formatAccountingString(row.revolverDrawnEnding)}
                      </td>
                      <td className="px-2.5 py-1.5">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                            row.covenantBreach
                              ? 'bg-red-100 text-red-900'
                              : 'bg-emerald-100 text-emerald-900'
                          }`}
                        >
                          {row.covenantBreach ? 'BREACH' : 'OK'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </form>
      </section>
    </div>
  );
}
