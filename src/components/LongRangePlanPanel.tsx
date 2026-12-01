import { useCallback, useEffect, useState, type ReactElement } from 'react';
import {
  ApiClientError,
  createApiClient,
  type LrpHorizonYears,
  type LrpOpeningBalanceSheet,
  type LrpStoredPlanSummary,
  type LrpWorkspaceResponse,
  type LrpYearAssumptionInput,
} from '../api/client.js';
import {
  InlineEmptyState,
  InlineErrorState,
  LoadingState,
  PartialBanner,
} from './StateFrame.js';

export interface LongRangePlanPanelProps {
  readonly companyId: string | null;
  readonly authToken: string | null;
  readonly forcedState?: 'loading' | 'empty' | 'error';
  readonly initialWorkspace?: LrpWorkspaceResponse | null;
  readonly onOpenImport?: () => void;
}

function buildYearAssumptions(
  baseFiscalYear: number,
  horizonYears: LrpHorizonYears,
  existing: readonly LrpYearAssumptionInput[],
  currencyScale: 0 | 2 | 3,
): LrpYearAssumptionInput[] {
  const zeroScaled = currencyScale === 0 ? '0' : currencyScale === 3 ? '0.000' : '0.00';
  const fallback: LrpYearAssumptionInput = existing[existing.length - 1] ?? {
    fiscalYear: baseFiscalYear + 1,
    revenueGrowthRate: '0.10',
    cogsPctRevenue: '0.40',
    opexPctRevenue: '0.30',
    depreciationPctGrossPpe: '0.10',
    interestRate: '0.05',
    taxRate: '0.25',
    workingCapitalPctRevenue: '0.10',
    capexPctRevenue: '0.08',
    netDebtIssuance: zeroScaled,
    equityIssuance: zeroScaled,
    dividends: zeroScaled,
  };
  return Array.from({ length: horizonYears }, (_, index) => {
    const prior = existing[index] ?? fallback;
    return {
      ...prior,
      fiscalYear: baseFiscalYear + index + 1,
      equityIssuance: prior.equityIssuance ?? zeroScaled,
      dividends: prior.dividends ?? zeroScaled,
    };
  });
}

function statusBadgeClasses(status: LrpStoredPlanSummary['status']): string {
  if (status === 'locked') return 'border-slate-300 bg-slate-800 text-white';
  if (status === 'approved') return 'border-emerald-300 bg-emerald-50 text-emerald-900';
  return 'border-amber-300 bg-amber-50 text-amber-900';
}

export function LongRangePlanPanel({
  companyId,
  authToken,
  forcedState,
  initialWorkspace,
  onOpenImport,
}: LongRangePlanPanelProps): ReactElement {
  const [workspace, setWorkspace] = useState<LrpWorkspaceResponse | null>(
    initialWorkspace === undefined ? null : initialWorkspace,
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
      ? { code: 'LRP_LOAD_FAILED', message: 'Unable to load Long-Range Plan workspace.' }
      : null,
  );

  const initialPlan = initialWorkspace?.activePlan ?? null;
  const initialOb =
    initialPlan?.openingBalanceSheet ?? initialWorkspace?.defaultOpeningBalanceSheet ?? null;

  const [editingDraft, setEditingDraft] = useState<boolean>(initialPlan !== null);
  const [planName, setPlanName] = useState<string>(initialPlan?.planName ?? '3-5Yr Strategic Plan');
  const [horizonYears, setHorizonYears] = useState<LrpHorizonYears>(initialPlan?.horizonYears ?? 3);
  const [openingBs, setOpeningBs] = useState<LrpOpeningBalanceSheet | null>(initialOb);
  const [assumptions, setAssumptions] = useState<LrpYearAssumptionInput[]>(() =>
    initialOb
      ? buildYearAssumptions(
          initialOb.baseFiscalYear,
          initialPlan?.horizonYears ?? 3,
          initialPlan?.assumptions ?? [],
          initialWorkspace?.currencyScale ?? 2,
        )
      : [],
  );

  const [actionBusy, setActionBusy] = useState<'save' | 'approve' | 'lock' | null>(null);
  const [actionError, setActionError] = useState<{ code: string; message: string } | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const applyWorkspace = useCallback((ws: LrpWorkspaceResponse) => {
    setWorkspace(ws);
    const plan = ws.activePlan;
    const ob = plan?.openingBalanceSheet ?? ws.defaultOpeningBalanceSheet;
    setPlanName(plan?.planName ?? '3-5Yr Strategic Plan');
    setHorizonYears(plan?.horizonYears ?? 3);
    setOpeningBs(ob);
    setAssumptions(
      buildYearAssumptions(
        ob.baseFiscalYear,
        plan?.horizonYears ?? 3,
        plan?.assumptions ?? [],
        ws.currencyScale,
      ),
    );
    setEditingDraft(plan !== null);
  }, []);

  const loadWorkspace = useCallback(async () => {
    if (!companyId || !authToken) return;
    setLoadState('loading');
    setLoadError(null);
    const client = createApiClient({ getToken: () => authToken });
    try {
      const ws = await client.getLongRangePlan(companyId);
      applyWorkspace(ws);
      setLoadState('idle');
    } catch (error: unknown) {
      setLoadState('error');
      setLoadError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'INTERNAL_ERROR',
              message: error instanceof Error ? error.message : 'Failed to load Long-Range Plan.',
            },
      );
    }
  }, [companyId, authToken, applyWorkspace]);

  useEffect(() => {
    if (forcedState !== undefined || initialWorkspace !== undefined) return;
    if (!companyId || !authToken) return;
    void loadWorkspace();
  }, [forcedState, initialWorkspace, companyId, authToken, loadWorkspace]);

  if (forcedState === 'loading' || loadState === 'loading') {
    return (
      <section className="rounded-lg border border-slate-200 bg-white p-6" data-testid="lrp-panel">
        <LoadingState label="Loading 3-5Yr Long-Range Plan and cited MD&A bridge..." />
      </section>
    );
  }

  if (forcedState === 'error' || loadState === 'error' || workspace === null || openingBs === null) {
    return (
      <section className="rounded-lg border border-slate-200 bg-white p-6" data-testid="lrp-panel">
        <InlineErrorState
          code={loadError?.code ?? 'LRP_LOAD_FAILED'}
          message={loadError?.message ?? 'Unable to load Long-Range Plan workspace.'}
          onRetry={() => void loadWorkspace()}
        />
      </section>
    );
  }

  const activePlan = workspace.activePlan;
  const canAuthor =
    (workspace.actorRole === 'owner' || workspace.actorRole === 'editor') &&
    activePlan?.status !== 'locked';
  const canApprove =
    workspace.actorRole === 'owner' || workspace.actorRole === 'reviewer';

  if (forcedState === 'empty' || (activePlan === null && !editingDraft)) {
    return (
      <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-6" data-testid="lrp-panel">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Long-Range Plan (3–5Yr) &amp; MD&amp;A Bridge</h2>
            <p className="text-xs text-slate-600">
              Articulating 3–5Yr financial statements with zero plug accounts and `[cite:lrp:...]` MD&amp;A traces.
            </p>
          </div>
          <span className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-xs text-slate-700">
            {workspace.baseCurrency}
          </span>
        </div>
        <InlineEmptyState
          disclosure="No 3–5Yr Long-Range Plan has been saved yet. Start from your company's GL opening balance sheet to project 3, 4, or 5 articulating years."
          ctaLabel={
            workspace.actorRole === 'owner' || workspace.actorRole === 'editor'
              ? 'Create 3–5Yr Long-Range Plan'
              : 'Import GL Actuals First'
          }
          onAction={() => {
            if (workspace.actorRole === 'owner' || workspace.actorRole === 'editor') {
              setEditingDraft(true);
            } else {
              onOpenImport?.();
            }
          }}
        />
      </section>
    );
  }

  const handleHorizonChange = (nextHorizon: LrpHorizonYears): void => {
    setHorizonYears(nextHorizon);
    setAssumptions((prev) =>
      buildYearAssumptions(openingBs.baseFiscalYear, nextHorizon, prev, workspace.currencyScale),
    );
  };

  const handleOpeningFieldChange = (
    field: keyof Omit<LrpOpeningBalanceSheet, 'baseFiscalYear'>,
    value: string,
  ): void => {
    setOpeningBs((prev) => (prev ? { ...prev, [field]: value } : prev));
  };

  const handleAssumptionChange = (
    index: number,
    field: keyof Omit<LrpYearAssumptionInput, 'fiscalYear'>,
    value: string,
  ): void => {
    setAssumptions((prev) =>
      prev.map((row, idx) => (idx === index ? { ...row, [field]: value } : row)),
    );
  };

  const handleSavePlan = async (): Promise<void> => {
    if (!companyId || !authToken) return;
    setActionBusy('save');
    setActionError(null);
    setActionNotice(null);
    const client = createApiClient({ getToken: () => authToken });
    try {
      const saved = await client.saveLongRangePlan(companyId, {
        planName,
        horizonYears,
        openingBalanceSheet: openingBs,
        assumptions,
      });
      setWorkspace((prev) => (prev ? { ...prev, activePlan: saved } : prev));
      setActionNotice(`Saved ${String(saved.horizonYears)}Yr plan "${saved.planName}" as draft (A-(L+E) = ${saved.evaluation.years[0]?.imbalance ?? '0.00'}).`);
    } catch (error: unknown) {
      setActionError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'VALIDATION_FAILED',
              message: error instanceof Error ? error.message : 'Unable to save Long-Range Plan.',
            },
      );
    } finally {
      setActionBusy(null);
    }
  };

  const handleTransitionStatus = async (targetStatus: 'approved' | 'locked'): Promise<void> => {
    if (!companyId || !authToken || !activePlan) return;
    setActionBusy(targetStatus === 'locked' ? 'lock' : 'approve');
    setActionError(null);
    setActionNotice(null);
    const client = createApiClient({ getToken: () => authToken });
    try {
      const updated = await client.approveLongRangePlan(companyId, activePlan.id, {
        targetStatus,
      });
      setWorkspace((prev) => (prev ? { ...prev, activePlan: updated } : prev));
      setActionNotice(
        targetStatus === 'approved'
          ? 'Long-Range Plan approved and enabled for Board Pack XLSX/PDF/PPTX exports.'
          : 'Long-Range Plan locked against edits.',
      );
    } catch (error: unknown) {
      setActionError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'TENANT_FORBIDDEN',
              message: error instanceof Error ? error.message : 'Unable to update LRP status.',
            },
      );
    } finally {
      setActionBusy(null);
    }
  };

  const evalReport = activePlan?.evaluation ?? null;

  return (
    <section
      className="space-y-5 rounded-lg border border-slate-200 bg-white p-6"
      data-testid="lrp-panel"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Long-Range Plan (3–5Yr) &amp; Cited MD&amp;A Bridge
          </h2>
          <p className="text-xs text-slate-600">
            Plug-free multi-year P&amp;L, Balance Sheet, and Indirect Cash Flow roll-forward computed by /core.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {([3, 4, 5] as const).map((yr) => (
            <button
              key={yr}
              type="button"
              disabled={!canAuthor || actionBusy !== null}
              onClick={() => handleHorizonChange(yr)}
              className={`rounded border px-3 py-1.5 text-xs font-medium ${
                horizonYears === yr
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              } disabled:cursor-not-allowed disabled:opacity-60`}
            >
              {yr}Yr
            </button>
          ))}
          {activePlan !== null && (
            <span
              className={`rounded border px-2.5 py-1 text-xs font-semibold uppercase tracking-wide ${statusBadgeClasses(activePlan.status)}`}
            >
              {activePlan.status}
            </span>
          )}
          <span className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-xs text-slate-700">
            {workspace.baseCurrency}
          </span>
        </div>
      </div>

      {workspace.actorRole === 'viewer' || workspace.actorRole === 'reviewer' ? (
        <PartialBanner
          detail={`Your role ("${workspace.actorRole}") has read-only access to Long-Range Plan assumptions. ${workspace.actorRole === 'reviewer' ? 'You may approve or lock draft plans.' : 'Owner or editor access is required to edit assumptions.'}`}
        />
      ) : null}

      {activePlan?.status === 'draft' && (
        <PartialBanner detail="This Long-Range Plan is in draft status and is excluded from Board Pack exports until approved by an owner or reviewer." />
      )}

      {actionError !== null && (
        <InlineErrorState
          code={actionError.code}
          message={actionError.message}
          onRetry={() => setActionError(null)}
        />
      )}

      {actionNotice !== null && (
        <div
          role="status"
          className="rounded border border-emerald-300 bg-emerald-50 px-4 py-2 text-xs font-medium text-emerald-900"
        >
          {actionNotice}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 rounded border border-slate-200 bg-slate-50 p-4 md:grid-cols-3">
        <div className="md:col-span-3">
          <label htmlFor="lrp-plan-name" className="block text-xs font-medium text-slate-700">
            Plan Name
          </label>
          <input
            id="lrp-plan-name"
            type="text"
            value={planName}
            disabled={!canAuthor}
            onChange={(e) => setPlanName(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 disabled:bg-slate-100"
          />
        </div>

        {(
          [
            ['baseRevenue', `FY${String(openingBs.baseFiscalYear)} Base Revenue`],
            ['cash', 'Opening Cash'],
            ['workingCapital', 'Opening Working Capital'],
            ['grossPpe', 'Opening Gross PP&E'],
            ['accumDepr', 'Opening Accum. Depr.'],
            ['debt', 'Opening Debt'],
            ['commonStock', 'Opening Common Stock'],
            ['retainedEarnings', 'Opening Retained Earnings'],
          ] as const
        ).map(([field, label]) => (
          <div key={field}>
            <label htmlFor={`lrp-ob-${field}`} className="block text-xs font-medium text-slate-600">
              {label}
            </label>
            <input
              id={`lrp-ob-${field}`}
              type="text"
              value={openingBs[field]}
              disabled={!canAuthor}
              onChange={(e) => handleOpeningFieldChange(field, e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 disabled:bg-slate-100"
            />
          </div>
        ))}
      </div>

      <div className="overflow-x-auto rounded border border-slate-200">
        <table className="min-w-full divide-y divide-slate-200 text-xs">
          <thead className="bg-slate-50 text-left font-semibold text-slate-700">
            <tr>
              <th className="px-3 py-2">Fiscal Year</th>
              <th className="px-3 py-2 text-right">Rev Growth</th>
              <th className="px-3 py-2 text-right">COGS %</th>
              <th className="px-3 py-2 text-right">OpEx %</th>
              <th className="px-3 py-2 text-right">Depr % PP&amp;E</th>
              <th className="px-3 py-2 text-right">Tax Rate</th>
              <th className="px-3 py-2 text-right">WC % Rev</th>
              <th className="px-3 py-2 text-right">CapEx % Rev</th>
              <th className="px-3 py-2 text-right">Net Debt Delta</th>
              <th className="px-3 py-2 text-right">Dividends</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 bg-white">
            {assumptions.map((row, idx) => (
              <tr key={row.fiscalYear}>
                <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                  FY{row.fiscalYear}
                </td>
                {(
                  [
                    'revenueGrowthRate',
                    'cogsPctRevenue',
                    'opexPctRevenue',
                    'depreciationPctGrossPpe',
                    'taxRate',
                    'workingCapitalPctRevenue',
                    'capexPctRevenue',
                    'netDebtIssuance',
                    'dividends',
                  ] as const
                ).map((field) => (
                  <td key={field} className="px-2 py-1.5">
                    <input
                      aria-label={`FY${row.fiscalYear} ${field}`}
                      type="text"
                      value={row[field] ?? '0.00'}
                      disabled={!canAuthor}
                      onChange={(e) => handleAssumptionChange(idx, field, e.target.value)}
                      className="w-20 rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono tabular-nums text-slate-900 disabled:bg-slate-100"
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {canAuthor && (
          <button
            type="button"
            disabled={actionBusy !== null}
            onClick={() => void handleSavePlan()}
            className="rounded bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {actionBusy === 'save' ? 'Computing & Saving...' : 'Save & Compute LRP'}
          </button>
        )}
        {canApprove && activePlan?.status === 'draft' && (
          <button
            type="button"
            disabled={actionBusy !== null}
            onClick={() => void handleTransitionStatus('approved')}
            className="rounded bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
          >
            {actionBusy === 'approve' ? 'Approving...' : 'Approve LRP'}
          </button>
        )}
        {canApprove && activePlan?.status === 'approved' && (
          <button
            type="button"
            disabled={actionBusy !== null}
            onClick={() => void handleTransitionStatus('locked')}
            className="rounded border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            {actionBusy === 'lock' ? 'Locking...' : 'Lock LRP'}
          </button>
        )}
      </div>

      {evalReport !== null && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <div className="rounded border border-slate-200 bg-slate-50 p-3">
              <div className="text-[11px] uppercase tracking-wide text-slate-500">Revenue CAGR</div>
              <div className="mt-1 font-mono text-base font-semibold tabular-nums text-slate-900">
                {evalReport.revenueCagrDisplay}
              </div>
            </div>
            <div className="rounded border border-slate-200 bg-slate-50 p-3">
              <div className="text-[11px] uppercase tracking-wide text-slate-500">
                Cumulative EBITDA
              </div>
              <div className="mt-1 font-mono text-base font-semibold tabular-nums text-slate-900">
                {evalReport.totalCumulativeEbitda}
              </div>
            </div>
            <div className="rounded border border-slate-200 bg-slate-50 p-3">
              <div className="text-[11px] uppercase tracking-wide text-slate-500">
                Terminal Ending Cash
              </div>
              <div className="mt-1 font-mono text-base font-semibold tabular-nums text-slate-900">
                {evalReport.terminalEndingCash}
              </div>
            </div>
            <div className="rounded border border-slate-200 bg-slate-50 p-3">
              <div className="text-[11px] uppercase tracking-wide text-slate-500">
                Balance Sheet Check
              </div>
              <div
                className={`mt-1 font-mono text-base font-semibold tabular-nums ${
                  evalReport.allYearsArticulate ? 'text-emerald-800' : 'text-red-800'
                }`}
              >
                {evalReport.allYearsArticulate
                  ? `A - (L+E) = ${evalReport.years[0]?.imbalance ?? '0.00'}`
                  : 'Imbalance detected'}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto rounded border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <caption className="sr-only">Articulating multi-year Long-Range Plan grid</caption>
              <thead className="bg-slate-50 text-left font-semibold text-slate-700">
                <tr>
                  <th className="px-3 py-2">Line Item</th>
                  {evalReport.years.map((yr) => (
                    <th key={yr.fiscalYear} className="px-3 py-2 text-right font-mono tabular-nums">
                      FY{yr.fiscalYear}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {(
                  [
                    ['revenue', 'Revenue'],
                    ['grossProfit', 'Gross Profit'],
                    ['ebitda', 'EBITDA'],
                    ['depreciation', 'Depreciation'],
                    ['netIncome', 'Net Income'],
                    ['operatingCashFlow', 'Operating Cash Flow'],
                    ['freeCashFlow', 'Free Cash Flow'],
                    ['endingCash', 'Ending Cash'],
                    ['netPpe', 'Net PP&E'],
                    ['totalAssets', 'Total Assets'],
                    ['totalLiabilities', 'Total Liabilities'],
                    ['totalEquity', 'Total Equity'],
                    ['imbalance', 'A - (L+E) Check'],
                  ] as const
                ).map(([field, label]) => (
                  <tr key={field}>
                    <th scope="row" className="px-3 py-2 text-left font-medium text-slate-700">
                      {label}
                    </th>
                    {evalReport.years.map((yr) => (
                      <td
                        key={`${field}-${yr.fiscalYear}`}
                        className="px-3 py-2 text-right font-mono tabular-nums text-slate-900"
                      >
                        {yr[field]}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="space-y-2 rounded border border-slate-200 bg-slate-50 p-4">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
              Cited MD&amp;A Revenue &amp; Cash Bridge
            </h3>
            <ul className="space-y-1.5 text-xs text-slate-800">
              {evalReport.mdaBridge.map((step) => (
                <li key={step.stepKey} className="rounded border border-slate-200 bg-white px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">{step.label}</span>
                    <span className="rounded border border-slate-200 bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-700">
                      {step.citationToken}
                    </span>
                  </div>
                  <p className="mt-1 text-slate-700">{step.sentence}</p>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
