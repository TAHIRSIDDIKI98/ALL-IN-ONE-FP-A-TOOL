import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react';
import {
  ApiClientError,
  createApiClient,
  type AssetClass,
  type CapexAssetInput,
  type CapexAssetScheduleSummary,
  type CapexCommitResponse,
  type CapexMethod,
  type CompanyWorkspace,
} from '../api/client.js';
import {
  InlineEmptyState,
  InlineErrorState,
  LoadingState,
  PartialBanner,
} from './StateFrame.js';

export interface CapexPanelProps {
  readonly companyId: string;
  readonly authToken: string;
  readonly periodCode: string;
  readonly actorRole?: 'owner' | 'editor' | 'reviewer' | 'viewer';
  readonly forcedState?: 'loading' | 'empty' | 'error';
  readonly initialWorkspace?: CompanyWorkspace | null;
  readonly initialAssets?: readonly CapexAssetInput[];
  readonly initialSchedules?: readonly CapexAssetScheduleSummary[];
  readonly initialCommitSummary?: CapexCommitResponse | null;
  readonly onOpenImport?: () => void;
}

export function CapexPanel({
  companyId,
  authToken,
  periodCode,
  actorRole = 'owner',
  forcedState,
  initialWorkspace,
  initialAssets,
  initialSchedules,
  initialCommitSummary,
  onOpenImport,
}: CapexPanelProps): ReactElement {
  const [workspace, setWorkspace] = useState<CompanyWorkspace | null>(
    initialWorkspace === undefined ? null : initialWorkspace,
  );
  const [assets, setAssets] = useState<readonly CapexAssetInput[]>(initialAssets ?? []);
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
      ? { code: 'CAPEX_LOAD_FAILED', message: 'Unable to load CapEx workspace.' }
      : null,
  );
  const [dismissedEmpty, setDismissedEmpty] = useState(false);

  const [scheduleSummaries, setScheduleSummaries] = useState<readonly CapexAssetScheduleSummary[]>(
    initialSchedules ?? [],
  );
  const [commitSummary, setCommitSummary] = useState<CapexCommitResponse | null>(
    initialCommitSummary ?? null,
  );
  const [actionBusy, setActionBusy] = useState<'save' | 'preview' | 'commit' | null>(null);
  const [actionError, setActionError] = useState<{ code: string; message: string } | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // Form state
  const [formAssetCode, setFormAssetCode] = useState('AST-001');
  const [formDescription, setFormDescription] = useState('Server Cluster Alpha');
  const [formAssetClass, setFormAssetClass] = useState<AssetClass>('it_hardware');
  const [formEntityCode, setFormEntityCode] = useState('ENT-1');
  const [formInServicePeriod, setFormInServicePeriod] = useState(periodCode);
  const [formUsefulLife, setFormUsefulLife] = useState(36);
  const [formMethod, setFormMethod] = useState<CapexMethod>('straight_line');
  const [formCostGross, setFormCostGross] = useState('50000.00');
  const [formSalvageValue, setFormSalvageValue] = useState('5000.00');
  const [formAccumOpening, setFormAccumOpening] = useState('0.00');
  const [formDisposalPeriod, setFormDisposalPeriod] = useState<string>('');
  const [formDisposalProceeds, setFormDisposalProceeds] = useState<string>('0.00');

  const loadData = useCallback(async () => {
    setLoadState('loading');
    setLoadError(null);
    const client = createApiClient({ getToken: () => authToken });
    try {
      const [ws, assetList] = await Promise.all([
        client.getCompanyWorkspace(companyId),
        client.listCapexAssets(companyId),
      ]);
      setWorkspace(ws);
      setAssets(assetList);
      const firstPeriod = ws.periods[0];
      const firstEntity = ws.entities[0];
      if (firstPeriod !== undefined && formInServicePeriod === periodCode) {
        setFormInServicePeriod(firstPeriod.code);
      }
      if (firstEntity !== undefined) {
        setFormEntityCode(firstEntity.code);
      }
      setLoadState('idle');
    } catch (error: unknown) {
      setLoadState('error');
      setLoadError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'INTERNAL_ERROR',
              message: error instanceof Error ? error.message : 'Failed to load CapEx data.',
            },
      );
    }
  }, [companyId, authToken, periodCode, formInServicePeriod]);

  useEffect(() => {
    if (forcedState !== undefined || initialWorkspace !== undefined) return;
    void loadData();
  }, [forcedState, initialWorkspace, loadData]);

  if (forcedState === 'loading' || loadState === 'loading') {
    return (
      <div role="tabpanel" aria-label="CapEx and Depreciation view" data-testid="capex-panel">
        <LoadingState label="Loading CapEx operating module assets and depreciation schedules..." />
      </div>
    );
  }

  if (forcedState === 'error' || loadState === 'error' || workspace === null) {
    return (
      <div role="tabpanel" aria-label="CapEx and Depreciation view" data-testid="capex-panel">
        <InlineErrorState
          code={loadError?.code ?? 'CAPEX_UNAVAILABLE'}
          message={loadError?.message ?? 'The CapEx module could not be loaded.'}
          onRetry={() => {
            void loadData();
          }}
        />
      </div>
    );
  }

  if (forcedState === 'empty' || (assets.length === 0 && !dismissedEmpty)) {
    return (
      <div role="tabpanel" aria-label="CapEx and Depreciation view" data-testid="capex-panel">
        <InlineEmptyState
          disclosure="No CapEx assets have been registered for this company workspace yet."
          ctaLabel="Register First CapEx Asset"
          onAction={() => {
            setDismissedEmpty(true);
            if (onOpenImport !== undefined && forcedState === 'empty') {
              onOpenImport();
            }
          }}
        />
      </div>
    );
  }

  const canEdit = actorRole === 'owner' || actorRole === 'editor';
  const periods = workspace.periods.filter((p) => !p.isAdjustment).map((p) => p.code);

  const handleCreateAsset = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setActionBusy('save');
    setActionError(null);
    setActionNotice(null);

    const client = createApiClient({ getToken: () => authToken });
    try {
      const created = await client.createCapexAsset(companyId, {
        id: crypto.randomUUID(),
        companyId,
        assetCode: formAssetCode.trim(),
        description: formDescription.trim(),
        assetClass: formAssetClass,
        entityCode: formEntityCode.trim(),
        departmentCode: null,
        inServicePeriodCode: formInServicePeriod,
        usefulLifeMonths: formUsefulLife,
        method: formMethod,
        costGross: formCostGross.trim(),
        salvageValue: formSalvageValue.trim(),
        accumDeprOpening: formAccumOpening.trim(),
        disposalPeriodCode: formDisposalPeriod.trim().length > 0 ? formDisposalPeriod.trim() : null,
        disposalProceeds:
          formDisposalProceeds.trim().length > 0 ? formDisposalProceeds.trim() : '0.00',
      });
      setAssets((prev) => [
        ...prev.filter((a) => a.id !== created.id && a.assetCode !== created.assetCode),
        created,
      ]);
      setActionNotice(`Successfully registered CapEx asset "${created.assetCode}".`);
      setActionBusy(null);
    } catch (error: unknown) {
      setActionBusy(null);
      setActionError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'SAVE_FAILED',
              message: error instanceof Error ? error.message : 'Failed to save asset.',
            },
      );
    }
  };

  const handlePreviewSchedule = async (): Promise<void> => {
    if (assets.length === 0 || periods.length === 0) return;
    setActionBusy('preview');
    setActionError(null);
    setActionNotice(null);

    const client = createApiClient({ getToken: () => authToken });
    try {
      const summaries = await client.computeCapexSchedule(companyId, {
        periods,
        currencyDecimals: workspace.currencyScale,
      });
      setScheduleSummaries(summaries);
      setActionNotice(
        `Computed depreciation schedules for ${String(summaries.length)} CapEx asset(s).`,
      );
      setActionBusy(null);
    } catch (error: unknown) {
      setActionBusy(null);
      setActionError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'PREVIEW_FAILED',
              message: error instanceof Error ? error.message : 'Failed to compute schedule.',
            },
      );
    }
  };

  const handleCommitSchedule = async (): Promise<void> => {
    if (assets.length === 0) return;
    setActionBusy('commit');
    setActionError(null);
    setActionNotice(null);

    const client = createApiClient({ getToken: () => authToken });
    try {
      const scenariosRes = await client.listPlanningScenarios(companyId);
      const activeScen = scenariosRes.scenarios[0];
      if (!activeScen) {
        throw new ApiClientError({
          code: 'NO_SCENARIO',
          userMessage: 'No planning scenario found. Commit a driver or budget plan scenario first.',
          httpStatus: 422,
          details: {},
        });
      }

      const res = await client.commitCapexSchedule(companyId, {
        scenarioId: activeScen.scenarioId,
        currencyDecimals: workspace.currencyScale,
      });

      setCommitSummary(res);
      setActionNotice(
        `Successfully committed ${String(res.lineCount)} depreciation and CapEx driver lines (total depreciation ${res.totalDepreciation}) to plan.`,
      );
      setActionBusy(null);
    } catch (error: unknown) {
      setActionBusy(null);
      setActionError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'COMMIT_FAILED',
              message: error instanceof Error ? error.message : 'Failed to commit schedule.',
            },
      );
    }
  };

  const isPartialUncommitted = assets.length > 0 && commitSummary === null;

  return (
    <div
      role="tabpanel"
      aria-label="CapEx and Depreciation view"
      data-testid="capex-panel"
      className="space-y-6"
    >
      <section
        aria-labelledby="capex-panel-heading"
        className="space-y-6 rounded-md border border-slate-200 bg-white p-6"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h2 id="capex-panel-heading" className="text-sm font-semibold text-slate-900">
              CapEx &amp; Depreciation Operating Module
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              Schedule-driven depreciation (Straight-line &amp; Double-declining with salvage floor
              and disposal gain/loss) compiling into the single planning engine.
            </p>
          </div>
          <p className="font-mono text-xs text-slate-600 tabular-nums">
            Currency: {workspace.baseCurrency} · Role: {actorRole} · {String(assets.length)}{' '}
            Asset(s)
          </p>
        </div>

        {!canEdit && (
          <PartialBanner
            detail={`Signed in with "${actorRole}" role (read-only). Owner or editor access is required to register assets or commit schedules.`}
          />
        )}

        {canEdit && isPartialUncommitted && (
          <PartialBanner detail="Assets are registered in the subledger, but schedules have not yet been committed to the planning model in this session." />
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

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* Registration Form */}
          <div className="space-y-4 rounded border border-slate-200 bg-slate-50/50 p-4">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-900">
              Register New CapEx Asset
            </h3>
            <form onSubmit={(e) => void handleCreateAsset(e)} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="capex-asset-code"
                    className="block text-[11px] font-medium text-slate-700"
                  >
                    Asset Code
                  </label>
                  <input
                    id="capex-asset-code"
                    type="text"
                    value={formAssetCode}
                    onChange={(e) => setFormAssetCode(e.target.value)}
                    className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900"
                    required
                  />
                </div>
                <div>
                  <label
                    htmlFor="capex-asset-class"
                    className="block text-[11px] font-medium text-slate-700"
                  >
                    Asset Class
                  </label>
                  <select
                    id="capex-asset-class"
                    value={formAssetClass}
                    onChange={(e) => setFormAssetClass(e.target.value as AssetClass)}
                    className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900"
                  >
                    <option value="it_hardware">IT Hardware</option>
                    <option value="machinery">Machinery &amp; Equipment</option>
                    <option value="leasehold">Leasehold Improvement</option>
                    <option value="software">Software</option>
                  </select>
                </div>
              </div>

              <div>
                <label
                  htmlFor="capex-description"
                  className="block text-[11px] font-medium text-slate-700"
                >
                  Description
                </label>
                <input
                  id="capex-description"
                  type="text"
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                  required
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label
                    htmlFor="capex-entity-code"
                    className="block text-[11px] font-medium text-slate-700"
                  >
                    Entity Code
                  </label>
                  <input
                    id="capex-entity-code"
                    type="text"
                    value={formEntityCode}
                    onChange={(e) => setFormEntityCode(e.target.value)}
                    className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900"
                    required
                  />
                </div>
                <div>
                  <label
                    htmlFor="capex-in-service"
                    className="block text-[11px] font-medium text-slate-700"
                  >
                    In-Service Period
                  </label>
                  <select
                    id="capex-in-service"
                    value={formInServicePeriod}
                    onChange={(e) => setFormInServicePeriod(e.target.value)}
                    className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs text-slate-900"
                  >
                    {periods.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="capex-useful-life"
                    className="block text-[11px] font-medium text-slate-700"
                  >
                    Useful Life (Mo)
                  </label>
                  <input
                    id="capex-useful-life"
                    type="number"
                    min={1}
                    max={600}
                    value={formUsefulLife}
                    onChange={(e) => setFormUsefulLife(parseInt(e.target.value, 10) || 12)}
                    className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label
                    htmlFor="capex-method"
                    className="block text-[11px] font-medium text-slate-700"
                  >
                    Method
                  </label>
                  <select
                    id="capex-method"
                    value={formMethod}
                    onChange={(e) => setFormMethod(e.target.value as CapexMethod)}
                    className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900"
                  >
                    <option value="straight_line">Straight Line</option>
                    <option value="double_declining">Double Declining</option>
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="capex-gross-cost"
                    className="block text-[11px] font-medium text-slate-700"
                  >
                    Gross Cost
                  </label>
                  <input
                    id="capex-gross-cost"
                    type="text"
                    value={formCostGross}
                    onChange={(e) => setFormCostGross(e.target.value)}
                    className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums"
                    required
                  />
                </div>
                <div>
                  <label
                    htmlFor="capex-salvage-value"
                    className="block text-[11px] font-medium text-slate-700"
                  >
                    Salvage Value
                  </label>
                  <input
                    id="capex-salvage-value"
                    type="text"
                    value={formSalvageValue}
                    onChange={(e) => setFormSalvageValue(e.target.value)}
                    className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label
                    htmlFor="capex-accum-opening"
                    className="block text-[11px] font-medium text-slate-700"
                  >
                    Opening Accum. Depr.
                  </label>
                  <input
                    id="capex-accum-opening"
                    type="text"
                    value={formAccumOpening}
                    onChange={(e) => setFormAccumOpening(e.target.value)}
                    className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums"
                    required
                  />
                </div>
                <div>
                  <label
                    htmlFor="capex-disposal-period"
                    className="block text-[11px] font-medium text-slate-700"
                  >
                    Disposal Period
                  </label>
                  <input
                    id="capex-disposal-period"
                    type="text"
                    placeholder="Optional (e.g. P09)"
                    value={formDisposalPeriod}
                    onChange={(e) => setFormDisposalPeriod(e.target.value)}
                    className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900"
                  />
                </div>
                <div>
                  <label
                    htmlFor="capex-disposal-proceeds"
                    className="block text-[11px] font-medium text-slate-700"
                  >
                    Disposal Proceeds
                  </label>
                  <input
                    id="capex-disposal-proceeds"
                    type="text"
                    value={formDisposalProceeds}
                    onChange={(e) => setFormDisposalProceeds(e.target.value)}
                    className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={!canEdit || actionBusy !== null}
                className="mt-2 inline-flex w-full items-center justify-center rounded bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {actionBusy === 'save' ? 'Saving Asset...' : 'Save CapEx Asset'}
              </button>
            </form>
          </div>

          {/* Asset List & Execution */}
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-900">
                Registered Portfolio Assets
              </h3>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void handlePreviewSchedule()}
                  disabled={actionBusy !== null || assets.length === 0}
                  className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  {actionBusy === 'preview' ? 'Computing...' : 'Compute Schedule'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleCommitSchedule()}
                  disabled={!canEdit || actionBusy !== null || assets.length === 0}
                  className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {actionBusy === 'commit' ? 'Committing...' : 'Commit to Plan'}
                </button>
              </div>
            </div>

            {assets.length === 0 ? (
              <InlineEmptyState
                disclosure="No CapEx assets registered yet. Use the registration form on the left to add fixed or intangible assets."
                ctaLabel="Refresh Assets"
                onAction={() => {
                  void loadData();
                }}
              />
            ) : (
              <div className="max-h-72 overflow-auto rounded border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 font-medium text-slate-600">
                    <tr>
                      <th scope="col" className="px-3 py-2">
                        Code
                      </th>
                      <th scope="col" className="px-3 py-2">
                        Description
                      </th>
                      <th scope="col" className="px-3 py-2">
                        Method
                      </th>
                      <th scope="col" className="px-3 py-2 text-right">
                        Cost
                      </th>
                      <th scope="col" className="px-3 py-2 text-right">
                        Salvage
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono">
                    {assets.map((asset) => (
                      <tr key={asset.id} className="hover:bg-slate-50/50">
                        <td className="whitespace-nowrap px-3 py-2 font-semibold text-slate-900">
                          {asset.assetCode}
                        </td>
                        <td className="px-3 py-2 font-sans text-slate-700">{asset.description}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-slate-600">
                          {asset.method}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                          {asset.costGross}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                          {asset.salvageValue}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {scheduleSummaries.length > 0 && (
              <div className="space-y-3 rounded border border-slate-200 bg-slate-50 p-3">
                <h4 className="text-xs font-semibold text-slate-900">
                  Server-Computed Depreciation Schedules ({String(scheduleSummaries.length)}{' '}
                  asset(s))
                </h4>
                {scheduleSummaries.map((summary) => (
                  <div
                    key={summary.assetId}
                    className="space-y-2 rounded border border-slate-200 bg-white p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-mono font-semibold text-slate-900">
                        {summary.assetCode}
                      </span>
                      <span className="font-mono text-slate-700 tabular-nums">
                        Total Depreciation: {summary.totalDepreciation} · Final NBV:{' '}
                        {summary.finalNbv}
                      </span>
                    </div>
                    <div className="max-h-40 overflow-y-auto rounded border border-slate-100">
                      <table className="w-full text-left text-[11px]">
                        <thead className="bg-slate-50 text-slate-600">
                          <tr>
                            <th scope="col" className="px-2 py-1">
                              Period
                            </th>
                            <th scope="col" className="px-2 py-1 text-right">
                              Opening NBV
                            </th>
                            <th scope="col" className="px-2 py-1 text-right">
                              Depr.
                            </th>
                            <th scope="col" className="px-2 py-1 text-right">
                              Ending NBV
                            </th>
                            <th scope="col" className="px-2 py-1 text-right">
                              CapEx Outflow
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                          {summary.lines.map((line) => (
                            <tr key={`${summary.assetId}-${line.periodCode}`}>
                              <td className="px-2 py-1">{line.periodCode}</td>
                              <td className="px-2 py-1 text-right">{line.openingNbv}</td>
                              <td className="px-2 py-1 text-right">{line.depreciationAmount}</td>
                              <td className="px-2 py-1 text-right">{line.nbvEnding}</td>
                              <td className="px-2 py-1 text-right">{line.capexCashOutflow}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {commitSummary !== null && (
              <div className="space-y-1.5 rounded border border-emerald-300 bg-emerald-50 p-3">
                <h4 className="text-xs font-semibold text-emerald-950">
                  Plan Commit Summary
                </h4>
                <p className="font-mono text-xs text-emerald-900 tabular-nums">
                  {String(commitSummary.lineCount)} driver lines committed across{' '}
                  {String(commitSummary.driversCount)} drivers · Total Depreciation:{' '}
                  {commitSummary.totalDepreciation} · Event {commitSummary.eventId}
                </p>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
