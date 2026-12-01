import { useCallback, useEffect, useState, type ReactElement } from 'react';
import {
  ApiClientError,
  createApiClient,
  type AllocationMethod,
  type DimensionAllocationRuleInput,
  type DimensionSliceInput,
  type DimensionType,
  type ProfitabilityReport,
  type ProfitabilityWorkspaceResponse,
} from '../api/client.js';
import {
  InlineEmptyState,
  InlineErrorState,
  LoadingState,
  PartialBanner,
} from './StateFrame.js';

export interface ProfitabilityPanelProps {
  readonly companyId: string | null;
  readonly authToken: string | null;
  readonly periodCode: string;
  readonly fiscalYear: number;
  readonly forcedState?: 'loading' | 'error' | 'empty';
  readonly initialWorkspace?: ProfitabilityWorkspaceResponse | null;
  readonly initialReport?: ProfitabilityReport | null;
  readonly onOpenImport?: () => void;
}

const DIMENSION_LABELS: readonly { readonly id: DimensionType; readonly label: string }[] = [
  { id: 'project', label: 'Projects' },
  { id: 'customer', label: 'Customers' },
  { id: 'product', label: 'Products' },
];

const METHOD_LABELS: readonly { readonly id: AllocationMethod; readonly label: string }[] = [
  { id: 'revenue_share', label: 'Revenue Share' },
  { id: 'headcount_share', label: 'Headcount Share' },
  { id: 'equal_weight', label: 'Equal Weight' },
  { id: 'fixed_pct', label: 'Fixed %' },
];

const DEFAULT_SLICES: readonly DimensionSliceInput[] = [
  {
    dimensionValue: 'SLICE-A',
    revenue: '100000.00',
    directCost: '35000.00',
    headcountWeight: '3.00',
    fixedPctWeight: '60.00',
  },
  {
    dimensionValue: 'SLICE-B',
    revenue: '60000.00',
    directCost: '25000.00',
    headcountWeight: '2.00',
    fixedPctWeight: '40.00',
  },
];

function formatDisplayMoney(raw: string): string {
  return raw.startsWith('-') ? `(${raw.slice(1)})` : raw;
}

export function ProfitabilityPanel({
  companyId,
  authToken,
  periodCode,
  fiscalYear,
  forcedState,
  initialWorkspace,
  initialReport,
  onOpenImport,
}: ProfitabilityPanelProps): ReactElement {
  const [dimensionType, setDimensionType] = useState<DimensionType>(
    initialReport?.dimensionType ?? 'project',
  );
  const [workspace, setWorkspace] = useState<ProfitabilityWorkspaceResponse | null>(
    initialWorkspace === undefined ? null : initialWorkspace,
  );
  const [rulesDraft, setRulesDraft] = useState<DimensionAllocationRuleInput[]>(
    initialWorkspace ? initialWorkspace.rules.map((r) => ({ ...r })) : [],
  );
  const [slicesDraft, setSlicesDraft] = useState<DimensionSliceInput[]>(
    DEFAULT_SLICES.map((s) => ({ ...s })),
  );
  const [report, setReport] = useState<ProfitabilityReport | null>(
    initialReport === undefined ? null : initialReport,
  );
  const [loadState, setLoadState] = useState<'loading' | 'idle' | 'error'>(
    forcedState === 'loading'
      ? 'loading'
      : forcedState === 'error'
        ? 'error'
        : forcedState === 'empty' || initialWorkspace !== undefined
          ? 'idle'
          : 'loading',
  );
  const [loadError, setLoadError] = useState<{ code: string; message: string } | null>(
    forcedState === 'error'
      ? {
          code: 'PROFITABILITY_LOAD_FAILED',
          message: 'Unable to load dimensional profitability rules and GL overhead pools.',
        }
      : null,
  );
  const [actionBusy, setActionBusy] = useState<'save' | 'evaluate' | null>(null);
  const [actionError, setActionError] = useState<{ code: string; message: string } | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const loadWorkspace = useCallback(async () => {
    if (!companyId || !authToken) return;
    setLoadState('loading');
    setLoadError(null);
    try {
      const ws = await createApiClient({ getToken: () => authToken }).getProfitabilityRules(
        companyId,
        {
          fiscalYear,
          throughPeriodCode: periodCode,
        },
      );
      setWorkspace(ws);
      setRulesDraft(ws.rules.map((r) => ({ ...r })));
      setLoadState('idle');
    } catch (error: unknown) {
      setLoadState('error');
      setLoadError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'INTERNAL_ERROR',
              message:
                error instanceof Error ? error.message : 'Unable to load profitability workspace.',
            },
      );
    }
  }, [companyId, authToken, fiscalYear, periodCode]);

  useEffect(() => {
    if (forcedState !== undefined || initialWorkspace !== undefined) return;
    if (!companyId || !authToken) return;
    void loadWorkspace();
  }, [forcedState, initialWorkspace, companyId, authToken, loadWorkspace]);

  const handleAddRule = (): void => {
    setRulesDraft((prev) => [
      ...prev,
      {
        ruleKey: `pool_${String(prev.length + 1)}`,
        dimensionType,
        sourceAccountPattern: '6*',
        allocationMethod: 'revenue_share',
        poolAmountOverride: null,
        active: true,
      },
    ]);
  };

  const handleAddSlice = (): void => {
    setSlicesDraft((prev) => [
      ...prev,
      {
        dimensionValue: `SLICE-${String(prev.length + 1)}`,
        revenue: '0.00',
        directCost: '0.00',
        headcountWeight: '1.00',
        fixedPctWeight: '0.00',
      },
    ]);
  };

  const handleSaveRules = async (): Promise<void> => {
    if (!companyId || !authToken) return;
    setActionBusy('save');
    setActionError(null);
    setActionNotice(null);
    try {
      const payloadRules = rulesDraft.map((r) => ({
        ruleKey: r.ruleKey.trim(),
        dimensionType: r.dimensionType,
        sourceAccountPattern: r.sourceAccountPattern.trim(),
        allocationMethod: r.allocationMethod,
        poolAmountOverride:
          r.poolAmountOverride !== undefined &&
          r.poolAmountOverride !== null &&
          r.poolAmountOverride.trim().length > 0
            ? r.poolAmountOverride.trim()
            : null,
        active: r.active ?? true,
      }));
      const saved = await createApiClient({ getToken: () => authToken }).saveProfitabilityRules(
        companyId,
        { rules: payloadRules },
      );
      setActionNotice(`Saved ${String(saved.rules.length)} allocation rule(s).`);
      await loadWorkspace();
    } catch (error: unknown) {
      setActionError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'INTERNAL_ERROR',
              message:
                error instanceof Error ? error.message : 'Unable to save allocation rules.',
            },
      );
    } finally {
      setActionBusy(null);
    }
  };

  const handleEvaluate = async (): Promise<void> => {
    if (!companyId || !authToken) return;
    setActionBusy('evaluate');
    setActionError(null);
    setActionNotice(null);
    try {
      const evaluated = await createApiClient({ getToken: () => authToken }).evaluateProfitability(
        companyId,
        {
          fiscalYear,
          throughPeriodCode: periodCode,
          dimensionType,
          slices: slicesDraft.map((s) => ({
            dimensionValue: s.dimensionValue.trim(),
            revenue: s.revenue.trim(),
            directCost: s.directCost.trim(),
            ...(s.headcountWeight !== undefined && s.headcountWeight.trim().length > 0
              ? { headcountWeight: s.headcountWeight.trim() }
              : {}),
            ...(s.fixedPctWeight !== undefined && s.fixedPctWeight.trim().length > 0
              ? { fixedPctWeight: s.fixedPctWeight.trim() }
              : {}),
          })),
        },
      );
      setReport(evaluated);
      setActionNotice(
        `Evaluated ${dimensionType} profitability across ${String(evaluated.rows.length)} slice(s) (tie-out delta ${evaluated.allocationTieOutDelta}).`,
      );
    } catch (error: unknown) {
      setActionError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'INTERNAL_ERROR',
              message:
                error instanceof Error
                  ? error.message
                  : 'Unable to evaluate dimensional profitability.',
            },
      );
    } finally {
      setActionBusy(null);
    }
  };

  if (forcedState === 'loading' || loadState === 'loading') {
    return (
      <section
        className="rounded border border-slate-200 bg-white p-4"
        data-testid="profitability-panel"
      >
        <LoadingState label="Loading dimensional profitability rules and active GL overhead balances..." />
      </section>
    );
  }

  if (forcedState === 'error' || loadState === 'error' || workspace === null) {
    return (
      <section
        className="rounded border border-slate-200 bg-white p-4"
        data-testid="profitability-panel"
      >
        <InlineErrorState
          code={loadError?.code ?? 'PROFITABILITY_LOAD_FAILED'}
          message={
            loadError?.message ?? 'Unable to load dimensional profitability telemetry.'
          }
          onRetry={() => void loadWorkspace()}
        />
      </section>
    );
  }

  const canEdit = workspace.actorRole === 'owner' || workspace.actorRole === 'editor';
  const activeDimRules = rulesDraft.filter((r) => r.dimensionType === dimensionType);
  const hasEmptyWorkspace =
    forcedState === 'empty' ||
    (workspace.rules.length === 0 &&
      workspace.availableOverheadAccounts.length === 0 &&
      rulesDraft.length === 0);

  return (
    <section
      aria-labelledby="profitability-heading"
      data-testid="profitability-panel"
      className="rounded border border-slate-200 bg-white p-4 space-y-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-3">
        <div>
          <h2 id="profitability-heading" className="text-sm font-semibold text-slate-900">
            Dimensional Profitability &amp; Overhead Allocation
          </h2>
          <p className="mt-0.5 text-xs text-slate-600">
            Zero-drift largest-remainder allocation of GL overhead pools across{' '}
            <span className="font-mono">{dimensionType}</span> slices through{' '}
            <span className="font-mono">{workspace.throughPeriodCode}</span> of FY
            {String(workspace.fiscalYear)} ({workspace.baseCurrency}).
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-600 font-mono tabular-nums">
          <span>GL Overhead Pool: {workspace.totalGlOverheadPool}</span>
          <span>·</span>
          <span>{String(workspace.availableOverheadAccounts.length)} expense account(s)</span>
        </div>
      </div>

      {!canEdit && (
        <PartialBanner
          detail={`Role "${workspace.actorRole}" has read-only rule access; owner or editor access is required to save allocation rules.`}
        />
      )}

      {hasEmptyWorkspace ? (
        <InlineEmptyState
          disclosure="No allocation rules or committed GL expense accounts exist yet; add an allocation rule or import a trial balance to evaluate dimensional margins."
          ctaLabel={canEdit ? 'Add First Allocation Rule' : 'Open Import Wizard'}
          onAction={canEdit ? handleAddRule : () => onOpenImport?.()}
        />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div role="group" aria-label="Profitability Dimension Selector" className="flex gap-1.5">
              {DIMENSION_LABELS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={dimensionType === opt.id}
                  onClick={() => setDimensionType(opt.id)}
                  className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                    dimensionType === opt.id
                      ? 'bg-slate-900 text-white'
                      : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {report !== null && (
              <span
                className={`rounded px-2 py-0.5 font-mono text-[11px] tabular-nums ${
                  report.tieOutValid
                    ? 'bg-emerald-100 text-emerald-900'
                    : 'bg-red-100 text-red-900'
                }`}
              >
                Tie-out {report.tieOutValid ? 'verified' : 'drift'} · Δ {report.allocationTieOutDelta}
              </span>
            )}
          </div>

          {actionError !== null && (
            <div
              role="alert"
              className="rounded border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-900"
            >
              <span className="font-mono font-semibold">[{actionError.code}]</span>{' '}
              {actionError.message}
            </div>
          )}

          {actionNotice !== null && (
            <div
              role="status"
              className="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-900"
            >
              {actionNotice}
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                Overhead Pool Rules ({dimensionType})
              </h3>
              {canEdit && (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleAddRule}
                    className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Add Rule
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy !== null}
                    onClick={() => void handleSaveRules()}
                    className="rounded bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {actionBusy === 'save' ? 'Saving Rules...' : 'Save Rules'}
                  </button>
                </div>
              )}
            </div>

            <div className="overflow-x-auto rounded border border-slate-200">
              <table className="min-w-full divide-y divide-slate-200 text-xs">
                <caption className="sr-only">Dimensional overhead allocation rules</caption>
                <thead className="bg-slate-50 text-left uppercase tracking-wide text-slate-600">
                  <tr>
                    <th scope="col" className="px-2.5 py-2">Rule Key</th>
                    <th scope="col" className="px-2.5 py-2">Account Pattern</th>
                    <th scope="col" className="px-2.5 py-2">Method</th>
                    <th scope="col" className="px-2.5 py-2 text-right">Pool Override</th>
                    <th scope="col" className="px-2.5 py-2">Active</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {activeDimRules.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-3 text-center text-slate-500">
                        No active allocation rules defined for {dimensionType}; overhead allocates as 0.00.
                      </td>
                    </tr>
                  ) : (
                    rulesDraft.map((rule, idx) =>
                      rule.dimensionType !== dimensionType ? null : (
                        <tr key={`${rule.ruleKey}-${String(idx)}`}>
                          <td className="px-2 py-1.5 font-mono">
                            {canEdit ? (
                              <input
                                type="text"
                                aria-label={`Rule key ${String(idx + 1)}`}
                                value={rule.ruleKey}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setRulesDraft((prev) =>
                                    prev.map((item, i) =>
                                      i === idx ? { ...item, ruleKey: val } : item,
                                    ),
                                  );
                                }}
                                className="w-32 rounded border border-slate-300 px-1.5 py-1 font-mono text-xs"
                              />
                            ) : (
                              rule.ruleKey
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono">
                            {canEdit ? (
                              <input
                                type="text"
                                aria-label={`Account pattern ${String(idx + 1)}`}
                                value={rule.sourceAccountPattern}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setRulesDraft((prev) =>
                                    prev.map((item, i) =>
                                      i === idx ? { ...item, sourceAccountPattern: val } : item,
                                    ),
                                  );
                                }}
                                className="w-28 rounded border border-slate-300 px-1.5 py-1 font-mono text-xs"
                              />
                            ) : (
                              rule.sourceAccountPattern
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {canEdit ? (
                              <select
                                aria-label={`Allocation method ${String(idx + 1)}`}
                                value={rule.allocationMethod}
                                onChange={(e) => {
                                  const val = e.target.value as AllocationMethod;
                                  setRulesDraft((prev) =>
                                    prev.map((item, i) =>
                                      i === idx ? { ...item, allocationMethod: val } : item,
                                    ),
                                  );
                                }}
                                className="rounded border border-slate-300 bg-white px-1.5 py-1 text-xs"
                              >
                                {METHOD_LABELS.map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {m.label}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              rule.allocationMethod
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono tabular-nums">
                            {canEdit ? (
                              <input
                                type="text"
                                aria-label={`Pool override ${String(idx + 1)}`}
                                placeholder="GL auto"
                                value={rule.poolAmountOverride ?? ''}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setRulesDraft((prev) =>
                                    prev.map((item, i) =>
                                      i === idx
                                        ? {
                                            ...item,
                                            poolAmountOverride: val.length > 0 ? val : null,
                                          }
                                        : item,
                                    ),
                                  );
                                }}
                                className="w-24 rounded border border-slate-300 px-1.5 py-1 text-right font-mono tabular-nums text-xs"
                              />
                            ) : (
                              rule.poolAmountOverride ?? 'GL balance'
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono">
                            {rule.active !== false ? 'active' : 'paused'}
                          </td>
                        </tr>
                      ),
                    )
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                Dimension Slices ({dimensionType})
              </h3>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleAddSlice}
                  className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Add Slice
                </button>
                <button
                  type="button"
                  disabled={actionBusy !== null}
                  onClick={() => void handleEvaluate()}
                  className="rounded bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {actionBusy === 'evaluate' ? 'Evaluating...' : 'Evaluate Dimensional Profitability'}
                </button>
              </div>
            </div>

            <div className="overflow-x-auto rounded border border-slate-200">
              <table className="min-w-full divide-y divide-slate-200 text-xs">
                <caption className="sr-only">Dimension slice revenues and weights</caption>
                <thead className="bg-slate-50 text-left uppercase tracking-wide text-slate-600">
                  <tr>
                    <th scope="col" className="px-2.5 py-2">Slice</th>
                    <th scope="col" className="px-2.5 py-2 text-right">Revenue</th>
                    <th scope="col" className="px-2.5 py-2 text-right">Direct Cost</th>
                    <th scope="col" className="px-2.5 py-2 text-right">Headcount Wt</th>
                    <th scope="col" className="px-2.5 py-2 text-right">Fixed % Wt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {slicesDraft.map((slice, idx) => (
                    <tr key={`${slice.dimensionValue}-${String(idx)}`}>
                      <td className="px-2 py-1.5">
                        <input
                          type="text"
                          aria-label={`Slice value ${String(idx + 1)}`}
                          value={slice.dimensionValue}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSlicesDraft((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, dimensionValue: val } : item,
                              ),
                            );
                          }}
                          className="w-28 rounded border border-slate-300 px-1.5 py-1 font-mono text-xs"
                        />
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        <input
                          type="text"
                          aria-label={`Slice revenue ${String(idx + 1)}`}
                          value={slice.revenue}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSlicesDraft((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, revenue: val } : item)),
                            );
                          }}
                          className="w-24 rounded border border-slate-300 px-1.5 py-1 text-right font-mono tabular-nums text-xs"
                        />
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        <input
                          type="text"
                          aria-label={`Slice direct cost ${String(idx + 1)}`}
                          value={slice.directCost}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSlicesDraft((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, directCost: val } : item,
                              ),
                            );
                          }}
                          className="w-24 rounded border border-slate-300 px-1.5 py-1 text-right font-mono tabular-nums text-xs"
                        />
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        <input
                          type="text"
                          aria-label={`Slice headcount weight ${String(idx + 1)}`}
                          value={slice.headcountWeight ?? ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSlicesDraft((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, headcountWeight: val } : item,
                              ),
                            );
                          }}
                          className="w-20 rounded border border-slate-300 px-1.5 py-1 text-right font-mono tabular-nums text-xs"
                        />
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        <input
                          type="text"
                          aria-label={`Slice fixed pct weight ${String(idx + 1)}`}
                          value={slice.fixedPctWeight ?? ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSlicesDraft((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, fixedPctWeight: val } : item,
                              ),
                            );
                          }}
                          className="w-20 rounded border border-slate-300 px-1.5 py-1 text-right font-mono tabular-nums text-xs"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {report !== null && (
            <div className="space-y-3 pt-2">
              {report.unallocatedGlOverhead !== null &&
                report.unallocatedGlOverhead !== '0.00' &&
                report.unallocatedGlOverhead !== '0' &&
                report.unallocatedGlOverhead !== '0.000' && (
                  <PartialBanner
                    detail={`Unallocated GL overhead reconciliation: ${report.unallocatedGlOverhead} of ${report.glOverheadPoolTotal ?? '0.00'} total GL expense remains unallocated outside active ${dimensionType} rules.`}
                  />
                )}

              <div className="overflow-x-auto rounded border border-slate-200">
                <table className="min-w-full divide-y divide-slate-200 text-xs">
                  <caption className="sr-only">
                    Dimensional profitability ranking and allocated overhead reconciliation
                  </caption>
                  <thead className="bg-slate-50 text-left uppercase tracking-wide text-slate-600">
                    <tr>
                      <th scope="col" className="px-3 py-2">Rank</th>
                      <th scope="col" className="px-3 py-2">Dimension</th>
                      <th scope="col" className="px-3 py-2 text-right">Revenue</th>
                      <th scope="col" className="px-3 py-2 text-right">Direct Cost</th>
                      <th scope="col" className="px-3 py-2 text-right">Gross Contrib</th>
                      <th scope="col" className="px-3 py-2 text-right">Gross %</th>
                      <th scope="col" className="px-3 py-2 text-right">Allocated OH</th>
                      <th scope="col" className="px-3 py-2 text-right">Net Contrib</th>
                      <th scope="col" className="px-3 py-2 text-right">Net %</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {report.rows.map((row) => (
                      <tr key={row.dimensionValue}>
                        <td className="px-3 py-2 font-mono tabular-nums text-slate-600">
                          #{String(row.rank)}
                        </td>
                        <th scope="row" className="px-3 py-2 text-left font-mono font-medium text-slate-900">
                          {row.dimensionValue}
                        </th>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                          {formatDisplayMoney(row.revenue)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                          {formatDisplayMoney(row.directCost)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                          {formatDisplayMoney(row.grossContribution)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600">
                          {row.grossMarginDisplay}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                          {formatDisplayMoney(row.allocatedOverhead)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-slate-900">
                          {formatDisplayMoney(row.netContribution)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">
                          {row.netMarginDisplay}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-slate-50 font-semibold text-slate-900">
                    <tr>
                      <th scope="row" colSpan={2} className="px-3 py-2 text-left">
                        Totals (Pool: {report.totalPoolAmount})
                      </th>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {formatDisplayMoney(report.totalRevenue)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {formatDisplayMoney(report.totalDirectCost)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {formatDisplayMoney(report.totalGrossContribution)}
                      </td>
                      <td className="px-3 py-2" />
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {formatDisplayMoney(report.totalAllocatedOverhead)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {formatDisplayMoney(report.totalNetContribution)}
                      </td>
                      <td className="px-3 py-2" />
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
