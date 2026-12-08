import { useCallback, useEffect, useState, type ReactElement } from 'react';
import type {
  CustomKpiDefinitionDto,
  CustomKpiEvaluateResponse,
  DashboardReportTemplateId,
  DashboardSummaryResponse,
  EvaluatedKpiDto,
  MetricCategoryDto,
} from '../../shared/dashboards.js';
import {
  ApiClientError,
  createApiClient,
  type SaasCohortFactInput,
  type SaasWorkspaceResponse,
} from '../api/client.js';
import {
  InlineEmptyState,
  InlineErrorState,
  LoadingState,
  PartialBanner,
} from './StateFrame.js';

type CategoryFilter = 'all' | MetricCategoryDto;

const CATEGORY_OPTIONS: readonly { readonly id: CategoryFilter; readonly label: string }[] = [
  { id: 'all', label: 'All KPIs' },
  { id: 'profitability', label: 'Profitability' },
  { id: 'cash', label: 'Cash & Liquidity' },
  { id: 'balance_sheet', label: 'Balance Sheet' },
  { id: 'plan', label: 'Plan & Variance' },
  { id: 'saas', label: 'SaaS & Unit Economics' },
];

const TEMPLATE_OPTIONS: readonly { readonly id: DashboardReportTemplateId; readonly label: string }[] = [
  { id: 'executive_summary', label: 'Executive Summary Pack' },
  { id: 'cash_and_runway', label: 'Cash & Liquidity Brief' },
  { id: 'plan_performance', label: 'Plan & Operating Leverage Review' },
];

const HEADLINE_KEYS: readonly string[] = [
  'pnl.revenue',
  'pnl.ebitda',
  'pnl.net_income',
  'cf.ending_cash',
];

function formatCategoryLabel(category: MetricCategoryDto): string {
  switch (category) {
    case 'profitability':
      return 'Profitability';
    case 'cash':
      return 'Cash';
    case 'balance_sheet':
      return 'Balance Sheet';
    case 'plan':
      return 'Plan';
    case 'saas':
      return 'SaaS';
  }
}

function renderKpiValue(kpi: EvaluatedKpiDto): ReactElement {
  if (kpi.status === 'not_planned') {
    return <span className="font-mono text-slate-500">{kpi.formattedValue}</span>;
  }
  if (kpi.status === 'nm') {
    return <span className="font-mono text-slate-500">{kpi.formattedValue}</span>;
  }
  return <span className="font-mono font-semibold text-slate-900 tabular-nums">{kpi.formattedValue}</span>;
}

export function DashboardsPanel(props: {
  readonly companyId?: string | null;
  readonly authToken?: string | null;
  readonly periodCode?: string;
  readonly dashboard: DashboardSummaryResponse | null;
  readonly loadState: 'idle' | 'loading' | 'error';
  readonly loadError: { readonly code: string; readonly message: string } | null;
  readonly templateId: DashboardReportTemplateId;
  readonly onChangeTemplate: (next: DashboardReportTemplateId) => void;
  readonly onRetry: () => void;
  readonly onOpenImport: () => void;
  readonly initialSaasWorkspace?: SaasWorkspaceResponse | null;
  readonly forcedSaasState?: 'loading' | 'error';
  readonly onSaasCohortsUpdated?: () => void;
  readonly initialCustomKpis?: readonly CustomKpiDefinitionDto[];
  readonly initialCustomEval?: CustomKpiEvaluateResponse | null;
  readonly customKpiRole?: 'owner' | 'editor' | 'reviewer' | 'viewer';
}): ReactElement {
  const {
    companyId,
    authToken,
    periodCode,
    dashboard,
    loadState,
    loadError,
    templateId,
    initialSaasWorkspace,
    forcedSaasState,
    onSaasCohortsUpdated,
    initialCustomKpis,
    initialCustomEval,
    customKpiRole,
  } = props;
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [customKpis, setCustomKpis] = useState<readonly CustomKpiDefinitionDto[]>(
    initialCustomKpis ?? [],
  );
  const [customKey, setCustomKey] = useState('custom.gross_margin_pct');
  const [customLabel, setCustomLabel] = useState('Custom Gross Margin %');
  const [customFormula, setCustomFormula] = useState('(pl.revenue - pl.cogs) / pl.revenue * 100');
  const [customBusy, setCustomBusy] = useState<'evaluate' | 'save' | null>(null);
  const [customError, setCustomError] = useState<string | null>(null);
  const [customNotice, setCustomNotice] = useState<string | null>(null);
  const [customEval, setCustomEval] = useState<CustomKpiEvaluateResponse | null>(
    initialCustomEval === undefined ? null : initialCustomEval,
  );

  const [saasWorkspace, setSaasWorkspace] = useState<SaasWorkspaceResponse | null>(
    initialSaasWorkspace === undefined ? null : initialSaasWorkspace,
  );
  const [saasLoadState, setSaasLoadState] = useState<'idle' | 'loading' | 'error'>(
    forcedSaasState === 'loading'
      ? 'loading'
      : forcedSaasState === 'error'
        ? 'error'
        : 'idle',
  );
  const [saasError, setSaasError] = useState<{ code: string; message: string } | null>(
    forcedSaasState === 'error'
      ? { code: 'SAAS_LOAD_FAILED', message: 'Unable to load SaaS cohort telemetry.' }
      : null,
  );
  const [cohortsDraft, setCohortsDraft] = useState<SaasCohortFactInput[]>(
    initialSaasWorkspace
      ? initialSaasWorkspace.cohorts.map((c) => ({ ...c }))
      : [],
  );
  const [saasSaveBusy, setSaasSaveBusy] = useState(false);
  const [saasSaveError, setSaasSaveError] = useState<{ code: string; message: string } | null>(null);
  const [saasSaveNotice, setSaasSaveNotice] = useState<string | null>(null);

  const loadSaasWorkspace = useCallback(async () => {
    if (!companyId || !authToken) return;
    setSaasLoadState('loading');
    setSaasError(null);
    try {
      const ws = await createApiClient({ getToken: () => authToken }).getSaasCohorts(companyId, {
        ...(periodCode ? { throughPeriodCode: periodCode } : {}),
        ...(dashboard ? { fiscalYear: dashboard.range.fiscalYear } : {}),
      });
      setSaasWorkspace(ws);
      setCohortsDraft(ws.cohorts.map((c) => ({ ...c })));
      setSaasLoadState('idle');
    } catch (error: unknown) {
      setSaasLoadState('error');
      setSaasError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'INTERNAL_ERROR',
              message: error instanceof Error ? error.message : 'Unable to load SaaS cohorts.',
            },
      );
    }
  }, [companyId, authToken, periodCode, dashboard?.range.fiscalYear]);

  useEffect(() => {
    if (forcedSaasState !== undefined || initialSaasWorkspace !== undefined) return;
    if (!companyId || !authToken) return;
    void loadSaasWorkspace();
  }, [forcedSaasState, initialSaasWorkspace, companyId, authToken, loadSaasWorkspace]);

  useEffect(() => {
    if (initialCustomKpis !== undefined) return;
    if (!companyId || !authToken) return;
    let cancelled = false;
    createApiClient({ getToken: () => authToken })
      .listCustomKpis(companyId)
      .then((res) => {
        if (!cancelled) setCustomKpis(res.kpis);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setCustomError(
            error instanceof ApiClientError
              ? `[${error.code}] ${error.message}`
              : error instanceof Error
                ? error.message
                : 'Unable to load saved custom KPIs.',
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [initialCustomKpis, companyId, authToken]);

  const handleEvaluateCustomKpi = async (): Promise<void> => {
    if (!companyId || !authToken) return;
    setCustomBusy('evaluate');
    setCustomError(null);
    setCustomNotice(null);
    try {
      const evaluated = await createApiClient({ getToken: () => authToken }).evaluateCustomKpi(
        companyId,
        {
          formula: customFormula,
          variables: {},
          scale: dashboard?.currencyScale ?? 2,
        },
      );
      setCustomEval(evaluated);
    } catch (error: unknown) {
      setCustomEval(null);
      setCustomError(
        error instanceof ApiClientError
          ? `[${error.code}] ${error.message}`
          : error instanceof Error
            ? error.message
            : 'Formula evaluation failed.',
      );
    } finally {
      setCustomBusy(null);
    }
  };

  const handleSaveCustomKpi = async (): Promise<void> => {
    if (!companyId || !authToken) return;
    setCustomBusy('save');
    setCustomError(null);
    setCustomNotice(null);
    try {
      const res = await createApiClient({ getToken: () => authToken }).saveCustomKpi(
        companyId,
        {
          key: customKey,
          label: customLabel,
          formula: customFormula,
          unit: 'percent',
          scale: dashboard?.currencyScale ?? 2,
          variables: {},
        },
      );
      setCustomKpis(res.kpis);
      setCustomNotice(`Saved custom KPI "${customLabel}" (${customKey}).`);
    } catch (error: unknown) {
      setCustomError(
        error instanceof ApiClientError
          ? `[${error.code}] ${error.message}`
          : error instanceof Error
            ? error.message
            : 'Failed to save custom KPI.',
      );
    } finally {
      setCustomBusy(null);
    }
  };

  const handleSaveCohorts = async (): Promise<void> => {
    if (!companyId || !authToken) return;
    setSaasSaveBusy(true);
    setSaasSaveError(null);
    setSaasSaveNotice(null);
    try {
      const payload = cohortsDraft.map((row) => ({
        cohortMonth: row.cohortMonth.trim(),
        periodCode: row.periodCode.trim(),
        startingArr: row.startingArr.trim(),
        expansionArr: row.expansionArr.trim(),
        contractionArr: row.contractionArr.trim(),
        churnArr: row.churnArr.trim(),
        startingLogos: row.startingLogos,
        newLogos: row.newLogos,
        churnedLogos: row.churnedLogos,
      }));
      await createApiClient({ getToken: () => authToken }).saveSaasCohorts(companyId, {
        cohorts: payload,
      });
      setSaasSaveNotice(`Saved ${String(payload.length)} SaaS cohort row(s).`);
      await loadSaasWorkspace();
      onSaasCohortsUpdated?.();
    } catch (error: unknown) {
      setSaasSaveError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'INTERNAL_ERROR',
              message: error instanceof Error ? error.message : 'Failed to save SaaS cohorts.',
            },
      );
    } finally {
      setSaasSaveBusy(false);
    }
  };

  const handleAddCohortRow = (): void => {
    const defaultPeriod = periodCode && /^P\d{2}$/.test(periodCode) ? periodCode : 'P01';
    setCohortsDraft((prev) => [
      ...prev,
      {
        cohortMonth: '2026-01',
        periodCode: defaultPeriod,
        startingArr: '0.00',
        expansionArr: '0.00',
        contractionArr: '0.00',
        churnArr: '0.00',
        startingLogos: 0,
        newLogos: 0,
        churnedLogos: 0,
      },
    ]);
  };

  if (loadState === 'loading') {
    return <LoadingState label="Evaluating KPI catalog, period trend, and Report Builder from committed ledger postings..." />;
  }

  if (loadState === 'error') {
    return (
      <InlineErrorState
        code={loadError?.code ?? 'INTERNAL_ERROR'}
        message={loadError?.message ?? 'Unable to load Dashboards v1 summary.'}
        onRetry={props.onRetry}
      />
    );
  }

  if (dashboard === null || !dashboard.hasActuals) {
    return (
      <InlineEmptyState
        disclosure="No committed GL ledger postings exist for this period range yet, so Dashboards v1 has no actual activity to evaluate."
        ctaLabel="Open Import Wizard"
        onAction={props.onOpenImport}
      />
    );
  }

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredKpis = dashboard.kpis.filter((kpi) => {
    if (categoryFilter !== 'all' && kpi.category !== categoryFilter) {
      return false;
    }
    if (normalizedQuery.length === 0) {
      return true;
    }
    return (
      kpi.key.toLowerCase().includes(normalizedQuery) ||
      kpi.label.toLowerCase().includes(normalizedQuery) ||
      kpi.formula.toLowerCase().includes(normalizedQuery)
    );
  });

  const headlineKpis = HEADLINE_KEYS.map((key) => dashboard.kpis.find((item) => item.key === key)).filter(
    (item): item is EvaluatedKpiDto => item !== undefined,
  );

  const planSummary =
    dashboard.hasPlan && dashboard.scenarioName !== null
      ? `${dashboard.scenarioName} v${String(dashboard.versionNo ?? 1)}`
      : 'no committed budget plan';

  const chartColumnWidth = 64;
  const chartPlotHeight = 112;
  const chartSvgWidth = Math.max(dashboard.trend.length * chartColumnWidth + 24, 320);

  return (
    <div id="dashboards-panel" className="space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Executive KPIs &amp; Report Builder</h2>
          <p className="mt-0.5 text-xs text-slate-600">
            {dashboard.range.fromPeriodCode}–{dashboard.range.throughPeriodCode} of FY
            {String(dashboard.range.fiscalYear)} · {dashboard.baseCurrency} · plan basis: {planSummary}
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-600">
          <span className="font-mono tabular-nums">{String(dashboard.kpis.length)} KPI definitions</span>
          <span>·</span>
          <span className="font-mono tabular-nums">
            {dashboard.reportBuilder.citationCoveragePct} cited
          </span>
        </div>
      </div>

      {!dashboard.hasPlan && (
        <PartialBanner detail="No current budget plan version is committed for this fiscal year; plan attainment KPIs show 'not planned' instead of an inferred zero target." />
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {headlineKpis.map((kpi) => (
          <div
            key={kpi.key}
            className="rounded border border-slate-200 bg-white px-4 py-3"
          >
            <p className="text-xs font-medium text-slate-600">{kpi.label}</p>
            <p className="mt-1 text-xl font-semibold tracking-tight text-slate-900 font-mono tabular-nums">
              {kpi.formattedValue}
            </p>
            <p className="mt-1 text-[11px] font-mono text-slate-500">
              {kpi.key} · {kpi.basis}
            </p>
          </div>
        ))}
      </div>

      <section aria-labelledby="trend-heading" className="rounded border border-slate-200 bg-white p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 id="trend-heading" className="text-sm font-semibold text-slate-900">
              Period Performance Trend ({dashboard.range.fromPeriodCode}–{dashboard.range.throughPeriodCode})
            </h3>
            <p className="text-xs text-slate-600">
              Single-period Revenue &amp; EBITDA with cumulative Ending Cash computed strictly from active GL batches.
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 bg-slate-900" aria-hidden="true" />
              Revenue
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 bg-emerald-600" aria-hidden="true" />
              EBITDA
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 bg-sky-600" aria-hidden="true" />
              Ending Cash
            </span>
          </div>
        </div>

        <div className="overflow-x-auto">
          <svg
            width={chartSvgWidth}
            height={148}
            viewBox={`0 0 ${String(chartSvgWidth)} 148`}
            role="img"
            aria-label={`Period financial trend chart from ${dashboard.range.fromPeriodCode} through ${dashboard.range.throughPeriodCode}`}
            className="block"
          >
            <title>
              {`Period financial trend from ${dashboard.range.fromPeriodCode} through ${dashboard.range.throughPeriodCode}`}
            </title>
            <line x1={8} y1={120} x2={chartSvgWidth - 8} y2={120} stroke="#CBD5E1" strokeWidth={1} />
            {dashboard.trend.map((point, index) => {
              const groupX = index * chartColumnWidth + 16;
              const revHeight = Math.round((point.revenueBarPct * chartPlotHeight) / 100);
              const ebitdaHeight = Math.round((point.ebitdaBarPct * chartPlotHeight) / 100);
              const cashHeight = Math.round((point.cashBarPct * chartPlotHeight) / 100);
              return (
                <g key={point.periodCode}>
                  <rect
                    x={groupX}
                    y={120 - revHeight}
                    width={12}
                    height={revHeight}
                    fill="#0F172A"
                  />
                  <rect
                    x={groupX + 15}
                    y={120 - ebitdaHeight}
                    width={12}
                    height={ebitdaHeight}
                    fill={point.ebitdaPositive ? '#059669' : '#DC2626'}
                  />
                  <rect
                    x={groupX + 30}
                    y={120 - cashHeight}
                    width={12}
                    height={cashHeight}
                    fill={point.cashPositive ? '#0284C7' : '#DC2626'}
                  />
                  <text
                    x={groupX + 21}
                    y={138}
                    textAnchor="middle"
                    fill="#475569"
                    fontSize={11}
                    fontFamily="monospace"
                  >
                    {point.periodCode}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        <div className="overflow-x-auto rounded border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <caption className="sr-only">
              Monthly Revenue, EBITDA, Net Income, Operating Cash Flow, and Ending Cash
            </caption>
            <thead className="bg-slate-50 text-left uppercase tracking-wide text-slate-600">
              <tr>
                <th scope="col" className="px-3 py-2">Period</th>
                <th scope="col" className="px-3 py-2 text-right">Revenue</th>
                <th scope="col" className="px-3 py-2 text-right">EBITDA</th>
                <th scope="col" className="px-3 py-2 text-right">Net Income</th>
                <th scope="col" className="px-3 py-2 text-right">Operating CF</th>
                <th scope="col" className="px-3 py-2 text-right">Ending Cash</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {dashboard.trend.map((pt) => (
                <tr key={pt.periodCode}>
                  <th scope="row" className="px-3 py-2 text-left font-mono font-medium text-slate-900">
                    {pt.periodCode}
                  </th>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                    {pt.revenue}
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                    {pt.ebitda}
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                    {pt.netIncome}
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                    {pt.operatingCashFlow}
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                    {pt.endingCash}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="kpi-library-heading" className="rounded border border-slate-200 bg-white p-4 space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h3 id="kpi-library-heading" className="text-sm font-semibold text-slate-900">
              Canonical KPI Library
            </h3>
            <p className="text-xs text-slate-600">
              Every definition originates once in the financial kernel with explicit formula, unit, and statement sources.
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label htmlFor="kpi-search" className="block text-xs font-medium text-slate-600">
                Search KPIs
              </label>
              <input
                id="kpi-search"
                type="text"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Key, label, or formula..."
                className="mt-1 w-56 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              />
            </div>
          </div>
        </div>

        <div role="group" aria-label="KPI Categories" className="flex flex-wrap gap-1.5">
          {CATEGORY_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={categoryFilter === opt.id}
              onClick={() => setCategoryFilter(opt.id)}
              className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                categoryFilter === opt.id
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="overflow-x-auto rounded border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <caption className="sr-only">Evaluated KPI Library</caption>
            <thead className="bg-slate-50 text-left uppercase tracking-wide text-slate-600">
              <tr>
                <th scope="col" className="px-3 py-2">Metric</th>
                <th scope="col" className="px-3 py-2">Category</th>
                <th scope="col" className="px-3 py-2">Formula</th>
                <th scope="col" className="px-3 py-2">Basis</th>
                <th scope="col" className="px-3 py-2 text-right">Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {filteredKpis.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-4 text-center text-slate-500">
                    No KPIs match the active category and keyword filters.
                  </td>
                </tr>
              ) : (
                filteredKpis.map((kpi) => (
                  <tr key={kpi.key}>
                    <th scope="row" className="px-3 py-2 text-left font-normal">
                      <div className="font-medium text-slate-900">{kpi.label}</div>
                      <div className="font-mono text-[11px] text-slate-500">{kpi.key}</div>
                    </th>
                    <td className="px-3 py-2 text-slate-700">{formatCategoryLabel(kpi.category)}</td>
                    <td className="px-3 py-2 font-mono text-[11px] text-slate-600">{kpi.formula}</td>
                    <td className="px-3 py-2 font-mono text-[11px] text-slate-600">{kpi.basis}</td>
                    <td className="px-3 py-2 text-right">{renderKpiValue(kpi)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="report-builder-heading" className="rounded border border-slate-200 bg-white p-4 space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h3 id="report-builder-heading" className="text-sm font-semibold text-slate-900">
              Report Builder ({dashboard.reportBuilder.templateLabel})
            </h3>
            <p className="text-xs text-slate-600">
              Composes canonical metric and statement-line blocks with enforced key citations:{' '}
              <span className="font-mono font-medium text-slate-900">
                {String(dashboard.reportBuilder.citedBlockCount)}/{String(dashboard.reportBuilder.blockCount)} blocks cited ({dashboard.reportBuilder.citationCoveragePct})
              </span>
            </p>
          </div>
          <div>
            <label htmlFor="report-template-select" className="block text-xs font-medium text-slate-600">
              Report template
            </label>
            <select
              id="report-template-select"
              value={templateId}
              onChange={(event) => props.onChangeTemplate(event.target.value as DashboardReportTemplateId)}
              className="mt-1 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            >
              {TEMPLATE_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="overflow-x-auto rounded border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <caption className="sr-only">Report Builder composed blocks and canonical key citations</caption>
            <thead className="bg-slate-50 text-left uppercase tracking-wide text-slate-600">
              <tr>
                <th scope="col" className="px-3 py-2">Block Title</th>
                <th scope="col" className="px-3 py-2">Source Kind</th>
                <th scope="col" className="px-3 py-2">Citation Key</th>
                <th scope="col" className="px-3 py-2 text-right">Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {dashboard.reportBuilder.blocks.map((block) => (
                <tr key={block.id}>
                  <th scope="row" className="px-3 py-2 text-left font-medium text-slate-900">
                    {block.title}
                  </th>
                  <td className="px-3 py-2 font-mono text-[11px] text-slate-600">{block.kind}</td>
                  <td className="px-3 py-2 font-mono text-[11px] text-slate-700">{block.citationKey}</td>
                  <td className="px-3 py-2 text-right font-mono font-semibold text-slate-900 tabular-nums">
                    {block.formattedValue}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section
        aria-labelledby="saas-cohorts-heading"
        data-testid="saas-cohorts-section"
        className="rounded border border-slate-200 bg-white p-4 space-y-4"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <h3 id="saas-cohorts-heading" className="text-sm font-semibold text-slate-900">
              SaaS Cohort Retention &amp; Unit Economics
            </h3>
            <p className="mt-0.5 text-xs text-slate-600">
              NRR, GRR, Logo Churn, CAC, LTV:CAC, Magic Number, and Rule of 40 evaluated server-side from cohort facts and committed S&amp;M / margin ledger lines.
            </p>
          </div>
          {saasWorkspace !== null && (
            <div className="flex items-center gap-2 text-xs text-slate-600 font-mono tabular-nums">
              <span>{saasWorkspace.baseCurrency}</span>
              <span>·</span>
              <span>Ending ARR {saasWorkspace.summary.totalEndingArr}</span>
            </div>
          )}
        </div>

        {saasLoadState === 'loading' ? (
          <LoadingState label="Evaluating SaaS cohorts and unit economics against GL ledger margins..." />
        ) : saasLoadState === 'error' ? (
          <InlineErrorState
            code={saasError?.code ?? 'SAAS_LOAD_FAILED'}
            message={saasError?.message ?? 'Unable to load SaaS cohorts.'}
            onRetry={() => void loadSaasWorkspace()}
          />
        ) : (() => {
          const saasKpis: readonly EvaluatedKpiDto[] =
            saasWorkspace !== null
              ? saasWorkspace.evaluatedKpis
              : dashboard.kpis.filter((k) => k.category === 'saas');
          const canEditSaas =
            saasWorkspace !== null &&
            (saasWorkspace.actorRole === 'owner' || saasWorkspace.actorRole === 'editor');
          const hasNm = saasKpis.some((k) => k.status === 'nm');
          const hasCohortRows = saasWorkspace !== null && saasWorkspace.cohorts.length > 0;

          return (
            <div className="space-y-4">
              {saasWorkspace !== null && !canEditSaas && (
                <PartialBanner
                  detail={`Role "${saasWorkspace.actorRole}" has read-only access to SaaS cohort unit economics; owner or editor access is required to save cohort changes.`}
                />
              )}

              {saasKpis.length > 0 && hasNm && (
                <PartialBanner detail="One or more SaaS ratios display 'n/m' because a denominator (prior S&M spend, new logos, starting ARR, or logo churn) is <= 0; zero is never invented." />
              )}

              {saasKpis.length > 0 && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {saasKpis.map((kpi) => (
                    <div key={kpi.key} className="rounded border border-slate-200 bg-slate-50 px-3 py-2.5">
                      <p className="text-xs font-medium text-slate-600">{kpi.label}</p>
                      <p className="mt-1 text-lg font-semibold text-slate-900 font-mono tabular-nums">
                        {kpi.formattedValue}
                      </p>
                      <p className="mt-0.5 text-[11px] font-mono text-slate-500">
                        {kpi.status === 'not_planned'
                          ? 'no cohort data'
                          : kpi.status === 'nm'
                            ? 'n/m denominator <= 0'
                            : kpi.formula}
                      </p>
                    </div>
                  ))}
                </div>
              )}

              {saasSaveError !== null && (
                <div role="alert" className="rounded border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-900">
                  <span className="font-mono font-semibold">[{saasSaveError.code}]</span> {saasSaveError.message}
                </div>
              )}

              {saasSaveNotice !== null && (
                <div role="status" className="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
                  {saasSaveNotice}
                </div>
              )}

              {saasWorkspace !== null && !hasCohortRows && cohortsDraft.length === 0 ? (
                <InlineEmptyState
                  disclosure="No SaaS cohort facts are persisted yet; all SaaS KPIs display 'not planned' until cohort rows are saved."
                  ctaLabel={canEditSaas ? 'Add First Cohort Row' : 'Reload Cohort Workspace'}
                  onAction={canEditSaas ? handleAddCohortRow : () => void loadSaasWorkspace()}
                />
              ) : null}

              {(saasWorkspace !== null && (hasCohortRows || cohortsDraft.length > 0)) && (
                <div className="space-y-3">
                  <div className="overflow-x-auto rounded border border-slate-200">
                    <table className="min-w-full divide-y divide-slate-200 text-xs">
                      <caption className="sr-only">SaaS Cohort ARR Bridge and Logo Retention</caption>
                      <thead className="bg-slate-50 text-left uppercase tracking-wide text-slate-600">
                        <tr>
                          <th scope="col" className="px-2.5 py-2">Cohort</th>
                          <th scope="col" className="px-2.5 py-2">Period</th>
                          <th scope="col" className="px-2.5 py-2 text-right">Start ARR</th>
                          <th scope="col" className="px-2.5 py-2 text-right">Expansion</th>
                          <th scope="col" className="px-2.5 py-2 text-right">Contraction</th>
                          <th scope="col" className="px-2.5 py-2 text-right">Churn ARR</th>
                          <th scope="col" className="px-2.5 py-2 text-right">Ending ARR</th>
                          <th scope="col" className="px-2.5 py-2 text-right">Start Logos</th>
                          <th scope="col" className="px-2.5 py-2 text-right">New Logos</th>
                          <th scope="col" className="px-2.5 py-2 text-right">Churned</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 bg-white">
                        {canEditSaas
                          ? cohortsDraft.map((row, idx) => (
                              <tr key={`${row.cohortMonth}-${row.periodCode}-${String(idx)}`}>
                                <td className="px-2 py-1.5">
                                  <input
                                    type="text"
                                    aria-label={`Cohort month row ${String(idx + 1)}`}
                                    value={row.cohortMonth}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setCohortsDraft((prev) =>
                                        prev.map((item, i) => (i === idx ? { ...item, cohortMonth: val } : item)),
                                      );
                                    }}
                                    className="w-24 rounded border border-slate-300 px-1.5 py-1 font-mono text-xs"
                                  />
                                </td>
                                <td className="px-2 py-1.5">
                                  <input
                                    type="text"
                                    aria-label={`Period code row ${String(idx + 1)}`}
                                    value={row.periodCode}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setCohortsDraft((prev) =>
                                        prev.map((item, i) => (i === idx ? { ...item, periodCode: val } : item)),
                                      );
                                    }}
                                    className="w-16 rounded border border-slate-300 px-1.5 py-1 font-mono text-xs"
                                  />
                                </td>
                                <td className="px-2 py-1.5 text-right">
                                  <input
                                    type="text"
                                    aria-label={`Starting ARR row ${String(idx + 1)}`}
                                    value={row.startingArr}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setCohortsDraft((prev) =>
                                        prev.map((item, i) => (i === idx ? { ...item, startingArr: val } : item)),
                                      );
                                    }}
                                    className="w-24 rounded border border-slate-300 px-1.5 py-1 text-right font-mono tabular-nums text-xs"
                                  />
                                </td>
                                <td className="px-2 py-1.5 text-right">
                                  <input
                                    type="text"
                                    aria-label={`Expansion ARR row ${String(idx + 1)}`}
                                    value={row.expansionArr}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setCohortsDraft((prev) =>
                                        prev.map((item, i) => (i === idx ? { ...item, expansionArr: val } : item)),
                                      );
                                    }}
                                    className="w-24 rounded border border-slate-300 px-1.5 py-1 text-right font-mono tabular-nums text-xs"
                                  />
                                </td>
                                <td className="px-2 py-1.5 text-right">
                                  <input
                                    type="text"
                                    aria-label={`Contraction ARR row ${String(idx + 1)}`}
                                    value={row.contractionArr}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setCohortsDraft((prev) =>
                                        prev.map((item, i) => (i === idx ? { ...item, contractionArr: val } : item)),
                                      );
                                    }}
                                    className="w-24 rounded border border-slate-300 px-1.5 py-1 text-right font-mono tabular-nums text-xs"
                                  />
                                </td>
                                <td className="px-2 py-1.5 text-right">
                                  <input
                                    type="text"
                                    aria-label={`Churn ARR row ${String(idx + 1)}`}
                                    value={row.churnArr}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setCohortsDraft((prev) =>
                                        prev.map((item, i) => (i === idx ? { ...item, churnArr: val } : item)),
                                      );
                                    }}
                                    className="w-24 rounded border border-slate-300 px-1.5 py-1 text-right font-mono tabular-nums text-xs"
                                  />
                                </td>
                                <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-slate-900">
                                  {row.endingArr ?? 'server'}
                                </td>
                                <td className="px-2 py-1.5 text-right">
                                  <input
                                    type="number"
                                    min={0}
                                    aria-label={`Starting logos row ${String(idx + 1)}`}
                                    value={row.startingLogos}
                                    onChange={(e) => {
                                      const val = Number.parseInt(e.target.value || '0', 10);
                                      setCohortsDraft((prev) =>
                                        prev.map((item, i) =>
                                          i === idx ? { ...item, startingLogos: Number.isNaN(val) ? 0 : val } : item,
                                        ),
                                      );
                                    }}
                                    className="w-16 rounded border border-slate-300 px-1.5 py-1 text-right font-mono tabular-nums text-xs"
                                  />
                                </td>
                                <td className="px-2 py-1.5 text-right">
                                  <input
                                    type="number"
                                    min={0}
                                    aria-label={`New logos row ${String(idx + 1)}`}
                                    value={row.newLogos}
                                    onChange={(e) => {
                                      const val = Number.parseInt(e.target.value || '0', 10);
                                      setCohortsDraft((prev) =>
                                        prev.map((item, i) =>
                                          i === idx ? { ...item, newLogos: Number.isNaN(val) ? 0 : val } : item,
                                        ),
                                      );
                                    }}
                                    className="w-16 rounded border border-slate-300 px-1.5 py-1 text-right font-mono tabular-nums text-xs"
                                  />
                                </td>
                                <td className="px-2 py-1.5 text-right">
                                  <input
                                    type="number"
                                    min={0}
                                    aria-label={`Churned logos row ${String(idx + 1)}`}
                                    value={row.churnedLogos}
                                    onChange={(e) => {
                                      const val = Number.parseInt(e.target.value || '0', 10);
                                      setCohortsDraft((prev) =>
                                        prev.map((item, i) =>
                                          i === idx ? { ...item, churnedLogos: Number.isNaN(val) ? 0 : val } : item,
                                        ),
                                      );
                                    }}
                                    className="w-16 rounded border border-slate-300 px-1.5 py-1 text-right font-mono tabular-nums text-xs"
                                  />
                                </td>
                              </tr>
                            ))
                          : saasWorkspace.cohorts.map((row) => (
                              <tr key={`${row.cohortMonth}-${row.periodCode}`}>
                                <td className="px-2.5 py-2 font-mono text-slate-900">{row.cohortMonth}</td>
                                <td className="px-2.5 py-2 font-mono text-slate-700">{row.periodCode}</td>
                                <td className="px-2.5 py-2 text-right font-mono tabular-nums text-slate-900">{row.startingArr}</td>
                                <td className="px-2.5 py-2 text-right font-mono tabular-nums text-slate-900">{row.expansionArr}</td>
                                <td className="px-2.5 py-2 text-right font-mono tabular-nums text-slate-900">{row.contractionArr}</td>
                                <td className="px-2.5 py-2 text-right font-mono tabular-nums text-slate-900">{row.churnArr}</td>
                                <td className="px-2.5 py-2 text-right font-mono font-semibold tabular-nums text-slate-900">{row.endingArr}</td>
                                <td className="px-2.5 py-2 text-right font-mono tabular-nums text-slate-700">{String(row.startingLogos)}</td>
                                <td className="px-2.5 py-2 text-right font-mono tabular-nums text-slate-700">{String(row.newLogos)}</td>
                                <td className="px-2.5 py-2 text-right font-mono tabular-nums text-slate-700">{String(row.churnedLogos)}</td>
                              </tr>
                            ))}
                      </tbody>
                    </table>
                  </div>

                  {canEditSaas && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleAddCohortRow}
                        className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Add Cohort Row
                      </button>
                      <button
                        type="button"
                        disabled={saasSaveBusy}
                        onClick={() => void handleSaveCohorts()}
                        className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        {saasSaveBusy ? 'Saving Cohorts...' : 'Save Cohorts'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })()}
      </section>

      <section
        aria-labelledby="custom-kpi-builder-heading"
        data-testid="custom-kpi-builder-section"
        className="rounded border border-slate-200 bg-white p-4 space-y-4"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <h3 id="custom-kpi-builder-heading" className="text-sm font-semibold text-slate-900">
              Custom KPI Formula Builder
            </h3>
            <p className="mt-0.5 text-xs text-slate-600">
              Compose analyst KPIs evaluated purely server-side via Decimal arithmetic (no client math, no eval). Click tokens below to insert into your formula.
            </p>
          </div>
          <span className="font-mono text-xs tabular-nums text-slate-600">
            {String(customKpis.length)} saved custom KPI(s)
          </span>
        </div>

        {(customKpiRole === 'viewer' ||
          (saasWorkspace !== null &&
            saasWorkspace.actorRole !== 'owner' &&
            saasWorkspace.actorRole !== 'editor')) && (
          <PartialBanner detail="Viewer role has read-only access to Saved Formula KPIs; owner or editor access is required to save custom formulas." />
        )}

        <div className="flex flex-wrap items-center gap-1.5" aria-label="Allowed Formula Tokens">
          {['pl.revenue', 'pl.cogs', 'pl.gross_profit', 'pl.opex', 'pl.ebitda', 'pl.net_income'].map((tok) => (
            <button
              key={tok}
              type="button"
              onClick={() => setCustomFormula((prev) => (prev.trim().length === 0 ? tok : `${prev} ${tok}`))}
              className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-700 hover:bg-slate-100"
            >
              {tok}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor="custom-kpi-key" className="block text-xs font-medium text-slate-700">
              KPI Key
            </label>
            <input
              id="custom-kpi-key"
              type="text"
              value={customKey}
              onChange={(event) => setCustomKey(event.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
            />
          </div>
          <div>
            <label htmlFor="custom-kpi-label" className="block text-xs font-medium text-slate-700">
              KPI Label
            </label>
            <input
              id="custom-kpi-label"
              type="text"
              value={customLabel}
              onChange={(event) => setCustomLabel(event.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
            />
          </div>
          <div>
            <label htmlFor="custom-kpi-formula" className="block text-xs font-medium text-slate-700">
              Formula Expression
            </label>
            <input
              id="custom-kpi-formula"
              type="text"
              value={customFormula}
              onChange={(event) => setCustomFormula(event.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={customBusy !== null || !companyId || !authToken}
            onClick={() => void handleEvaluateCustomKpi()}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50"
          >
            {customBusy === 'evaluate' ? 'Evaluating…' : 'Evaluate'}
          </button>
          {customKpiRole !== 'viewer' && (
            <button
              type="button"
              disabled={customBusy !== null || !companyId || !authToken}
              onClick={() => void handleSaveCustomKpi()}
              className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {customBusy === 'save' ? 'Saving…' : 'Save Custom KPI'}
            </button>
          )}
          {customEval !== null && (
            <span className="font-mono text-xs tabular-nums text-slate-900" data-testid="custom-kpi-eval-result">
              Evaluated Value: {customEval.value === null ? (customEval.note ?? 'n/m') : customEval.value}
            </span>
          )}
        </div>

        {customError !== null && (
          <div role="alert" className="rounded border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-900">
            {customError}
          </div>
        )}

        {customNotice !== null && (
          <div role="status" className="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-950">
            {customNotice}
          </div>
        )}

        <div className="overflow-x-auto rounded border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <caption className="sr-only">Saved Formula KPIs</caption>
            <thead className="bg-slate-50 text-left uppercase tracking-wide text-slate-600">
              <tr>
                <th scope="col" className="px-3 py-2">Label</th>
                <th scope="col" className="px-3 py-2">Key</th>
                <th scope="col" className="px-3 py-2">Formula</th>
                <th scope="col" className="px-3 py-2 text-right">Last Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {customKpis.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-3 py-3 text-center text-slate-500">
                    {customKpiRole === 'viewer' ||
                    (saasWorkspace !== null &&
                      saasWorkspace.actorRole !== 'owner' &&
                      saasWorkspace.actorRole !== 'editor')
                      ? 'No custom KPI formulas saved yet.'
                      : 'No custom KPI formulas saved yet. Evaluate a formula above and click Save Custom KPI.'}
                  </td>
                </tr>
              ) : (
                customKpis.map((item) => (
                  <tr key={item.id}>
                    <th scope="row" className="px-3 py-2 text-left font-medium text-slate-900">
                      {item.label}
                    </th>
                    <td className="px-3 py-2 font-mono text-[11px] text-slate-600">{item.key}</td>
                    <td className="px-3 py-2 font-mono text-[11px] text-slate-700">{item.formula}</td>
                    <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-slate-900">
                      {item.lastValue === null ? (item.note ?? 'n/m') : item.lastValue}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
