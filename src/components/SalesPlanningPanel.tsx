import { useCallback, useEffect, useState, type ReactElement } from 'react';
import {
  ApiClientError,
  createApiClient,
  type CommissionTierInput,
  type SalesCommitResponse,
  type SalesQuotaInput,
  type SalesWorkspaceResponse,
} from '../api/client.js';
import {
  InlineEmptyState,
  InlineErrorState,
  LoadingState,
  PartialBanner,
} from './StateFrame.js';

export interface SalesPlanningPanelProps {
  readonly companyId: string | null;
  readonly authToken: string | null;
  readonly fiscalYear: number;
  readonly forcedState?: 'loading' | 'empty' | 'error';
  readonly initialWorkspace?: SalesWorkspaceResponse | null;
  readonly onCommitted?: () => void;
  readonly onOpenImport?: () => void;
}

function formatServerAmount(raw: string): string {
  return raw.startsWith('-') ? `(${raw.slice(1)})` : raw;
}

const DEFAULT_TIERS: readonly CommissionTierInput[] = [
  { tierCode: 'T1_BASE', minAttainmentPct: '0.00', maxAttainmentPct: '100.00', commissionRate: '0.0800' },
  { tierCode: 'T2_ACCEL_1', minAttainmentPct: '100.00', maxAttainmentPct: '120.00', commissionRate: '0.1200' },
  { tierCode: 'T3_ACCEL_2', minAttainmentPct: '120.00', maxAttainmentPct: null, commissionRate: '0.1500' },
];

export function SalesPlanningPanel({
  companyId,
  authToken,
  fiscalYear,
  forcedState,
  initialWorkspace,
  onCommitted,
  onOpenImport,
}: SalesPlanningPanelProps): ReactElement {
  const [workspace, setWorkspace] = useState<SalesWorkspaceResponse | null>(
    initialWorkspace === undefined ? null : initialWorkspace,
  );
  const [quotasDraft, setQuotasDraft] = useState<SalesQuotaInput[]>(
    initialWorkspace ? initialWorkspace.quotas.map((q) => ({ ...q })) : [],
  );
  const [tiersDraft, setTiersDraft] = useState<CommissionTierInput[]>(
    initialWorkspace && initialWorkspace.tiers.length > 0
      ? initialWorkspace.tiers.map((t) => ({ ...t }))
      : DEFAULT_TIERS.map((t) => ({ ...t })),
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
      ? { code: 'SALES_LOAD_FAILED', message: 'Unable to load Sales quotas and commissions.' }
      : null,
  );
  const [dismissedEmpty, setDismissedEmpty] = useState(false);

  const [scenarioName, setScenarioName] = useState(`Sales Plan FY${String(fiscalYear)}`);
  const [scenarioKind, setScenarioKind] = useState<'budget' | 'forecast'>('forecast');
  const [actionBusy, setActionBusy] = useState<'quotas' | 'tiers' | 'commit' | null>(null);
  const [actionError, setActionError] = useState<{ code: string; message: string } | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [commitResult, setCommitResult] = useState<SalesCommitResponse | null>(null);

  const loadWorkspace = useCallback(async () => {
    if (!companyId || !authToken) return;
    setLoadState('loading');
    setLoadError(null);
    const client = createApiClient({ getToken: () => authToken });
    try {
      const ws = await client.getSalesWorkspace(companyId, { fiscalYear });
      setWorkspace(ws);
      setQuotasDraft(ws.quotas.map((q) => ({ ...q })));
      setTiersDraft(
        ws.tiers.length > 0 ? ws.tiers.map((t) => ({ ...t })) : DEFAULT_TIERS.map((t) => ({ ...t })),
      );
      setLoadState('idle');
    } catch (error: unknown) {
      setLoadState('error');
      setLoadError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'INTERNAL_ERROR',
              message: error instanceof Error ? error.message : 'Failed to load Sales workspace.',
            },
      );
    }
  }, [companyId, authToken, fiscalYear]);

  useEffect(() => {
    if (forcedState !== undefined || initialWorkspace !== undefined) return;
    if (!companyId || !authToken) return;
    void loadWorkspace();
  }, [forcedState, initialWorkspace, companyId, authToken, loadWorkspace]);

  if (forcedState === 'loading' || loadState === 'loading') {
    return (
      <section className="rounded-lg border border-slate-200 bg-white p-6" data-testid="sales-planning-panel">
        <LoadingState label="Loading Sales Quotas & Progressive Commission Accrual workspace..." />
      </section>
    );
  }

  if (forcedState === 'error' || loadState === 'error' || workspace === null) {
    return (
      <section className="rounded-lg border border-slate-200 bg-white p-6" data-testid="sales-planning-panel">
        <InlineErrorState
          code={loadError?.code ?? 'SALES_UNAVAILABLE'}
          message={loadError?.message ?? 'The Sales Quota module could not be loaded.'}
          onRetry={() => {
            void loadWorkspace();
          }}
        />
      </section>
    );
  }

  if (forcedState === 'empty' || (workspace.quotas.length === 0 && quotasDraft.length === 0 && !dismissedEmpty)) {
    return (
      <section className="rounded-lg border border-slate-200 bg-white p-6" data-testid="sales-planning-panel">
        <InlineEmptyState
          disclosure="No sales rep quotas have been configured for this workspace yet. Add reps to project ramped bookings and progressive commissions."
          ctaLabel="Configure Sales Quotas"
          onAction={() => {
            setDismissedEmpty(true);
            setQuotasDraft([
              {
                repCode: 'AE-01',
                repName: 'Enterprise AE',
                segment: 'Enterprise',
                entityCode: 'HQ',
                startPeriodCode: workspace.periods[0] ?? 'P01',
                rampMonths: 3,
                monthlyQuota: workspace.currencyScale === 0 ? '5000000' : '60000.00',
                attainmentRatio: '1.0000',
                bookingsByPeriod: {},
                revenueAccountCode:
                  workspace.availableAccounts.find((a) => a.statementLineKey.startsWith('pl.revenue'))
                    ?.code ?? '4000',
                commissionAccountCode:
                  workspace.availableAccounts.find((a) => a.statementLineKey === 'pl.opex.sm')?.code ??
                  '6300',
              },
            ]);
            if (onOpenImport !== undefined && forcedState === 'empty') {
              onOpenImport();
            }
          }}
        />
      </section>
    );
  }

  const isReadOnly = workspace.actorRole === 'viewer' || workspace.actorRole === 'reviewer';
  const isPartial =
    workspace.quotas.length > 0 && (workspace.tiers.length === 0 || workspace.computation === null);
  const comp = workspace.computation;

  async function handleSaveTiers(): Promise<void> {
    if (!companyId || !authToken) return;
    setActionBusy('tiers');
    setActionError(null);
    setActionNotice(null);
    try {
      const client = createApiClient({ getToken: () => authToken });
      await client.saveCommissionTiers(companyId, { tiers: tiersDraft });
      await loadWorkspace();
      setActionNotice('Commission tiers saved.');
    } catch (error: unknown) {
      setActionError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : { code: 'VALIDATION_FAILED', message: 'Failed to save commission tiers.' },
      );
    } finally {
      setActionBusy(null);
    }
  }

  async function handleSaveQuotas(): Promise<void> {
    if (!companyId || !authToken) return;
    setActionBusy('quotas');
    setActionError(null);
    setActionNotice(null);
    try {
      const client = createApiClient({ getToken: () => authToken });
      await client.saveSalesQuotas(companyId, { quotas: quotasDraft });
      await loadWorkspace();
      setActionNotice('Sales rep quotas saved.');
    } catch (error: unknown) {
      setActionError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : { code: 'VALIDATION_FAILED', message: 'Failed to save sales quotas.' },
      );
    } finally {
      setActionBusy(null);
    }
  }

  const activeWorkspace = workspace;

  async function handleCommit(): Promise<void> {
    if (!companyId || !authToken) return;
    setActionBusy('commit');
    setActionError(null);
    setActionNotice(null);
    try {
      const client = createApiClient({ getToken: () => authToken });
      const res = await client.commitSalesPlan(companyId, {
        scenarioName: scenarioName.trim(),
        scenarioKind,
        fiscalYear: activeWorkspace.fiscalYear,
        currencyDecimals: activeWorkspace.currencyScale,
      });
      setCommitResult(res);
      setActionNotice(
        `Committed ${res.lineCount} plan lines to "${res.scenarioName}" v${String(res.versionNo)}.`,
      );
      if (onCommitted !== undefined) {
        onCommitted();
      }
    } catch (error: unknown) {
      setActionError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : { code: 'COMMIT_FAILED', message: 'Failed to commit Sales plan to scenarios.' },
      );
    } finally {
      setActionBusy(null);
    }
  }

  return (
    <section
      className="space-y-5 rounded-lg border border-slate-200 bg-white p-6"
      data-testid="sales-planning-panel"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Sales Quotas &amp; Commission Accrual
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            Monthly capacity ramp, progressive attainment accelerators, and One-Engine plan commits
            ({workspace.baseCurrency}, FY{String(workspace.fiscalYear)}).
          </p>
        </div>
        <span className="rounded border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700">
          Role: {workspace.actorRole}
        </span>
      </div>

      {isReadOnly && (
        <PartialBanner detail={`Your role (${workspace.actorRole}) has read-only access to Sales Quotas & Commissions.`} />
      )}
      {isPartial && (
        <PartialBanner detail="Quotas are saved, but commission accelerator tiers must start at 0.00% before projections and plan commits can run." />
      )}
      {actionError !== null && (
        <InlineErrorState
          code={actionError.code}
          message={actionError.message}
          onRetry={() => setActionError(null)}
        />
      )}
      {actionNotice !== null && (
        <div className="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
          {actionNotice}
        </div>
      )}

      {comp !== null && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs font-medium text-slate-500">Total Effective Quota</p>
            <p className="mt-1 text-base font-semibold text-slate-900 tabular-nums">
              {formatServerAmount(comp.totalEffectiveQuota)}
            </p>
          </div>
          <div className="rounded border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs font-medium text-slate-500">Projected Bookings</p>
            <p className="mt-1 text-base font-semibold text-slate-900 tabular-nums">
              {formatServerAmount(comp.totalProjectedBookings)}
            </p>
          </div>
          <div className="rounded border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs font-medium text-slate-500">Commission Accrual</p>
            <p className="mt-1 text-base font-semibold text-slate-900 tabular-nums">
              {formatServerAmount(comp.totalCommissionAccrual)}
            </p>
          </div>
          <div className="rounded border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs font-medium text-slate-500">Blended Attainment</p>
            <p className="mt-1 text-base font-semibold text-slate-900 tabular-nums">
              {comp.blendedAttainmentDisplay}
            </p>
          </div>
        </div>
      )}

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-800">Rep Quota Roster</h3>
          {!isReadOnly && (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() =>
                  setQuotasDraft((prev) => [
                    ...prev,
                    {
                      repCode: `AE-${String(prev.length + 1).padStart(2, '0')}`,
                      repName: `Account Executive ${String(prev.length + 1)}`,
                      segment: 'Enterprise',
                      entityCode: 'HQ',
                      startPeriodCode: workspace.periods[0] ?? 'P01',
                      rampMonths: 3,
                      monthlyQuota: workspace.currencyScale === 0 ? '5000000' : '50000.00',
                      attainmentRatio: '1.0000',
                      bookingsByPeriod: {},
                      revenueAccountCode: '4000',
                      commissionAccountCode: '6300',
                    },
                  ])
                }
                className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Add Rep
              </button>
              <button
                type="button"
                disabled={actionBusy !== null}
                onClick={() => void handleSaveQuotas()}
                className="rounded bg-slate-900 px-3 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {actionBusy === 'quotas' ? 'Saving Quotas...' : 'Save Quotas'}
              </button>
            </div>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <th className="px-2 py-2 font-medium">Rep Code</th>
                <th className="px-2 py-2 font-medium">Name</th>
                <th className="px-2 py-2 font-medium">Start</th>
                <th className="px-2 py-2 font-medium">Ramp Mos</th>
                <th className="px-2 py-2 font-medium text-right">Monthly Quota</th>
                <th className="px-2 py-2 font-medium text-right">Attain Ratio</th>
                <th className="px-2 py-2 font-medium">Rev Acct</th>
                <th className="px-2 py-2 font-medium">Comm Acct</th>
                {!isReadOnly && <th className="px-2 py-2 font-medium">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {quotasDraft.map((rep, idx) => (
                <tr key={`${rep.repCode}-${String(idx)}`}>
                  <td className="px-2 py-1.5">
                    <input
                      type="text"
                      disabled={isReadOnly}
                      value={rep.repCode}
                      onChange={(e) => {
                        const val = e.target.value;
                        setQuotasDraft((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, repCode: val } : item)),
                        );
                      }}
                      className="w-20 rounded border border-slate-300 px-1.5 py-1 text-xs"
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    <input
                      type="text"
                      disabled={isReadOnly}
                      value={rep.repName}
                      onChange={(e) => {
                        const val = e.target.value;
                        setQuotasDraft((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, repName: val } : item)),
                        );
                      }}
                      className="w-32 rounded border border-slate-300 px-1.5 py-1 text-xs"
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    <select
                      disabled={isReadOnly}
                      value={rep.startPeriodCode}
                      onChange={(e) => {
                        const val = e.target.value;
                        setQuotasDraft((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, startPeriodCode: val } : item,
                          ),
                        );
                      }}
                      className="rounded border border-slate-300 px-1.5 py-1 text-xs"
                    >
                      {workspace.periods.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-2 py-1.5">
                    <input
                      type="number"
                      min={0}
                      max={60}
                      disabled={isReadOnly}
                      value={rep.rampMonths}
                      onChange={(e) => {
                        const val = Number.parseInt(e.target.value || '0', 10);
                        setQuotasDraft((prev) =>
                          prev.map((item, i) =>
                            i === idx
                              ? { ...item, rampMonths: Number.isFinite(val) ? val : 0 }
                              : item,
                          ),
                        );
                      }}
                      className="w-16 rounded border border-slate-300 px-1.5 py-1 text-right text-xs tabular-nums"
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    <input
                      type="text"
                      disabled={isReadOnly}
                      value={rep.monthlyQuota}
                      onChange={(e) => {
                        const val = e.target.value;
                        setQuotasDraft((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, monthlyQuota: val } : item)),
                        );
                      }}
                      className="w-24 rounded border border-slate-300 px-1.5 py-1 text-right text-xs tabular-nums"
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    <input
                      type="text"
                      disabled={isReadOnly}
                      value={rep.attainmentRatio}
                      onChange={(e) => {
                        const val = e.target.value;
                        setQuotasDraft((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, attainmentRatio: val } : item,
                          ),
                        );
                      }}
                      className="w-20 rounded border border-slate-300 px-1.5 py-1 text-right text-xs tabular-nums"
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    <input
                      type="text"
                      disabled={isReadOnly}
                      value={rep.revenueAccountCode}
                      onChange={(e) => {
                        const val = e.target.value;
                        setQuotasDraft((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, revenueAccountCode: val } : item,
                          ),
                        );
                      }}
                      className="w-16 rounded border border-slate-300 px-1.5 py-1 text-xs tabular-nums"
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    <input
                      type="text"
                      disabled={isReadOnly}
                      value={rep.commissionAccountCode}
                      onChange={(e) => {
                        const val = e.target.value;
                        setQuotasDraft((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, commissionAccountCode: val } : item,
                          ),
                        );
                      }}
                      className="w-16 rounded border border-slate-300 px-1.5 py-1 text-xs tabular-nums"
                    />
                  </td>
                  {!isReadOnly && (
                    <td className="px-2 py-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setQuotasDraft((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="rounded border border-slate-300 px-2 py-0.5 text-xs text-slate-600 hover:bg-slate-50"
                      >
                        Remove
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="space-y-2 border-t border-slate-200 pt-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-800">Commission Accelerator Tiers</h3>
          {!isReadOnly && (
            <button
              type="button"
              disabled={actionBusy !== null}
              onClick={() => void handleSaveTiers()}
              className="rounded border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              {actionBusy === 'tiers' ? 'Saving Tiers...' : 'Save Commission Tiers'}
            </button>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <th className="px-2 py-1.5 font-medium">Tier Code</th>
                <th className="px-2 py-1.5 font-medium text-right">Min Attainment %</th>
                <th className="px-2 py-1.5 font-medium text-right">Max Attainment %</th>
                <th className="px-2 py-1.5 font-medium text-right">Commission Rate</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {tiersDraft.map((tier, idx) => (
                <tr key={`${tier.tierCode}-${String(idx)}`}>
                  <td className="px-2 py-1.5 font-medium text-slate-800">{tier.tierCode}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{tier.minAttainmentPct}%</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">
                    {tier.maxAttainmentPct === null ? 'Uncapped' : `${tier.maxAttainmentPct}%`}
                  </td>
                  <td className="px-2 py-1.5 text-right">
                    <input
                      type="text"
                      disabled={isReadOnly}
                      value={tier.commissionRate}
                      onChange={(e) => {
                        const val = e.target.value;
                        setTiersDraft((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, commissionRate: val } : item,
                          ),
                        );
                      }}
                      className="w-20 rounded border border-slate-300 px-1.5 py-1 text-right text-xs tabular-nums"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {!isReadOnly && (
        <div className="flex flex-wrap items-end gap-3 border-t border-slate-200 pt-4">
          <div>
            <label htmlFor="sales-commit-scenario" className="block text-xs font-medium text-slate-600">
              Target Scenario Name
            </label>
            <input
              id="sales-commit-scenario"
              type="text"
              value={scenarioName}
              onChange={(e) => setScenarioName(e.target.value)}
              className="mt-1 rounded border border-slate-300 px-2.5 py-1.5 text-xs"
            />
          </div>
          <div>
            <label htmlFor="sales-commit-kind" className="block text-xs font-medium text-slate-600">
              Scenario Kind
            </label>
            <select
              id="sales-commit-kind"
              value={scenarioKind}
              onChange={(e) => setScenarioKind(e.target.value === 'budget' ? 'budget' : 'forecast')}
              className="mt-1 rounded border border-slate-300 px-2.5 py-1.5 text-xs"
            >
              <option value="forecast">Forecast</option>
              <option value="budget">Budget</option>
            </select>
          </div>
          <button
            type="button"
            disabled={actionBusy !== null || workspace.quotas.length === 0 || workspace.tiers.length === 0}
            onClick={() => void handleCommit()}
            className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {actionBusy === 'commit' ? 'Committing to Plan...' : 'Commit Sales Plan to Scenario'}
          </button>
          {commitResult !== null && (
            <span className="text-xs text-slate-700 tabular-nums">
              Committed {commitResult.totalBookingsCommitted} bookings /{' '}
              {commitResult.totalCommissionsCommitted} commissions
            </span>
          )}
        </div>
      )}

      {comp !== null && comp.rows.length > 0 && (
        <div className="space-y-2 border-t border-slate-200 pt-4">
          <h3 className="text-sm font-semibold text-slate-800">
            Period Projection Schedule (Server-Computed)
          </h3>
          <div className="max-h-64 overflow-auto">
            <table className="min-w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="px-2 py-1.5 font-medium">Rep</th>
                  <th className="px-2 py-1.5 font-medium">Period</th>
                  <th className="px-2 py-1.5 font-medium text-right">Ramp</th>
                  <th className="px-2 py-1.5 font-medium text-right">Effective Quota</th>
                  <th className="px-2 py-1.5 font-medium text-right">Projected Bookings</th>
                  <th className="px-2 py-1.5 font-medium text-right">Attainment</th>
                  <th className="px-2 py-1.5 font-medium text-right">Commission</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {comp.rows.map((row) => (
                  <tr key={`${row.repCode}-${row.periodCode}`}>
                    <td className="px-2 py-1 font-medium text-slate-800">{row.repCode}</td>
                    <td className="px-2 py-1 tabular-nums">{row.periodCode}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{row.rampFactor}</td>
                    <td className="px-2 py-1 text-right tabular-nums">
                      {formatServerAmount(row.effectiveQuota)}
                    </td>
                    <td className="px-2 py-1 text-right tabular-nums">
                      {formatServerAmount(row.projectedBookings)}
                    </td>
                    <td className="px-2 py-1 text-right tabular-nums">{row.attainmentDisplay}</td>
                    <td className="px-2 py-1 text-right tabular-nums">
                      {formatServerAmount(row.commissionAccrual)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
