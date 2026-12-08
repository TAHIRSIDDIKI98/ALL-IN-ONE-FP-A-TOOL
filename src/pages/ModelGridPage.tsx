import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import type { SpineRoutePath } from '../../shared/spine.js';
import type {
  DriverPlanCommitResponse,
  DriverPlanPreviewResponse,
  RollingForecastResponse,
  ScenarioComparisonResponse,
  ScenarioSummary,
} from '../../shared/planning.js';
import {
  ApiClientError,
  createApiClient,
  type AccountDrilldownPayload,
  type ArchivingOverviewResponse,
  type ChartAccountPayload,
  type PagedTrialBalanceReport,
  type StatementLineLineageGraph,
  type TrialBalancePayload,
  type TrialBalanceRowPayload,
} from '../api/client.js';
import {
  InlineEmptyState,
  InlineErrorState,
  LoadingState,
  PartialBanner,
} from '../components/StateFrame.js';
import { SoxControlsPanel } from '../components/SoxControlsPanel.js';
import type {
  AddCompanyMemberRequest,
  CreateApprovalTaskRequest,
  CreateWorkflowCommentRequest,
  TransitionApprovalTaskRequest,
  WorkflowOverviewResponse,
} from '../../shared/workflow.js';
import type {
  WorkforceCommitResponse,
  WorkforcePreviewResponse,
  WorkforceWorkspaceResponse,
} from '../../shared/workforce.js';
import {
  DriverAuthoringPanel,
  type DriverAuthoringFailure,
  RollingForecastTable,
  ScenarioComparisonTable,
  ScenarioInventory,
  WorkflowPanel,
  type WorkflowActionFailure,
} from '../components/PlanningWorkspace.js';
import { WorkforcePanel, type WorkforceActionFailure } from '../components/WorkforcePanel.js';
import { CloseManagementPanel } from '../components/CloseManagementPanel.js';
import { ExceptionsInboxPanel } from '../components/ExceptionsInboxPanel.js';
import { LongRangePlanPanel } from '../components/LongRangePlanPanel.js';
import { SalesPlanningPanel } from '../components/SalesPlanningPanel.js';
import { SpreadsheetAddinPanel } from '../components/SpreadsheetAddinPanel.js';
import { MonteCarloPanel } from '../components/MonteCarloPanel.js';
import { PluginStudioPanel } from '../components/PluginStudioPanel.js';
import { ColdArchivePanel } from '../components/ColdArchivePanel.js';
import {
  buildDriverDefinitions,
  buildWorkforcePositionsPayload,
  createInitialDriverPlanDraft,
  createInitialWorkforceDraft,
  periodCodes,
  resolvePlanningDefaults,
  workforceDraftFromRecords,
  type DriverPlanDraft,
  type PlanningDefaults,
  type WorkforcePlanDraft,
} from '../state/planningView.js';
import { useWorkspaceStore } from '../state/workspaceStore.js';
import type { SpinePageProps } from './SignInPage.js';

type GridView = 'actuals' | 'planning' | 'close' | 'exceptions';
type GridAction = 'trial-balance' | 'drill';

interface GridFailure {
  readonly code: string;
  readonly message: string;
  readonly action: GridAction;
}

function toFailure(error: unknown, action: GridAction): GridFailure {
  if (error instanceof ApiClientError) {
    return { code: error.code, message: error.message, action };
  }
  return {
    code: 'INTERNAL_ERROR',
    message: error instanceof Error ? error.message : 'The report could not be loaded.',
    action,
  };
}

type ActualsReportState = Omit<
  PagedTrialBalanceReport,
  'rows' | 'unbalancedEntryIds' | 'sources'
> & {
  readonly rows: readonly TrialBalanceRowPayload[];
  readonly unbalancedEntryIds: readonly string[];
  readonly sources: TrialBalancePayload['sources'];
};

function adaptTrialBalanceToPaged(tb: TrialBalancePayload): ActualsReportState {
  return {
    companyId: tb.companyId,
    throughPeriodCode: tb.throughPeriodCode,
    fiscalYear: null,
    offset: 0,
    limit: 50,
    search: '',
    includeArchived: false,
    totalRows: tb.rows.length,
    rows: tb.rows,
    totalDebit: tb.totalDebit,
    totalCredit: tb.totalCredit,
    isBalanced: tb.isBalanced,
    unbalancedEntryIds: tb.unbalancedEntryIds,
    archivedFiscalYears: [],
    excludedArchivedYears: [],
    queryDurationMs: 0,
    sources: tb.sources,
  };
}

/**
 * Actuals view of the Model Grid: the server's trial balance for the active company, one row per
 * active account, with server-side viewport pagination (`U10`), cold-archive controls (`RETN1–RETN3`),
 * and drill-to-source (`#DRILL`, §9.4). Money is rendered exactly as the server serialized it and
 * no amount is derived in the browser.
 */
export function ActualsGrid(props: {
  readonly companyId: string | null;
  readonly authToken: string | null;
  readonly currency: string;
  readonly periodCount: number;
  readonly fiscalYear?: number | null;
  readonly onNavigate: (path: SpineRoutePath) => void;
  readonly forcedState?: 'loading' | 'empty' | 'error';
  readonly initialReport?: TrialBalancePayload | null;
  readonly initialPagedReport?: PagedTrialBalanceReport | null;
  readonly initialArchivingOverview?: ArchivingOverviewResponse | null;
  readonly initialSelectedCode?: string | null;
  readonly initialDrill?: AccountDrilldownPayload | null;
  readonly initialLineage?: StatementLineLineageGraph | null;
  readonly initialLineageError?: string | null;
}): ReactElement {
  const { companyId, authToken, onNavigate, forcedState } = props;

  const [period, setPeriod] = useState('P12');
  const [selectedYear, setSelectedYear] = useState<number | null>(
    props.initialPagedReport?.fiscalYear ?? props.fiscalYear ?? null,
  );
  const [searchInput, setSearchInput] = useState(props.initialPagedReport?.search ?? '');
  const [search, setSearch] = useState(props.initialPagedReport?.search ?? '');
  const [offset, setOffset] = useState(props.initialPagedReport?.offset ?? 0);
  const [limit, setLimit] = useState(props.initialPagedReport?.limit ?? 50);
  const [includeArchived, setIncludeArchived] = useState(
    props.initialPagedReport?.includeArchived ?? false,
  );

  const [report, setReport] = useState<ActualsReportState | null>(() => {
    if (props.initialPagedReport !== undefined && props.initialPagedReport !== null) {
      return props.initialPagedReport;
    }
    if (props.initialReport !== undefined && props.initialReport !== null) {
      return adaptTrialBalanceToPaged(props.initialReport);
    }
    return null;
  });
  const [archivingOverview, setArchivingOverview] = useState<ArchivingOverviewResponse | null>(
    props.initialArchivingOverview ?? null,
  );
  const [archivingError, setArchivingError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<GridFailure | null>(null);

  const [selectedCode, setSelectedCode] = useState<string | null>(props.initialSelectedCode ?? null);
  const [drill, setDrill] = useState<AccountDrilldownPayload | null>(props.initialDrill ?? null);
  const [drillLoading, setDrillLoading] = useState(false);
  const [lineage, setLineage] = useState<StatementLineLineageGraph | null>(props.initialLineage ?? null);
  const [lineageLoading, setLineageLoading] = useState(false);
  const [lineageError, setLineageError] = useState<string | null>(props.initialLineageError ?? null);

  const loadArchivingOverview = useCallback(async (): Promise<void> => {
    if (companyId === null || authToken === null) return;
    try {
      const overview = await createApiClient({ getToken: () => authToken }).getArchivingOverview(companyId);
      setArchivingOverview(overview);
      setArchivingError(null);
    } catch (err: unknown) {
      setArchivingError(
        err instanceof ApiClientError
          ? `${err.code}: ${err.message}`
          : err instanceof Error
            ? err.message
            : 'Archiving status could not be loaded.',
      );
    }
  }, [authToken, companyId]);

  const loadReport = useCallback(async (): Promise<void> => {
    if (companyId === null || authToken === null) return;
    setLoading(true);
    setFailure(null);
    const client = createApiClient({ getToken: () => authToken });
    const overviewPromise = client
      .getArchivingOverview(companyId)
      .then((overview) => {
        setArchivingOverview(overview);
        setArchivingError(null);
      })
      .catch((err: unknown) => {
        setArchivingError(
          err instanceof ApiClientError
            ? `${err.code}: ${err.message}`
            : err instanceof Error
              ? err.message
              : 'Archiving status could not be loaded.',
        );
      });
    try {
      const [result] = await Promise.all([
        client.getPagedTrialBalance(companyId, {
          offset,
          limit,
          search,
          period: period === '' ? null : period,
          fiscalYear: selectedYear,
          includeArchived,
        }),
        overviewPromise,
      ]);
      setReport(result);
    } catch (error) {
      setReport(null);
      setFailure(toFailure(error, 'trial-balance'));
    } finally {
      setLoading(false);
    }
  }, [authToken, companyId, includeArchived, limit, offset, period, search, selectedYear]);

  useEffect(() => {
    if (companyId === null || authToken === null) return;
    void loadReport();
  }, [authToken, companyId, loadReport]);

  const openDrilldown = useCallback(
    async (accountCode: string): Promise<void> => {
      if (companyId === null || authToken === null) return;
      const client = createApiClient({ getToken: () => authToken });
      const statementLineKey =
        report?.rows.find((row) => row.code === accountCode)?.statementLineKey ?? null;
      setSelectedCode(accountCode);
      setDrill(null);
      setLineage(null);
      setLineageError(null);
      setDrillLoading(true);
      setLineageLoading(statementLineKey !== null);
      setFailure(null);
      const effectivePeriod = period === '' ? null : period;
      try {
        const drillPromise = client.getAccountDrilldown(companyId, accountCode, {
          period: effectivePeriod,
          fiscalYear: selectedYear,
          includeArchived,
        });
        const lineagePromise =
          statementLineKey !== null
            ? client
                .getStatementLineLineage(companyId, statementLineKey, {
                  ...(effectivePeriod !== null ? { period: effectivePeriod } : {}),
                  ...(selectedYear !== null ? { fiscalYear: selectedYear } : {}),
                })
                .catch((err: unknown) => {
                  setLineageError(
                    err instanceof ApiClientError
                      ? `${err.code}: ${err.message}`
                      : err instanceof Error
                        ? err.message
                        : 'Stored lineage trace could not be loaded.',
                  );
                  return null;
                })
            : Promise.resolve(null);

        const [result, lineageResult] = await Promise.all([drillPromise, lineagePromise]);
        setDrill(result);
        setLineage(lineageResult);
      } catch (error) {
        setDrill(null);
        setLineage(null);
        setFailure(toFailure(error, 'drill'));
      } finally {
        setDrillLoading(false);
        setLineageLoading(false);
      }
    },
    [authToken, companyId, includeArchived, period, report, selectedYear],
  );

  const retryFailedAction = (): void => {
    if (failure?.action === 'drill' && selectedCode !== null) {
      void openDrilldown(selectedCode);
      return;
    }
    void loadReport();
  };

  if (forcedState === 'loading' || loading || drillLoading) {
    return (
      <LoadingState
        label={
          drillLoading
            ? 'Loading the contributing source rows for this account...'
            : 'Loading the paged trial balance and archive basis from the server...'
        }
      />
    );
  }

  if (forcedState === 'error' || failure !== null) {
    return (
      <InlineErrorState
        code={failure?.code ?? 'MODEL_VERSION_LOCKED'}
        message={failure?.message ?? 'The trial balance could not be loaded for this period.'}
        onRetry={retryFailedAction}
      />
    );
  }

  if (companyId === null || authToken === null) {
    return (
      <InlineEmptyState
        disclosure="Sign in and create a company workspace before reading the trial balance; every cell is a server-computed decimal string."
        ctaLabel="Go to Sign In"
        onAction={() => onNavigate('/sign-in')}
      />
    );
  }

  if (forcedState === 'empty' || report === null) {
    return (
      <InlineEmptyState
        disclosure="No trial balance has been read for this company yet. Import a ledger export to post actuals, then return here."
        ctaLabel="Import Actuals in Import Wizard"
        onAction={() => onNavigate('/import')}
      />
    );
  }

  if (report.sources.length === 0) {
    return (
      <InlineEmptyState
        disclosure="This company has no committed ledger postings yet, so there is no actual grid to render. Import a ledger export first."
        ctaLabel="Import Actuals in Import Wizard"
        onAction={() => onNavigate('/import')}
      />
    );
  }

  const currency = props.currency;
  const selectedRow: TrialBalanceRowPayload | null =
    report.rows.find((row) => row.code === selectedCode) ?? null;
  const drillTies =
    selectedRow === null ||
    drill === null ||
    (drill.totalDebit === selectedRow.totalDebit && drill.totalCredit === selectedRow.totalCredit);

  const yearChoices = new Set<number>();
  if (props.fiscalYear !== undefined && props.fiscalYear !== null) {
    yearChoices.add(props.fiscalYear);
  }
  if (report.fiscalYear !== null) {
    yearChoices.add(report.fiscalYear);
  }
  for (const fy of archivingOverview?.fiscalYears ?? []) {
    yearChoices.add(fy.fiscalYear);
  }
  const sortedYears = Array.from(yearChoices).sort((a, b) => b - a);
  const selectedYearArchived =
    selectedYear !== null && report.archivedFiscalYears.includes(selectedYear);

  const pageStartIndex = report.rows.length === 0 ? 0 : report.offset + 1;
  const pageEndIndex = report.offset + report.rows.length;
  const hasPrevPage = report.offset > 0;
  const hasNextPage = pageEndIndex < report.totalRows;

  return (
    <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-slate-600">
            Actuals only — year-to-date through {report.throughPeriodCode ?? 'all periods'}
            {report.fiscalYear !== null ? ` (FY${String(report.fiscalYear)})` : ''} ·{' '}
            {report.sources.length} committed source file(s) · amounts in {currency}.
          </p>
          <p className="mt-1 font-mono text-xs tabular-nums text-slate-500">
            Showing {String(pageStartIndex)}–{String(pageEndIndex)} of {String(report.totalRows)}{' '}
            account(s) · Server page query: {String(report.queryDurationMs)}ms
            {report.search !== '' ? ` · filter "${report.search}"` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <form
            className="flex items-end gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              setOffset(0);
              setSearch(searchInput.trim());
            }}
          >
            <div>
              <label htmlFor="grid-search" className="block text-xs font-medium text-slate-600">
                Search CoA
              </label>
              <input
                id="grid-search"
                type="search"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="Code or name"
                className="mt-1 w-36 rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </div>
            <button
              type="submit"
              className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Filter
            </button>
          </form>

          {sortedYears.length > 0 && (
            <div>
              <label htmlFor="grid-year" className="block text-xs font-medium text-slate-600">
                Fiscal year
              </label>
              <select
                id="grid-year"
                value={selectedYear === null ? '' : String(selectedYear)}
                onChange={(event) => {
                  const raw = event.target.value;
                  const nextYear = raw === '' ? null : Number(raw);
                  setSelectedYear(nextYear);
                  if (nextYear === null) {
                    setPeriod('');
                  }
                  setOffset(0);
                  setSelectedCode(null);
                  setDrill(null);
                }}
                className="mt-1 rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              >
                <option value="">All active</option>
                {sortedYears.map((yr) => (
                  <option key={yr} value={String(yr)}>
                    FY{String(yr)}
                    {report.archivedFiscalYears.includes(yr) ? ' (Archived)' : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label htmlFor="grid-period" className="block text-xs font-medium text-slate-600">
              Through period
            </label>
            <select
              id="grid-period"
              value={period}
              onChange={(event) => {
                setPeriod(event.target.value);
                setOffset(0);
                setSelectedCode(null);
                setDrill(null);
                setLineage(null);
                setLineageError(null);
              }}
              className="mt-1 rounded border border-slate-300 px-2.5 py-1.5 text-sm"
            >
              <option value="">All periods</option>
              {periodCodes(props.periodCount).map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="grid-page-size" className="block text-xs font-medium text-slate-600">
              Page size
            </label>
            <select
              id="grid-page-size"
              value={String(limit)}
              onChange={(event) => {
                setLimit(Number(event.target.value));
                setOffset(0);
              }}
              className="mt-1 rounded border border-slate-300 px-2.5 py-1.5 text-sm"
            >
              <option value="25">25 rows</option>
              <option value="50">50 rows</option>
              <option value="100">100 rows</option>
            </select>
          </div>

          <label className="inline-flex items-center gap-1.5 rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700">
            <input
              id="grid-include-archived"
              type="checkbox"
              checked={includeArchived}
              onChange={(event) => {
                setIncludeArchived(event.target.checked);
                setOffset(0);
              }}
            />
            Include archived years
          </label>

          <button
            type="button"
            onClick={() => onNavigate('/statements')}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            View Statements
          </button>
          <button
            type="button"
            onClick={() => void loadReport()}
            className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800"
          >
            Recalc
          </button>
        </div>
      </div>

      {report.excludedArchivedYears.length > 0 && (
        <PartialBanner
          detail={`Cold-archived fiscal year(s) ${report.excludedArchivedYears.map((y) => `FY${String(y)}`).join(', ')} are excluded from live recalculation and locked read-only. Enable "Include archived years" to recall historical balances or restore below.`}
        />
      )}

      {report.includeArchived && report.archivedFiscalYears.length > 0 && (
        <PartialBanner
          detail={`Cold-archive recall active: read-only archived fiscal year(s) ${report.archivedFiscalYears.map((y) => `FY${String(y)}`).join(', ')} are included for inspection; commits, imports, and period unlocks remain blocked (409 PERIOD_LOCKED).`}
        />
      )}

      {selectedYearArchived && (
        <PartialBanner
          detail={`FY${String(selectedYear)} is stored in Cold Archive (read-only). Edits and imports into archived fiscal years are forbidden until restored by an owner.`}
        />
      )}

      {report.rows.length === 0 && report.search === '' && (
        <PartialBanner detail="This company has no active chart of accounts, so no grid rows can be rendered. Seed or map accounts before importing." />
      )}

      {!report.isBalanced && (
        <PartialBanner
          detail={`The trial balance does not tie: ${String(report.unbalancedEntryIds.length)} unbalanced journal(s) are in scope. Treat every figure below as provisional.`}
        />
      )}

      <div className="overflow-x-auto rounded border border-slate-200">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <caption className="sr-only">
            Trial balance through {report.throughPeriodCode ?? 'all periods'}, one row per active account
          </caption>
          <thead className="bg-slate-50 text-left font-medium text-slate-700">
            <tr>
              <th scope="col" className="px-3 py-2">Code</th>
              <th scope="col" className="px-3 py-2">Account</th>
              <th scope="col" className="px-3 py-2">Type</th>
              <th scope="col" className="px-3 py-2 text-right">Debit</th>
              <th scope="col" className="px-3 py-2 text-right">Credit</th>
              <th scope="col" className="px-3 py-2 text-right">Natural activity</th>
              <th scope="col" className="px-3 py-2 text-right">Source rows</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 bg-white">
            {report.rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-4 text-center text-xs text-slate-600">
                  No active chart accounts matched filter &ldquo;{report.search}&rdquo;.
                </td>
              </tr>
            ) : (
              report.rows.map((row) => (
                <tr key={row.accountId} className={selectedCode === row.code ? 'bg-slate-50' : undefined}>
                  <td className="px-3 py-2 font-mono">{row.code}</td>
                  <td className="px-3 py-2">{row.name}</td>
                  <td className="px-3 py-2 text-slate-600">
                    {row.type} · {row.normalSide}
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">{row.totalDebit}</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">{row.totalCredit}</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">{row.naturalActivity}</td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => void openDrilldown(row.code)}
                      className="rounded border border-slate-300 bg-white px-2 py-0.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Drill
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
          <tfoot className="bg-slate-50 font-semibold text-slate-900">
            <tr>
              <th scope="row" colSpan={3} className="px-3 py-2 text-left">
                Total ({report.isBalanced ? 'balanced' : 'NOT balanced'})
              </th>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{report.totalDebit}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">{report.totalCredit}</td>
              <td className="px-3 py-2" />
              <td className="px-3 py-2" />
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <span className="font-mono tabular-nums">
          Page offset {String(report.offset)} · limit {String(report.limit)}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!hasPrevPage}
            onClick={() => setOffset(Math.max(0, report.offset - report.limit))}
            className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={!hasNextPage}
            onClick={() => setOffset(report.offset + report.limit)}
            className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      </div>

      {selectedRow !== null && (
        <aside className="rounded border border-slate-300 bg-slate-50 p-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-slate-900">
              Drill-to-source · {selectedRow.code} {selectedRow.name}
            </h2>
            <button
              type="button"
              onClick={() => {
                setSelectedCode(null);
                setDrill(null);
                setLineage(null);
                setLineageError(null);
              }}
              className="rounded border border-slate-300 bg-white px-2 py-0.5 text-slate-700"
            >
              Close
            </button>
          </div>
          {drill === null ? (
            <p className="mt-2 text-slate-600">No posting rows were returned for this account.</p>
          ) : (
            <>
              <p className={`mt-2 font-mono ${drillTies ? 'text-slate-700' : 'text-red-700'}`}>
                {drillTies
                  ? `Server totals tie to the grid row: debit ${selectedRow.totalDebit}, credit ${selectedRow.totalCredit}.`
                  : '#DRILL — the contributing rows do not tie back to the grid row; do not use these figures.'}
              </p>

              <div className="mt-3 rounded border border-slate-200 bg-white p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-slate-800">
                    Lineage breadcrumbs · {selectedRow.statementLineKey}
                  </span>
                  {lineage !== null && (
                    <span className="font-mono tabular-nums text-slate-600">
                      Line total: {lineage.totalAmount} {lineage.currency}
                    </span>
                  )}
                </div>
                {lineageLoading ? (
                  <p className="mt-1.5 text-slate-600">Loading stored data lineage trace…</p>
                ) : lineageError !== null ? (
                  <p className="mt-1.5 text-amber-800" role="alert">
                    Lineage trace partial warning: {lineageError}
                  </p>
                ) : lineage !== null && lineage.lineageMatched && lineage.breadcrumbs.length > 0 ? (
                  <div className="mt-2 space-y-2">
                    <ol
                      aria-label="Data lineage breadcrumbs"
                      className="flex flex-wrap items-center gap-1.5"
                    >
                      {lineage.breadcrumbs.map((hop, idx) => (
                        <li
                          key={`${hop.kind}-${hop.nodeKey}`}
                          className="flex items-center gap-1.5"
                        >
                          <div className="rounded border border-slate-200 bg-slate-50 px-2 py-1">
                            <div className="font-semibold uppercase tracking-wide text-[10px] text-slate-500">
                              {hop.kind.replace('_', ' ')}
                            </div>
                            <div className="font-medium text-slate-900">{hop.label}</div>
                            <div className="font-mono tabular-nums text-[11px] text-slate-600">
                              {hop.detail}
                              {hop.sourceHash !== null
                                ? ` · hash ${hop.sourceHash.slice(0, 12)}`
                                : ''}
                            </div>
                          </div>
                          {idx < lineage.breadcrumbs.length - 1 && (
                            <span aria-hidden="true" className="text-slate-400">
                              →
                            </span>
                          )}
                        </li>
                      ))}
                    </ol>
                    {lineage.upstreamBatches.length > 0 && (
                      <div className="flex flex-wrap gap-2 text-[11px] text-slate-600">
                        {lineage.upstreamBatches.map((ub) => (
                          <span
                            key={ub.batchId}
                            className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono"
                          >
                            Batch {ub.sourceFilename} · connector {ub.sourceSystem ?? 'csv_upload'} · sha256 {ub.sourceHash.slice(0, 12)}…
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="mt-1.5 text-slate-600">
                    No stored multi-hop lineage trace was recorded for statement line {selectedRow.statementLineKey}.
                  </p>
                )}
              </div>

              <div className="mt-2 max-h-64 overflow-auto">
                <table className="min-w-full divide-y divide-slate-200">
                  <caption className="sr-only">Contributing source rows for account {selectedRow.code}</caption>
                  <thead className="text-left text-slate-600">
                    <tr>
                      <th className="px-2 py-1">Date</th>
                      <th className="px-2 py-1">Period</th>
                      <th className="px-2 py-1">Ref</th>
                      <th className="px-2 py-1 text-right">Debit</th>
                      <th className="px-2 py-1 text-right">Credit</th>
                      <th className="px-2 py-1">Source</th>
                      <th className="px-2 py-1">Row</th>
                      <th className="px-2 py-1">Raw cells</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {drill.rows.map((row) => (
                      <tr key={`${row.entryId}-${row.rowNo}`}>
                        <td className="px-2 py-1 font-mono">{row.entryDate}</td>
                        <td className="px-2 py-1 font-mono">{row.periodCode}</td>
                        <td className="px-2 py-1 font-mono">{row.sourceRef ?? '—'}</td>
                        <td className="px-2 py-1 text-right font-mono tabular-nums">{row.debit}</td>
                        <td className="px-2 py-1 text-right font-mono tabular-nums">{row.credit}</td>
                        <td className="px-2 py-1">
                          {row.sourceFilename}
                          <span className="text-slate-500"> · {row.sourceHash.slice(0, 8)}…</span>
                        </td>
                        <td className="px-2 py-1 font-mono tabular-nums">{row.rowNo}</td>
                        <td className="px-2 py-1 font-mono text-slate-600">{row.rawCells.join(' | ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </aside>
      )}
      <ColdArchivePanel
        companyId={companyId}
        authToken={authToken}
        currency={currency}
        overview={archivingOverview}
        overviewError={archivingError}
        onUpdated={(nextOverview) => {
          setArchivingOverview(nextOverview);
          setArchivingError(null);
          void loadReport();
        }}
        onReloadOverview={() => void loadArchivingOverview()}
      />
    </div>
  );
}

type PlanningAction = 'scenarios' | 'forecast' | 'comparison';

interface PlanningFailure {
  readonly code: string;
  readonly message: string;
  readonly action: PlanningAction;
}

function toPlanningFailure(error: unknown, action: PlanningAction): PlanningFailure {
  if (error instanceof ApiClientError) {
    return { code: error.code, message: error.message, action };
  }
  return {
    code: 'INTERNAL_ERROR',
    message: error instanceof Error ? error.message : 'The planning report could not be loaded.',
    action,
  };
}

function toDriverFailure(error: unknown, action: 'preview' | 'commit'): DriverAuthoringFailure {
  if (error instanceof ApiClientError) {
    const rawIssues = error.details['issues'];
    const issues = Array.isArray(rawIssues)
      ? rawIssues.map((item) => String(item))
      : [];
    return { code: error.code, message: error.message, issues, action };
  }
  return {
    code: 'INTERNAL_ERROR',
    message: error instanceof Error ? error.message : 'Driver plan request failed.',
    issues: [],
    action,
  };
}

/**
 * Planning view of the Model Grid (MASTER_PROMPT §2.5 M2, §9.3.5 sheet tabs, §11.4).
 *
 * Independent server reads (scenarios, rolling forecast, scenario comparison, and chart of
 * accounts) plus driver authoring (preview -> named scenario commit) — every figure is a server
 * decimal string and every retry re-runs only the failed action.
 */
export function PlanningView(props: {
  readonly companyId: string | null;
  readonly authToken: string | null;
  readonly fiscalYear: number;
  readonly periodCount: number;
  readonly currency: string;
  readonly isOwner?: boolean;
  readonly onNavigate: (path: SpineRoutePath) => void;
  readonly forcedState?: 'loading' | 'empty' | 'error';
}): ReactElement {
  const { companyId, authToken, onNavigate, forcedState } = props;
  const periods = periodCodes(props.periodCount);

  const [scenarios, setScenarios] = useState<readonly ScenarioSummary[] | null>(null);
  const [scenarioState, setScenarioState] = useState<'loading' | 'idle' | 'error'>('loading');
  const [scenarioFailure, setScenarioFailure] = useState<PlanningFailure | null>(null);
  const [scenarioReload, setScenarioReload] = useState(0);

  const [accounts, setAccounts] = useState<readonly ChartAccountPayload[]>([]);
  const [chartState, setChartState] = useState<'loading' | 'idle' | 'error'>('loading');
  const [chartFailure, setChartFailure] = useState<{
    readonly code: string;
    readonly message: string;
  } | null>(null);
  const [chartReload, setChartReload] = useState(0);

  const [driverDraft, setDriverDraft] = useState<DriverPlanDraft>(() =>
    createInitialDriverPlanDraft(''),
  );
  const [previewResult, setPreviewResult] = useState<DriverPlanPreviewResponse | null>(null);
  const [commitResult, setCommitResult] = useState<DriverPlanCommitResponse | null>(null);
  const [actionBusy, setActionBusy] = useState<'preview' | 'commit' | null>(null);
  const [actionFailure, setActionFailure] = useState<DriverAuthoringFailure | null>(null);

  const [revShockPct, setRevShockPct] = useState<string>('0');
  const [cogsShockPct, setCogsShockPct] = useState<string>('0');
  const [sensitivityPreview, setSensitivityPreview] = useState<DriverPlanPreviewResponse | null>(null);
  const [sensitivityBusy, setSensitivityBusy] = useState<'preview' | 'commit' | null>(null);
  const [sensitivityNotice, setSensitivityNotice] = useState<string | null>(null);
  const [sensitivityError, setSensitivityError] = useState<string | null>(null);

  const [selection, setSelection] = useState<PlanningDefaults>({
    selectedScenario: null,
    baseScenario: null,
    targetScenario: null,
  });
  const { selectedScenario, baseScenario, targetScenario } = selection;
  // Empty string = automatic: the server resolves the cutoff to the last period that actually has
  // an active-batch posting, so the opening view is a real rolling forecast and never a guess.
  const [cutoff, setCutoff] = useState<string>('');
  const [forecast, setForecast] = useState<RollingForecastResponse | null>(null);
  const [forecastState, setForecastState] = useState<'loading' | 'idle' | 'error'>('loading');
  const [forecastFailure, setForecastFailure] = useState<PlanningFailure | null>(null);
  const [forecastReload, setForecastReload] = useState(0);

  const [comparison, setComparison] = useState<ScenarioComparisonResponse | null>(null);
  const [comparisonState, setComparisonState] = useState<'loading' | 'idle' | 'error'>('loading');
  const [comparisonFailure, setComparisonFailure] = useState<PlanningFailure | null>(null);
  const [comparisonReload, setComparisonReload] = useState(0);

  const [workflow, setWorkflow] = useState<WorkflowOverviewResponse | null>(null);
  const [workflowState, setWorkflowState] = useState<'loading' | 'idle' | 'error'>('loading');
  const [workflowFailure, setWorkflowFailure] = useState<{
    readonly code: string;
    readonly message: string;
  } | null>(null);
  const [workflowReload, setWorkflowReload] = useState(0);
  const [workflowBusy, setWorkflowBusy] = useState<string | null>(null);
  const [workflowActionFailure, setWorkflowActionFailure] = useState<WorkflowActionFailure | null>(
    null,
  );
  const [workflowNotice, setWorkflowNotice] = useState<string | null>(null);

  const [workforceWorkspace, setWorkforceWorkspace] = useState<WorkforceWorkspaceResponse | null>(
    null,
  );
  const [workforceState, setWorkforceState] = useState<'loading' | 'idle' | 'error'>('loading');
  const [workforceLoadFailure, setWorkforceLoadFailure] = useState<{
    readonly code: string;
    readonly message: string;
  } | null>(null);
  const [workforceReload, setWorkforceReload] = useState(0);
  const [workforceDraft, setWorkforceDraft] = useState<WorkforcePlanDraft>(() =>
    createInitialWorkforceDraft(props.fiscalYear, '', periods[0] ?? 'P01'),
  );
  const [workforcePreviewResult, setWorkforcePreviewResult] =
    useState<WorkforcePreviewResponse | null>(null);
  const [workforceCommitResult, setWorkforceCommitResult] =
    useState<WorkforceCommitResponse | null>(null);
  const [workforceBusy, setWorkforceBusy] = useState<'save' | 'preview' | 'commit' | null>(null);
  const [workforceActionFailure, setWorkforceActionFailure] =
    useState<WorkforceActionFailure | null>(null);
  const [workforceNotice, setWorkforceNotice] = useState<string | null>(null);

  useEffect(() => {
    if (companyId === null || authToken === null) return;
    let cancelled = false;
    setChartState('loading');
    setChartFailure(null);
    createApiClient({ getToken: () => authToken })
      .getChart(companyId)
      .then((result) => {
        if (cancelled) return;
        setAccounts(result.accounts);
        setChartState('idle');
        const firstPostable =
          result.accounts.find((account) => account.active && account.isPostable)?.code ?? '';
        if (firstPostable.length > 0) {
          setDriverDraft((previous) => ({
            ...previous,
            drivers: previous.drivers.map((row) =>
              row.accountCode.length === 0 ? { ...row, accountCode: firstPostable } : row,
            ),
          }));
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setAccounts([]);
        setChartState('error');
        const failure = toPlanningFailure(error, 'scenarios');
        setChartFailure({ code: failure.code, message: failure.message });
      });
    return () => {
      cancelled = true;
    };
  }, [companyId, authToken, chartReload]);

  useEffect(() => {
    if (companyId === null || authToken === null) return;
    let cancelled = false;
    setScenarioState('loading');
    setScenarioFailure(null);
    createApiClient({ getToken: () => authToken })
      .listPlanningScenarios(companyId)
      .then((result) => {
        if (cancelled) return;
        setScenarios(result.scenarios);
        setScenarioState('idle');
        setSelection((previous) => resolvePlanningDefaults(result.scenarios, previous));
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setScenarios(null);
        setScenarioState('error');
        setScenarioFailure(toPlanningFailure(error, 'scenarios'));
      });
    return () => {
      cancelled = true;
    };
  }, [companyId, authToken, scenarioReload]);

  useEffect(() => {
    if (companyId === null || authToken === null || selectedScenario === null) return;
    let cancelled = false;
    setForecastState('loading');
    setForecastFailure(null);
    createApiClient({ getToken: () => authToken })
      .getRollingForecast(companyId, {
        year: props.fiscalYear,
        scenario: selectedScenario,
        cutoffPeriod: cutoff === '' ? null : cutoff,
      })
      .then((result) => {
        if (cancelled) return;
        setForecast(result);
        setForecastState('idle');
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setForecast(null);
        setForecastState('error');
        setForecastFailure(toPlanningFailure(error, 'forecast'));
      });
    return () => {
      cancelled = true;
    };
  }, [companyId, authToken, selectedScenario, cutoff, props.fiscalYear, forecastReload]);

  useEffect(() => {
    if (
      companyId === null ||
      authToken === null ||
      baseScenario === null ||
      targetScenario === null ||
      baseScenario === targetScenario
    ) {
      setComparison(null);
      setComparisonState('idle');
      setComparisonFailure(null);
      return;
    }
    let cancelled = false;
    setComparisonState('loading');
    setComparisonFailure(null);
    createApiClient({ getToken: () => authToken })
      .compareScenarios(companyId, {
        year: props.fiscalYear,
        base: baseScenario,
        target: targetScenario,
      })
      .then((result) => {
        if (cancelled) return;
        setComparison(result);
        setComparisonState('idle');
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setComparison(null);
        setComparisonState('error');
        setComparisonFailure(toPlanningFailure(error, 'comparison'));
      });
    return () => {
      cancelled = true;
    };
  }, [companyId, authToken, baseScenario, targetScenario, props.fiscalYear, comparisonReload]);

  useEffect(() => {
    if (companyId === null || authToken === null) return;
    let cancelled = false;
    setWorkflowState('loading');
    setWorkflowFailure(null);
    createApiClient({ getToken: () => authToken })
      .getWorkflowOverview(companyId)
      .then((result) => {
        if (cancelled) return;
        setWorkflow(result);
        setWorkflowState('idle');
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setWorkflow(null);
        setWorkflowState('error');
        const failure = toPlanningFailure(error, 'scenarios');
        setWorkflowFailure({ code: failure.code, message: failure.message });
      });
    return () => {
      cancelled = true;
    };
  }, [companyId, authToken, workflowReload]);

  useEffect(() => {
    if (companyId === null || authToken === null) return;
    let cancelled = false;
    setWorkforceState('loading');
    setWorkforceLoadFailure(null);
    createApiClient({ getToken: () => authToken })
      .getWorkforceWorkspace(companyId, { year: props.fiscalYear })
      .then((result) => {
        if (cancelled) return;
        setWorkforceWorkspace(result);
        setWorkforceState('idle');
        const defaultAcct =
          result.accounts.find((account) => account.type === 'expense')?.code ??
          result.accounts[0]?.code ??
          '';
        const defaultPer = result.periods[0] ?? periods[0] ?? 'P01';
        setWorkforceDraft((previous) =>
          workforceDraftFromRecords(
            result.positions,
            result.fiscalYear,
            defaultAcct,
            defaultPer,
            previous,
          ),
        );
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setWorkforceWorkspace(null);
        setWorkforceState('error');
        const failure = toPlanningFailure(error, 'scenarios');
        setWorkforceLoadFailure({ code: failure.code, message: failure.message });
      });
    return () => {
      cancelled = true;
    };
  }, [companyId, authToken, props.fiscalYear, workforceReload]);

  if (forcedState === 'loading') {
    return <LoadingState label="Loading planning scenarios and the current plan versions from the server..." />;
  }

  if (forcedState === 'error') {
    return (
      <InlineErrorState
        code="PLANNING_UNAVAILABLE"
        message="The planning workspace could not be read for this company."
        onRetry={() => setScenarioReload((key) => key + 1)}
      />
    );
  }

  if (forcedState === 'empty') {
    return (
      <InlineEmptyState
        disclosure="No planning scenario exists for this company yet. A rolling forecast needs a scenario with plan lines, so import a budget or commit a driver plan first."
        ctaLabel="Import a Budget in Import Wizard"
        onAction={() => onNavigate('/import')}
      />
    );
  }

  if (companyId === null || authToken === null) {
    return (
      <InlineEmptyState
        disclosure="Sign in and create a company workspace before reading planning scenarios; every forecast and comparison figure is computed by the server."
        ctaLabel="Go to Sign In"
        onAction={() => onNavigate('/sign-in')}
      />
    );
  }

  if (scenarioState === 'loading' && scenarios === null) {
    return <LoadingState label="Loading planning scenarios and the current plan versions from the server..." />;
  }

  if (scenarioState === 'error') {
    return (
      <InlineErrorState
        code={scenarioFailure?.code ?? 'INTERNAL_ERROR'}
        message={scenarioFailure?.message ?? 'The scenario inventory could not be read for this company.'}
        onRetry={() => setScenarioReload((key) => key + 1)}
      />
    );
  }

  const runPreviewDriverPlan = async (): Promise<void> => {
    if (companyId === null || authToken === null) return;
    const built = buildDriverDefinitions(driverDraft, periods, { requireScenarioName: false });
    if (!built.ok) {
      setActionFailure({
        code: 'VALIDATION_FAILED',
        message: 'Driver plan validation failed; check the highlighted issues below.',
        issues: built.issues,
        action: 'preview',
      });
      return;
    }
    setActionBusy('preview');
    setActionFailure(null);
    setCommitResult(null);
    try {
      const result = await createApiClient({ getToken: () => authToken }).previewDriverPlan(
        companyId,
        {
          fiscalYear: props.fiscalYear,
          periods: [...periods],
          drivers: [...built.drivers],
        },
      );
      setPreviewResult(result);
    } catch (error: unknown) {
      setActionFailure(toDriverFailure(error, 'preview'));
    } finally {
      setActionBusy(null);
    }
  };

  const runCommitDriverPlan = async (): Promise<void> => {
    if (companyId === null || authToken === null) return;
    const built = buildDriverDefinitions(driverDraft, periods, { requireScenarioName: true });
    if (!built.ok) {
      setActionFailure({
        code: 'VALIDATION_FAILED',
        message: 'Driver plan validation failed; nothing was written.',
        issues: built.issues,
        action: 'commit',
      });
      return;
    }
    setActionBusy('commit');
    setActionFailure(null);
    try {
      const result = await createApiClient({ getToken: () => authToken }).commitDriverPlan(
        companyId,
        {
          fiscalYear: props.fiscalYear,
          scenarioName: built.scenarioName,
          scenarioKind: built.scenarioKind,
          periods: [...periods],
          drivers: [...built.drivers],
        },
      );
      setCommitResult(result);
      setSelection((previous) => ({ ...previous, selectedScenario: result.scenarioName }));
      setScenarioReload((key) => key + 1);
      setForecastReload((key) => key + 1);
      setComparisonReload((key) => key + 1);
      setWorkflowReload((key) => key + 1);
    } catch (error: unknown) {
      setActionFailure(toDriverFailure(error, 'commit'));
    } finally {
      setActionBusy(null);
    }
  };

  const runSensitivityPreview = async (
    nextRevPct = revShockPct,
    nextCogsPct = cogsShockPct,
  ): Promise<void> => {
    if (companyId === null || authToken === null) return;
    const built = buildDriverDefinitions(driverDraft, periods, { requireScenarioName: false });
    if (!built.ok) {
      setSensitivityError(built.issues.join(' · '));
      return;
    }
    setSensitivityBusy('preview');
    setSensitivityError(null);
    setSensitivityNotice(null);
    try {
      const result = await createApiClient({ getToken: () => authToken }).previewDriverPlan(
        companyId,
        {
          fiscalYear: props.fiscalYear,
          periods: [...periods],
          drivers: [...built.drivers],
          shocks: {
            revenuePct: nextRevPct,
            cogsPct: nextCogsPct,
          },
        },
      );
      setSensitivityPreview(result);
    } catch (error: unknown) {
      setSensitivityError(
        error instanceof ApiClientError
          ? `[${error.code}] ${error.message}`
          : error instanceof Error
            ? error.message
            : 'Sensitivity preview failed.',
      );
    } finally {
      setSensitivityBusy(null);
    }
  };

  const runSaveShockedScenario = async (): Promise<void> => {
    if (companyId === null || authToken === null) return;
    const built = buildDriverDefinitions(driverDraft, periods, { requireScenarioName: true });
    if (!built.ok) {
      setSensitivityError(built.issues.join(' · '));
      return;
    }
    setSensitivityBusy('commit');
    setSensitivityError(null);
    setSensitivityNotice(null);
    try {
      const result = await createApiClient({ getToken: () => authToken }).commitDriverPlan(
        companyId,
        {
          fiscalYear: props.fiscalYear,
          scenarioName: `${built.scenarioName} (Sensitivity ${revShockPct}%/${cogsShockPct}%)`,
          scenarioKind: built.scenarioKind,
          periods: [...periods],
          drivers: [...built.drivers],
          shocks: {
            revenuePct: revShockPct,
            cogsPct: cogsShockPct,
          },
        },
      );
      setSensitivityNotice(
        `Saved shocked scenario "${result.scenarioName}" v${String(result.versionNo)} (${result.grandTotal}).`,
      );
      setSelection((previous) => ({ ...previous, selectedScenario: result.scenarioName }));
      setScenarioReload((key) => key + 1);
      setForecastReload((key) => key + 1);
      setComparisonReload((key) => key + 1);
      setWorkflowReload((key) => key + 1);
    } catch (error: unknown) {
      setSensitivityError(
        error instanceof ApiClientError
          ? `[${error.code}] ${error.message}`
          : error instanceof Error
            ? error.message
            : 'Saving shocked scenario failed.',
      );
    } finally {
      setSensitivityBusy(null);
    }
  };

  const toWorkflowActionFailure = (error: unknown): WorkflowActionFailure => {
    if (error instanceof ApiClientError) {
      const rawIssues = error.details['issues'];
      const issues = Array.isArray(rawIssues) ? rawIssues.map((item) => String(item)) : [];
      return { code: error.code, message: error.message, issues };
    }
    return {
      code: 'INTERNAL_ERROR',
      message: error instanceof Error ? error.message : 'Workflow request failed.',
      issues: [],
    };
  };

  const runCreateApprovalTask = async (requestBody: CreateApprovalTaskRequest): Promise<void> => {
    if (companyId === null || authToken === null) return;
    setWorkflowBusy('create-task');
    setWorkflowActionFailure(null);
    setWorkflowNotice(null);
    try {
      const created = await createApiClient({ getToken: () => authToken }).createApprovalTask(
        companyId,
        requestBody,
      );
      setWorkflowNotice(
        `Created draft approval task "${created.title}" for ${created.scenarioName} v${String(created.versionNo)}.`,
      );
      setWorkflowReload((key) => key + 1);
    } catch (error: unknown) {
      setWorkflowActionFailure(toWorkflowActionFailure(error));
    } finally {
      setWorkflowBusy(null);
    }
  };

  const runTransitionApprovalTask = async (
    taskId: string,
    requestBody: TransitionApprovalTaskRequest,
  ): Promise<void> => {
    if (companyId === null || authToken === null) return;
    setWorkflowBusy('transition-task');
    setWorkflowActionFailure(null);
    setWorkflowNotice(null);
    try {
      const updated = await createApiClient({ getToken: () => authToken }).transitionApprovalTask(
        companyId,
        taskId,
        requestBody,
      );
      setWorkflowNotice(`Approval task "${updated.title}" transitioned to ${updated.status}.`);
      setWorkflowReload((key) => key + 1);
    } catch (error: unknown) {
      setWorkflowActionFailure(toWorkflowActionFailure(error));
    } finally {
      setWorkflowBusy(null);
    }
  };

  const runCreateWorkflowComment = async (
    requestBody: CreateWorkflowCommentRequest,
  ): Promise<void> => {
    if (companyId === null || authToken === null) return;
    setWorkflowBusy('create-comment');
    setWorkflowActionFailure(null);
    setWorkflowNotice(null);
    try {
      const created = await createApiClient({ getToken: () => authToken }).createWorkflowComment(
        companyId,
        requestBody,
      );
      setWorkflowNotice(`Posted comment on ${created.anchorKey} (${created.scenarioName} v${String(created.versionNo)}).`);
      setWorkflowReload((key) => key + 1);
    } catch (error: unknown) {
      setWorkflowActionFailure(toWorkflowActionFailure(error));
    } finally {
      setWorkflowBusy(null);
    }
  };

  const runMarkNotificationRead = async (notificationId: string): Promise<void> => {
    if (companyId === null || authToken === null) return;
    setWorkflowBusy('mark-read');
    setWorkflowActionFailure(null);
    setWorkflowNotice(null);
    try {
      await createApiClient({ getToken: () => authToken }).markNotificationRead(
        companyId,
        notificationId,
      );
      setWorkflowReload((key) => key + 1);
    } catch (error: unknown) {
      setWorkflowActionFailure(toWorkflowActionFailure(error));
    } finally {
      setWorkflowBusy(null);
    }
  };

  const runAddCompanyMember = async (requestBody: AddCompanyMemberRequest): Promise<void> => {
    if (companyId === null || authToken === null) return;
    setWorkflowBusy('add-member');
    setWorkflowActionFailure(null);
    setWorkflowNotice(null);
    try {
      const member = await createApiClient({ getToken: () => authToken }).addCompanyMember(
        companyId,
        requestBody,
      );
      setWorkflowNotice(`Granted ${member.role} access to ${member.displayName} (${member.email}).`);
      setWorkflowReload((key) => key + 1);
    } catch (error: unknown) {
      setWorkflowActionFailure(toWorkflowActionFailure(error));
    } finally {
      setWorkflowBusy(null);
    }
  };

  const retryDriverAction = (): void => {
    if (actionFailure?.action === 'commit') {
      void runCommitDriverPlan();
      return;
    }
    void runPreviewDriverPlan();
  };

  const toWorkforceFailure = (
    error: unknown,
    action: 'save' | 'preview' | 'commit',
  ): WorkforceActionFailure => {
    if (error instanceof ApiClientError) {
      const rawIssues = error.details['issues'];
      const issues = Array.isArray(rawIssues) ? rawIssues.map((item) => String(item)) : [];
      return { code: error.code, message: error.message, issues, action };
    }
    return {
      code: 'INTERNAL_ERROR',
      message: error instanceof Error ? error.message : 'Workforce request failed.',
      issues: [],
      action,
    };
  };

  const workforcePeriods = workforceWorkspace?.periods ?? periods;

  const runSaveWorkforceRoster = async (): Promise<void> => {
    if (companyId === null || authToken === null) return;
    const built = buildWorkforcePositionsPayload(workforceDraft, workforcePeriods, {
      requireScenarioName: false,
      allowEmpty: true,
    });
    if (!built.ok) {
      setWorkforceActionFailure({
        code: 'VALIDATION_FAILED',
        message: 'Workforce roster validation failed; no positions were saved.',
        issues: built.issues,
        action: 'save',
      });
      return;
    }
    setWorkforceBusy('save');
    setWorkforceActionFailure(null);
    setWorkforceNotice(null);
    try {
      const updated = await createApiClient({ getToken: () => authToken }).saveWorkforcePositions(
        companyId,
        {
          fiscalYear: props.fiscalYear,
          positions: [...built.positions],
        },
      );
      setWorkforceWorkspace(updated);
      setWorkforceNotice(`Saved ${String(updated.positions.length)} Workforce position(s) to database.`);
      setWorkforceDraft((prev) =>
        workforceDraftFromRecords(
          updated.positions,
          updated.fiscalYear,
          updated.accounts.find((account) => account.type === 'expense')?.code ??
            updated.accounts[0]?.code ??
            '',
          updated.periods[0] ?? 'P01',
          prev,
        ),
      );
    } catch (error: unknown) {
      setWorkforceActionFailure(toWorkforceFailure(error, 'save'));
    } finally {
      setWorkforceBusy(null);
    }
  };

  const runPreviewWorkforcePlan = async (): Promise<void> => {
    if (companyId === null || authToken === null) return;
    const built = buildWorkforcePositionsPayload(workforceDraft, workforcePeriods, {
      requireScenarioName: false,
    });
    if (!built.ok) {
      setWorkforceActionFailure({
        code: 'VALIDATION_FAILED',
        message: 'Workforce preview validation failed; check highlighted issues below.',
        issues: built.issues,
        action: 'preview',
      });
      return;
    }
    setWorkforceBusy('preview');
    setWorkforceActionFailure(null);
    setWorkforceNotice(null);
    setWorkforceCommitResult(null);
    try {
      const result = await createApiClient({ getToken: () => authToken }).previewWorkforcePlan(
        companyId,
        {
          fiscalYear: props.fiscalYear,
          periods: [...workforcePeriods],
          positions: [...built.positions],
        },
      );
      setWorkforcePreviewResult(result);
    } catch (error: unknown) {
      setWorkforceActionFailure(toWorkforceFailure(error, 'preview'));
    } finally {
      setWorkforceBusy(null);
    }
  };

  const runCommitWorkforcePlan = async (): Promise<void> => {
    if (companyId === null || authToken === null) return;
    const built = buildWorkforcePositionsPayload(workforceDraft, workforcePeriods, {
      requireScenarioName: true,
    });
    if (!built.ok) {
      setWorkforceActionFailure({
        code: 'VALIDATION_FAILED',
        message: 'Workforce commit validation failed; nothing was written.',
        issues: built.issues,
        action: 'commit',
      });
      return;
    }
    setWorkforceBusy('commit');
    setWorkforceActionFailure(null);
    setWorkforceNotice(null);
    try {
      const result = await createApiClient({ getToken: () => authToken }).commitWorkforcePlan(
        companyId,
        {
          fiscalYear: props.fiscalYear,
          scenarioName: built.scenarioName,
          scenarioKind: built.scenarioKind,
          periods: [...workforcePeriods],
          positions: [...built.positions],
          saveRoster: true,
        },
      );
      setWorkforcePreviewResult(result.preview);
      setWorkforceCommitResult(result);
      setWorkforceNotice(
        `Committed ${result.commit.scenarioName} v${String(result.commit.versionNo)} from Workforce module.`,
      );
      setSelection((previous) => ({ ...previous, selectedScenario: result.commit.scenarioName }));
      setScenarioReload((key) => key + 1);
      setForecastReload((key) => key + 1);
      setComparisonReload((key) => key + 1);
      setWorkflowReload((key) => key + 1);
      setWorkforceReload((key) => key + 1);
    } catch (error: unknown) {
      setWorkforceActionFailure(toWorkforceFailure(error, 'commit'));
    } finally {
      setWorkforceBusy(null);
    }
  };

  const retryWorkforceAction = (): void => {
    if (workforceActionFailure?.action === 'save') {
      void runSaveWorkforceRoster();
      return;
    }
    if (workforceActionFailure?.action === 'commit') {
      void runCommitWorkforcePlan();
      return;
    }
    void runPreviewWorkforcePlan();
  };

  const authoringPanel = (
    <DriverAuthoringPanel
      fiscalYear={props.fiscalYear}
      periods={periods}
      currency={props.currency}
      accounts={accounts}
      chartState={chartState}
      chartFailure={chartFailure}
      onRetryChart={() => setChartReload((key) => key + 1)}
      onOpenCoaMapper={() => onNavigate('/coa-mapper')}
      draft={driverDraft}
      onChangeDraft={setDriverDraft}
      previewResult={previewResult}
      commitResult={commitResult}
      actionBusy={actionBusy}
      actionFailure={actionFailure}
      onPreview={() => void runPreviewDriverPlan()}
      onCommit={() => void runCommitDriverPlan()}
      onRetryAction={retryDriverAction}
    />
  );

  const sensitivityPanel = (
    <SensitivitySlidersPanel
      currency={props.currency}
      revShockPct={revShockPct}
      cogsShockPct={cogsShockPct}
      busy={sensitivityBusy}
      preview={sensitivityPreview}
      error={sensitivityError}
      notice={sensitivityNotice}
      onChangeRevPct={setRevShockPct}
      onChangeCogsPct={setCogsShockPct}
      onReset={() => {
        setRevShockPct('0');
        setCogsShockPct('0');
        setSensitivityPreview(null);
        setSensitivityError(null);
        setSensitivityNotice(null);
      }}
      onPreviewImpact={() => void runSensitivityPreview()}
      onSaveShockedScenario={() => void runSaveShockedScenario()}
    />
  );

  const workforcePanel = (
    <WorkforcePanel
      workspace={workforceWorkspace}
      loadState={workforceState}
      loadFailure={workforceLoadFailure}
      onRetryLoad={() => setWorkforceReload((key) => key + 1)}
      onOpenCoaMapper={() => onNavigate('/coa-mapper')}
      draft={workforceDraft}
      onChangeDraft={setWorkforceDraft}
      previewResult={workforcePreviewResult}
      commitResult={workforceCommitResult}
      actionBusy={workforceBusy}
      actionFailure={workforceActionFailure}
      actionNotice={workforceNotice}
      onSaveRoster={() => void runSaveWorkforceRoster()}
      onPreview={() => void runPreviewWorkforcePlan()}
      onCommit={() => void runCommitWorkforcePlan()}
      onRetryAction={retryWorkforceAction}
    />
  );

  const workflowPanel = (
    <WorkflowPanel
      workflow={workflow}
      workflowState={workflowState}
      workflowFailure={workflowFailure}
      onRetryLoad={() => setWorkflowReload((key) => key + 1)}
      actionBusy={workflowBusy}
      actionFailure={workflowActionFailure}
      actionNotice={workflowNotice}
      accounts={accounts}
      periods={periods}
      onCreateTask={(req) => void runCreateApprovalTask(req)}
      onTransitionTask={(id, req) => void runTransitionApprovalTask(id, req)}
      onCreateComment={(req) => void runCreateWorkflowComment(req)}
      onMarkNotificationRead={(id) => void runMarkNotificationRead(id)}
      onAddMember={(req) => void runAddCompanyMember(req)}
    />
  );

  const salesPanel = (
    <SalesPlanningPanel
      companyId={props.companyId}
      authToken={props.authToken}
      fiscalYear={props.fiscalYear}
      {...(props.forcedState !== undefined ? { forcedState: props.forcedState } : {})}
      onCommitted={() => {
        setScenarioReload((k) => k + 1);
        setForecastReload((k) => k + 1);
      }}
      onOpenImport={() => onNavigate('/import')}
    />
  );

  const lrpPanel = (
    <LongRangePlanPanel
      companyId={props.companyId}
      authToken={props.authToken}
      {...(props.forcedState !== undefined ? { forcedState: props.forcedState } : {})}
      onOpenImport={() => onNavigate('/import')}
    />
  );

  const monteCarloPanel = (
    <MonteCarloPanel
      companyId={companyId}
      authToken={authToken}
      fiscalYear={props.fiscalYear}
      periods={periods}
      accounts={accounts}
      scenarios={scenarios}
      onOpenImport={() => onNavigate('/import')}
      {...(forcedState !== undefined ? { forcedState } : {})}
    />
  );

  if (scenarios === null || scenarios.length === 0) {
    return (
      <div className="space-y-6">
        <InlineEmptyState
          disclosure="This company has no planning scenario yet. Import a budget, save a Workforce roster, or commit a driver plan below; until then there is no plan to forecast or compare, and nothing here is invented."
          ctaLabel="Import a Budget in Import Wizard"
          onAction={() => onNavigate('/import')}
        />
        {authoringPanel}
        {sensitivityPanel}
        {workforcePanel}
        {salesPanel}
        {lrpPanel}
        {monteCarloPanel}
        {workflowPanel}
      </div>
    );
  }

  const forecastReady = forecast !== null && forecastState === 'idle';
  const comparisonReady =
    comparison !== null &&
    comparisonState === 'idle' &&
    baseScenario !== null &&
    targetScenario !== null &&
    baseScenario !== targetScenario;

  return (
    <div className="space-y-6">
      {authoringPanel}
      {sensitivityPanel}

      <ScenarioInventory
        scenarios={scenarios}
        selectedScenario={selectedScenario}
        onSelect={(scenarioName) =>
          setSelection((previous) => ({ ...previous, selectedScenario: scenarioName }))
        }
      />

      <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="planning-scenario" className="block text-xs font-medium text-slate-600">
              Forecast scenario
            </label>
            <select
              id="planning-scenario"
              value={selectedScenario ?? ''}
              onChange={(event) =>
                setSelection((previous) => ({ ...previous, selectedScenario: event.target.value }))
              }
              className="mt-1 rounded border border-slate-300 px-3 py-1.5 text-sm"
            >
              {scenarios.map((scenario) => (
                <option key={scenario.scenarioId} value={scenario.name}>
                  {scenario.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="planning-cutoff" className="block text-xs font-medium text-slate-600">
              Last closed actual period
            </label>
            <select
              id="planning-cutoff"
              value={cutoff}
              onChange={(event) => setCutoff(event.target.value)}
              className="mt-1 rounded border border-slate-300 px-3 py-1.5 text-sm"
            >
              <option value="">Automatic — last period with actual postings</option>
              {periods.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            onClick={() => setForecastReload((key) => key + 1)}
            className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800"
          >
            Recalculate forecast
          </button>
        </div>

        <p className="text-xs text-slate-600">
          The cutoff decides which periods are read as closed actuals and which are forecast. Automatic
          uses the server&apos;s last period that actually has an active-batch posting; the table below
          names the resolved cutoff and both period sets, so the basis is never implied.
        </p>

        {forecastState === 'loading' && (
          <LoadingState label="Loading the rolling forecast for the selected scenario and cutoff..." />
        )}
        {forecastState === 'error' && forecastFailure !== null && (
          <InlineErrorState
            code={forecastFailure.code}
            message={forecastFailure.message}
            onRetry={() => setForecastReload((key) => key + 1)}
          />
        )}
        {forecastReady && <RollingForecastTable report={forecast} currency={props.currency} />}
      </section>

      <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="planning-base" className="block text-xs font-medium text-slate-600">
              Base scenario
            </label>
            <select
              id="planning-base"
              value={baseScenario ?? ''}
              onChange={(event) =>
                setSelection((previous) => ({ ...previous, baseScenario: event.target.value }))
              }
              className="mt-1 rounded border border-slate-300 px-3 py-1.5 text-sm"
            >
              {scenarios.map((scenario) => (
                <option key={scenario.scenarioId} value={scenario.name}>
                  {scenario.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="planning-target" className="block text-xs font-medium text-slate-600">
              Target scenario
            </label>
            <select
              id="planning-target"
              value={targetScenario ?? ''}
              onChange={(event) =>
                setSelection((previous) => ({ ...previous, targetScenario: event.target.value }))
              }
              className="mt-1 rounded border border-slate-300 px-3 py-1.5 text-sm"
            >
              {scenarios.map((scenario) => (
                <option key={scenario.scenarioId} value={scenario.name}>
                  {scenario.name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            onClick={() => setComparisonReload((key) => key + 1)}
            className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800"
          >
            Compare scenarios
          </button>
        </div>

        {scenarios.length < 2 && (
          <PartialBanner detail="Scenario comparison needs two scenarios and this company has one. No comparison is shown and no second scenario was invented." />
        )}
        {scenarios.length >= 2 && baseScenario !== null && baseScenario === targetScenario && (
          <PartialBanner detail="Base and target are the same scenario. Pick two different scenarios to see a real comparison." />
        )}
        {comparisonState === 'loading' && (
          <LoadingState label="Loading the scenario comparison from the server..." />
        )}
        {comparisonState === 'error' && comparisonFailure !== null && (
          <InlineErrorState
            code={comparisonFailure.code}
            message={comparisonFailure.message}
            onRetry={() => setComparisonReload((key) => key + 1)}
          />
        )}
        {comparisonReady && <ScenarioComparisonTable report={comparison} currency={props.currency} />}
      </section>

      {workforcePanel}

      {salesPanel}

      {lrpPanel}

      {monteCarloPanel}

      {workflowPanel}

      <PluginStudioPanel
        client={createApiClient({ getToken: () => authToken })}
        companyId={companyId}
        isOwner={props.isOwner === true}
      />

      <SpreadsheetAddinPanel
        companyId={companyId}
        authToken={authToken}
        fiscalYear={props.fiscalYear}
        onSynced={() => {
          setScenarioReload((key) => key + 1);
          setForecastReload((key) => key + 1);
          setComparisonReload((key) => key + 1);
          setWorkflowReload((key) => key + 1);
        }}
        onOpenImport={() => onNavigate('/import')}
        {...(forcedState !== undefined ? { forcedState } : {})}
      />
    </div>
  );
}

export function SensitivitySlidersPanel(props: {
  readonly currency: string;
  readonly revShockPct: string;
  readonly cogsShockPct: string;
  readonly busy: 'preview' | 'commit' | null;
  readonly preview: DriverPlanPreviewResponse | null;
  readonly error: string | null;
  readonly notice: string | null;
  readonly onChangeRevPct: (next: string) => void;
  readonly onChangeCogsPct: (next: string) => void;
  readonly onReset: () => void;
  readonly onPreviewImpact: () => void;
  readonly onSaveShockedScenario: () => void;
}): ReactElement {
  const accountCodes =
    props.preview !== null ? Object.keys(props.preview.totalsByAccount).sort() : [];

  return (
    <section
      aria-labelledby="sensitivity-sliders-heading"
      data-testid="sensitivity-sliders-section"
      className="space-y-4 rounded-lg border border-slate-200 bg-white p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="sensitivity-sliders-heading" className="text-base font-semibold text-slate-900">
            Interactive What-If Sensitivity Sliders
          </h2>
          <p className="mt-0.5 text-xs text-slate-600">
            Test revenue and COGS shocks (-50% to +50%) on the server kernel without altering your saved baseline plan until you click Save Shocked Scenario.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={props.onReset}
            className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Reset 0%
          </button>
          <button
            type="button"
            disabled={props.busy !== null}
            onClick={props.onPreviewImpact}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50"
          >
            {props.busy === 'preview' ? 'Computing Impact…' : 'Preview Impact'}
          </button>
          <button
            type="button"
            disabled={props.busy !== null}
            onClick={props.onSaveShockedScenario}
            className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {props.busy === 'commit' ? 'Saving Scenario…' : 'Save Shocked Scenario'}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="rounded border border-slate-200 bg-slate-50 p-3">
          <div className="flex items-center justify-between text-xs">
            <label htmlFor="sensitivity-rev-slider" className="font-medium text-slate-800">
              Revenue Driver Sensitivity (%)
            </label>
            <span className="font-mono font-semibold tabular-nums text-slate-900">
              {props.revShockPct}%
            </span>
          </div>
          <input
            id="sensitivity-rev-slider"
            data-testid="sensitivity-rev-slider"
            type="range"
            min="-50"
            max="50"
            step="1"
            value={props.revShockPct}
            onChange={(event) => props.onChangeRevPct(event.target.value)}
            className="mt-2 w-full accent-slate-900"
          />
        </div>

        <div className="rounded border border-slate-200 bg-slate-50 p-3">
          <div className="flex items-center justify-between text-xs">
            <label htmlFor="sensitivity-cogs-slider" className="font-medium text-slate-800">
              COGS / Cost Driver Sensitivity (%)
            </label>
            <span className="font-mono font-semibold tabular-nums text-slate-900">
              {props.cogsShockPct}%
            </span>
          </div>
          <input
            id="sensitivity-cogs-slider"
            data-testid="sensitivity-cogs-slider"
            type="range"
            min="-50"
            max="50"
            step="1"
            value={props.cogsShockPct}
            onChange={(event) => props.onChangeCogsPct(event.target.value)}
            className="mt-2 w-full accent-slate-900"
          />
        </div>
      </div>

      {props.error !== null && (
        <div role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-xs text-red-900">
          {props.error}
        </div>
      )}

      {props.notice !== null && (
        <div role="status" className="rounded border border-emerald-300 bg-emerald-50 p-3 text-xs text-emerald-950">
          {props.notice}
        </div>
      )}

      {props.preview !== null && accountCodes.length > 0 && (
        <div className="overflow-x-auto rounded border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <caption className="sr-only">
              Server-computed What-If sensitivity impact across accounts ({props.currency})
            </caption>
            <thead className="bg-slate-50 text-left uppercase tracking-wide text-slate-600">
              <tr>
                <th scope="col" className="px-3 py-2">Account</th>
                <th scope="col" className="px-3 py-2 text-right">Baseline ({props.currency})</th>
                <th scope="col" className="px-3 py-2 text-right">Shocked ({props.currency})</th>
                <th scope="col" className="px-3 py-2 text-right">Delta ({props.currency})</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {accountCodes.map((code) => {
                const baseAmt = props.preview?.baselineTotalsByAccount?.[code] ?? props.preview?.totalsByAccount[code] ?? '0.00';
                const shockedAmt = props.preview?.totalsByAccount[code] ?? '0.00';
                const deltaAmt = props.preview?.deltasByAccount?.[code] ?? '0.00';
                return (
                  <tr key={code}>
                    <th scope="row" className="px-3 py-2 text-left font-mono font-medium text-slate-900">
                      {code}
                    </th>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">
                      {baseAmt}
                    </td>
                    <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-slate-900">
                      {shockedAmt}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                      {deltaAmt}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export interface ModelGridPageProps extends SpinePageProps {
  /** Test/deep-link entry point for one of the screen's views (`?tab=` mirrors it in the browser). */
  readonly initialView?: GridView;
}

/**
 * Model Grid (MASTER_PROMPT §9.3.5; Spine Gates G2/G6).
 *
 * One of the seven spine screens, with two views inside it: the actuals trial balance with
 * drill-to-source, and the M2 planning workspace (scenario inventory, rolling forecast, scenario
 * comparison). Keeping planning inside this screen preserves the §9.1 seven-screen inventory.
 */
export default function ModelGridPage({
  onNavigate,
  forcedState,
  initialView,
}: ModelGridPageProps): ReactElement {
  const { company, authToken, userRole } = useWorkspaceStore();

  const [view, setView] = useState<GridView>(() => {
    if (initialView !== undefined) return initialView;
    if (typeof window === 'undefined') return 'actuals';
    const tab = new URLSearchParams(window.location.search).get('tab');
    if (tab === 'planning') return 'planning';
    if (tab === 'close') return 'close';
    if (tab === 'exceptions') return 'exceptions';
    return 'actuals';
  });

  const selectView = (next: GridView): void => {
    setView(next);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', next);
      window.history.replaceState({}, '', `${url.pathname}${url.search}`);
    }
  };

  const tabRefs = useRef<Partial<Record<GridView, HTMLButtonElement | null>>>({});

  const gridTabs: ReadonlyArray<{ readonly id: GridView; readonly label: string }> = [
    { id: 'actuals', label: 'Actuals view' },
    { id: 'planning', label: 'Planning view' },
    { id: 'close', label: 'Close view' },
    { id: 'exceptions', label: 'Exceptions view' },
  ];

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const idx = gridTabs.findIndex((t) => t.id === view);
    if (idx < 0) return;
    let nextIdx: number | null = null;
    if (event.key === 'ArrowRight') nextIdx = (idx + 1) % gridTabs.length;
    else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + gridTabs.length) % gridTabs.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = gridTabs.length - 1;
    if (nextIdx === null) return;
    event.preventDefault();
    const nextTab = gridTabs[nextIdx]!;
    selectView(nextTab.id);
    tabRefs.current[nextTab.id]?.focus();
  };

  const companyId = company?.id ?? null;

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Model Grid</h1>
          <p className="mt-1 text-sm text-slate-600">
            Actuals and planning in one workspace. Every figure is a server-issued decimal string; no
            amount on this screen is computed in the browser.
          </p>
        </div>
        <div
          role="tablist"
          aria-label="Model Grid Views"
          onKeyDown={handleTabKeyDown}
          className="flex flex-wrap gap-2"
        >
          {gridTabs.map((tab) => (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[tab.id] = el;
              }}
              id={`model-grid-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={view === tab.id}
              aria-controls={`model-grid-panel-${tab.id}`}
              tabIndex={view === tab.id ? 0 : -1}
              onClick={() => selectView(tab.id)}
              className={`rounded px-3 py-1.5 text-sm font-medium ${
                view === tab.id
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div
        id={`model-grid-panel-${view}`}
        role="tabpanel"
        aria-label={gridTabs.find((t) => t.id === view)?.label}
        aria-labelledby={`model-grid-tab-${view}`}
      >
        {view === 'actuals' ? (
          <ActualsGrid
            companyId={companyId}
            authToken={authToken}
            currency={company?.currency ?? 'USD'}
            periodCount={company?.periodCount ?? 12}
            fiscalYear={company?.fiscalYear ?? null}
            onNavigate={onNavigate}
            {...(forcedState !== undefined ? { forcedState } : {})}
          />
        ) : view === 'planning' ? (
          <PlanningView
            companyId={companyId}
            authToken={authToken}
            fiscalYear={company?.fiscalYear ?? new Date().getFullYear()}
            periodCount={company?.periodCount ?? 12}
            currency={company?.currency ?? 'USD'}
            isOwner={userRole === 'owner'}
            onNavigate={onNavigate}
            {...(forcedState !== undefined ? { forcedState } : {})}
          />
        ) : view === 'close' ? (
          <div className="space-y-6">
            <CloseManagementPanel
              companyId={companyId}
              authToken={authToken}
              fiscalYear={company?.fiscalYear ?? new Date().getFullYear()}
              onNavigate={onNavigate}
              onOpenExceptions={() => selectView('exceptions')}
              {...(forcedState !== undefined ? { forcedState } : {})}
            />
            {companyId !== null && authToken !== null && forcedState === undefined && (
              <SoxControlsPanel
                companyId={companyId}
                authToken={authToken}
                onNavigate={onNavigate}
              />
            )}
          </div>
        ) : (
          <ExceptionsInboxPanel
            companyId={companyId}
            authToken={authToken}
            fiscalYear={company?.fiscalYear ?? new Date().getFullYear()}
            onNavigate={onNavigate}
            {...(forcedState !== undefined ? { forcedState } : {})}
          />
        )}
      </div>
    </section>
  );
}
