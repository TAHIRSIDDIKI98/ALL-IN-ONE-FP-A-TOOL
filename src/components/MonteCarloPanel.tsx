import { useCallback, useEffect, useState, type ReactElement } from 'react';
import type { ScenarioSummary } from '../../shared/planning.js';
import {
  ApiClientError,
  createApiClient,
  type AssumptionRangeInput,
  type ChartAccountPayload,
  type DistributionKind,
  type MonteCarloRunRequest,
  type PersistedSimulationRun,
} from '../api/client.js';
import {
  InlineEmptyState,
  InlineErrorState,
  LoadingState,
  PartialBanner,
} from './StateFrame.js';

export interface MonteCarloPanelProps {
  readonly companyId: string | null;
  readonly authToken: string | null;
  readonly fiscalYear: number;
  readonly periods: readonly string[];
  readonly accounts?: readonly ChartAccountPayload[];
  readonly scenarios?: readonly ScenarioSummary[] | null;
  readonly forcedState?: 'loading' | 'empty' | 'error';
  readonly initialRuns?: readonly PersistedSimulationRun[];
  readonly initialActiveRun?: PersistedSimulationRun | null;
  readonly initialShowComposer?: boolean;
  readonly onOpenImport?: () => void;
}

interface EditableAssumptionDriverRow {
  readonly driverKey: string;
  readonly accountCode: string;
  readonly assumptionLabel: string;
  readonly amount: string;
  readonly distribution: DistributionKind;
  readonly minFactor: string;
  readonly modeFactor: string;
  readonly maxFactor: string;
  readonly stdDevFactor: string;
}

function buildDefaultAssumptionRows(
  accounts?: readonly ChartAccountPayload[],
): EditableAssumptionDriverRow[] {
  const postable = (accounts ?? []).filter((a) => a.isPostable && a.active);
  const revAccount = postable.find((a) => a.type === 'revenue')?.code ?? 'pl.revenue.product';
  const expAccount = postable.find((a) => a.type === 'expense')?.code ?? 'pl.opex.ga';
  return [
    {
      driverKey: 'rev.product',
      accountCode: revAccount,
      assumptionLabel: 'Monthly Product Revenue Assumption',
      amount: '1000.00',
      distribution: 'uniform',
      minFactor: '0.800000',
      modeFactor: '1.000000',
      maxFactor: '1.200000',
      stdDevFactor: '0.100000',
    },
    {
      driverKey: 'opex.ga',
      accountCode: expAccount,
      assumptionLabel: 'Monthly G&A Spend Assumption',
      amount: '200.00',
      distribution: 'uniform',
      minFactor: '0.900000',
      modeFactor: '1.000000',
      maxFactor: '1.100000',
      stdDevFactor: '0.050000',
    },
  ];
}

function createSimulationIdempotencyKey(seedText: string, iterText: string, seq: number): string {
  const cleanSeed = seedText.trim() || '42';
  const cleanIter = iterText.trim() || '10';
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return `mc-s${cleanSeed}-n${cleanIter}-${globalThis.crypto.randomUUID().slice(0, 8)}`;
  }
  return `mc-s${cleanSeed}-n${cleanIter}-${String(seq)}`;
}

function isZeroSpread(spread: string): boolean {
  return spread === '0' || spread === '0.00' || spread === '0.000';
}

/**
 * Deterministic Monte Carlo & Tornado Sensitivity Panel (`SPEC §8.1` WI-0060C, DEC-015, DEC-039).
 *
 * Mounted inside `/model-grid?tab=planning`:
 * - Explicitly discloses `"Simulated Assumption Distribution"`, committed `seed`, and `iterationCount` (§1.6-4).
 * - Zero client percentile/Tornado monetary arithmetic (E11); all monetary strings are server-issued Decimals.
 * - Zero `.rounded-full` status pills (TASTE1) and strict `tabular-nums` alignment (TASTE2).
 */
export function MonteCarloPanel({
  companyId,
  authToken,
  fiscalYear,
  periods,
  accounts,
  scenarios,
  forcedState,
  initialRuns,
  initialActiveRun,
  initialShowComposer = false,
  onOpenImport,
}: MonteCarloPanelProps): ReactElement {
  const [runs, setRuns] = useState<readonly PersistedSimulationRun[]>(initialRuns ?? []);
  const [activeRun, setActiveRun] = useState<PersistedSimulationRun | null>(
    initialActiveRun !== undefined ? initialActiveRun : (initialRuns?.[0] ?? null),
  );
  const [loadState, setLoadState] = useState<'loading' | 'idle' | 'error'>(
    forcedState === 'loading'
      ? 'loading'
      : forcedState === 'error'
        ? 'error'
        : forcedState === 'empty' || initialRuns !== undefined || initialActiveRun !== undefined
          ? 'idle'
          : 'loading',
  );
  const [loadError, setLoadError] = useState<{
    readonly code: string;
    readonly message: string;
  } | null>(
    forcedState === 'error'
      ? {
          code: 'SIMULATION_LOAD_FAILED',
          message: 'Unable to load persisted Monte Carlo simulation runs from the server.',
        }
      : null,
  );

  const [composerOpen, setComposerOpen] = useState<boolean>(
    initialShowComposer || (initialRuns !== undefined && initialRuns.length > 0) || initialActiveRun !== undefined,
  );
  const [scenarioName, setScenarioName] = useState<string>(scenarios?.[0]?.name ?? 'FY26 Base');
  const [seedInput, setSeedInput] = useState<string>('42');
  const [iterationInput, setIterationInput] = useState<string>('100');
  const [targetAccountCode, setTargetAccountCode] = useState<string>('');
  const [rowsDraft, setRowsDraft] = useState<EditableAssumptionDriverRow[]>(() =>
    buildDefaultAssumptionRows(accounts),
  );

  const [keySeq, setKeySeq] = useState<number>(1);
  const [pendingIdempotencyKey, setPendingIdempotencyKey] = useState<string | null>(null);
  const [runBusy, setRunBusy] = useState<boolean>(false);
  const [selectBusy, setSelectBusy] = useState<boolean>(false);
  const [actionError, setActionError] = useState<{
    readonly code: string;
    readonly message: string;
  } | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const invalidatePendingKey = (): void => {
    setPendingIdempotencyKey(null);
  };

  const loadRuns = useCallback(async (): Promise<void> => {
    if (!companyId || !authToken) return;
    setLoadState('loading');
    setLoadError(null);
    try {
      const response = await createApiClient({ getToken: () => authToken }).listMonteCarloRuns(
        companyId,
        { limit: 25 },
      );
      setRuns(response.runs);
      setActiveRun((prev) => {
        if (prev !== null) {
          const refreshed = response.runs.find((r) => r.runId === prev.runId);
          if (refreshed !== undefined) return refreshed;
        }
        return response.runs[0] ?? null;
      });
      if (response.runs.length > 0) {
        setComposerOpen(true);
      }
      setLoadState('idle');
    } catch (error: unknown) {
      setLoadState('error');
      setLoadError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'INTERNAL_ERROR',
              message:
                error instanceof Error ? error.message : 'Unable to load Monte Carlo simulations.',
            },
      );
    }
  }, [companyId, authToken]);

  useEffect(() => {
    if (
      forcedState !== undefined ||
      initialRuns !== undefined ||
      initialActiveRun !== undefined
    ) {
      return;
    }
    if (!companyId || !authToken) return;
    void loadRuns();
  }, [forcedState, initialRuns, initialActiveRun, companyId, authToken, loadRuns]);

  const handleSelectRun = async (runId: string): Promise<void> => {
    if (!companyId || !authToken) return;
    setSelectBusy(true);
    setActionError(null);
    try {
      const fetched = await createApiClient({ getToken: () => authToken }).getMonteCarloRun(
        companyId,
        runId,
      );
      setActiveRun(fetched);
      setActionNotice(
        `Loaded persisted run ${fetched.runId.slice(0, 8)} (seed ${String(fetched.seed)}, ${String(fetched.iterationCount)} iterations).`,
      );
    } catch (error: unknown) {
      setActionError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'INTERNAL_ERROR',
              message:
                error instanceof Error ? error.message : 'Unable to load persisted simulation run.',
            },
      );
    } finally {
      setSelectBusy(false);
    }
  };

  const handleRunSimulation = async (reusePendingKey = false): Promise<void> => {
    if (!companyId || !authToken) return;
    const parsedSeed = Number.parseInt(seedInput.trim(), 10);
    const parsedIter = Number.parseInt(iterationInput.trim(), 10);
    if (!Number.isFinite(parsedSeed) || parsedSeed < 0 || parsedSeed > 4294967295) {
      setActionError({
        code: 'VALIDATION_FAILED',
        message: 'Seed must be an integer between 0 and 4294967295.',
      });
      return;
    }
    if (!Number.isFinite(parsedIter) || parsedIter < 1 || parsedIter > 10000) {
      setActionError({
        code: 'VALIDATION_FAILED',
        message: 'Iteration count must be an integer between 1 and 10000.',
      });
      return;
    }
    if (rowsDraft.length === 0) {
      setActionError({
        code: 'VALIDATION_FAILED',
        message: 'Add at least one assumption driver before running Monte Carlo.',
      });
      return;
    }

    const activePeriods = periods.length > 0 ? [...periods] : ['2026-01', '2026-02'];
    const idempotencyKey =
      reusePendingKey && pendingIdempotencyKey !== null
        ? pendingIdempotencyKey
        : pendingIdempotencyKey ?? createSimulationIdempotencyKey(seedInput, iterationInput, keySeq);

    if (pendingIdempotencyKey === null) {
      setPendingIdempotencyKey(idempotencyKey);
      setKeySeq((n) => n + 1);
    }

    const requestBody: MonteCarloRunRequest = {
      fiscalYear,
      ...(scenarioName.trim().length > 0 ? { scenarioName: scenarioName.trim() } : {}),
      periods: activePeriods,
      drivers: rowsDraft.map((row) => ({
        kind: 'fixed',
        driverKey: row.driverKey.trim(),
        accountCode: row.accountCode.trim(),
        assumptionLabel: row.assumptionLabel.trim(),
        amount: row.amount.trim(),
      })),
      assumptions: rowsDraft.map(
        (row): AssumptionRangeInput => ({
          driverKey: row.driverKey.trim(),
          parameter: 'amount',
          distribution: row.distribution,
          minFactor: row.minFactor.trim(),
          modeFactor: row.modeFactor.trim(),
          maxFactor: row.maxFactor.trim(),
          stdDevFactor: row.stdDevFactor.trim(),
        }),
      ),
      seed: parsedSeed,
      iterationCount: parsedIter,
      targetAccountCode: targetAccountCode.trim().length > 0 ? targetAccountCode.trim() : null,
    };

    setRunBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const created = await createApiClient({ getToken: () => authToken }).runMonteCarloSimulation(
        companyId,
        idempotencyKey,
        requestBody,
      );
      setActiveRun(created);
      setRuns((prev) => {
        const filtered = prev.filter((item) => item.runId !== created.runId);
        return [created, ...filtered];
      });
      setPendingIdempotencyKey(null);
      setActionNotice(
        created.replayed
          ? `Idempotent replay returned stored checksum ${created.resultChecksum.slice(0, 12)}… without duplicate persistence.`
          : `Completed seeded Monte Carlo run (seed ${String(created.seed)}, ${String(created.iterationCount)} iterations, checksum ${created.resultChecksum.slice(0, 12)}…).`,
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
                  : 'Monte Carlo simulation failed on server.',
            },
      );
    } finally {
      setRunBusy(false);
    }
  };

  if (forcedState === 'loading' || loadState === 'loading') {
    return (
      <section
        className="rounded-lg border border-slate-200 bg-white p-6"
        data-testid="monte-carlo-panel"
      >
        <LoadingState label="Loading persisted Monte Carlo simulation runs and driver ranges..." />
      </section>
    );
  }

  if (forcedState === 'error' || loadState === 'error') {
    return (
      <section
        className="rounded-lg border border-slate-200 bg-white p-6"
        data-testid="monte-carlo-panel"
      >
        <InlineErrorState
          code={loadError?.code ?? 'SIMULATION_LOAD_FAILED'}
          message={
            loadError?.message ??
            'Unable to load persisted Monte Carlo simulation runs from the server.'
          }
          onRetry={() => void loadRuns()}
        />
      </section>
    );
  }

  const showEmptyOverlay =
    forcedState === 'empty' || (runs.length === 0 && activeRun === null && !composerOpen);

  if (showEmptyOverlay) {
    return (
      <section
        className="space-y-4 rounded-lg border border-slate-200 bg-white p-6"
        data-testid="monte-carlo-panel"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Monte Carlo &amp; Tornado Driver Sensitivity
            </h2>
            <p className="text-xs text-slate-600">
              Deterministic seeded distribution over planning assumption bounds computed strictly on
              the server kernel.
            </p>
          </div>
          <span className="border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900">
            Simulated Assumption Distribution
          </span>
        </div>

        <InlineEmptyState
          disclosure="No persisted Monte Carlo assumption simulations exist for this company yet. Configure driver bounds, seed, and iteration count below or import a budget scenario first."
          ctaLabel={companyId && authToken ? 'Configure Seeded Simulation' : 'Open Import Wizard'}
          onAction={() => {
            if (companyId && authToken) {
              setComposerOpen(true);
            } else {
              onOpenImport?.();
            }
          }}
        />
      </section>
    );
  }

  const maxBucketCount =
    activeRun !== null
      ? activeRun.histogramBuckets.reduce((best, b) => (b.count > best ? b.count : best), 0)
      : 0;
  const totalTornadoRows = activeRun?.tornadoRows.length ?? 0;

  return (
    <section
      aria-labelledby="monte-carlo-heading"
      data-testid="monte-carlo-panel"
      className="space-y-5 rounded-lg border border-slate-200 bg-white p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <h2 id="monte-carlo-heading" className="text-lg font-semibold text-slate-900">
            Monte Carlo &amp; Tornado Driver Sensitivity
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            Seeded Mulberry32 perturbation evaluated deterministically through /core/planning across{' '}
            <span className="font-mono">{String(periods.length || 2)}</span> period(s) in FY
            {String(fiscalYear)}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900">
            Simulated Assumption Distribution
          </span>
          {activeRun !== null && (
            <span className="border border-slate-300 bg-slate-50 px-2.5 py-1 font-mono text-xs tabular-nums text-slate-700">
              Seed {String(activeRun.seed)} · {String(activeRun.iterationCount)} runs
            </span>
          )}
        </div>
      </div>

      {activeRun !== null && (
        <div
          role="note"
          data-testid="mc-disclosure-banner"
          className="border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold">
              Simulated Assumption Distribution — Outputs reflect modeled assumption ranges, never
              historical GL actuals.
            </p>
            <span className="border border-amber-400 bg-white px-2 py-0.5 font-mono text-[11px] tabular-nums text-amber-950">
              Checksum {activeRun.resultChecksum.slice(0, 12)}…
            </span>
          </div>
          <p className="mt-1 font-mono tabular-nums text-[11px] text-amber-900">
            Committed Seed: {String(activeRun.seed)} · Iterations: {String(activeRun.iterationCount)}{' '}
            · Scenario: {activeRun.scenarioName ?? 'Ad-hoc drivers'} · FY
            {String(activeRun.fiscalYear)} · Job {activeRun.status} ({String(activeRun.progressPct)}
            %)
          </p>
        </div>
      )}

      {activeRun !== null && isZeroSpread(activeRun.percentiles.spreadP90P10) && (
        <PartialBanner detail="Zero volatility in current assumption bounds (P90 − P10 spread = 0); all simulated percentiles collapsed to the deterministic base outcome." />
      )}

      {actionError !== null && (
        <InlineErrorState
          code={actionError.code}
          message={actionError.message}
          onRetry={() => void handleRunSimulation(true)}
        />
      )}

      {actionNotice !== null && (
        <div
          role="status"
          className="border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-900"
        >
          {actionNotice}
        </div>
      )}

      {runs.length > 0 && (
        <div className="flex flex-wrap items-end justify-between gap-3 border border-slate-200 bg-slate-50 px-4 py-3">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label
                htmlFor="mc-history-select"
                className="block text-xs font-medium text-slate-700"
              >
                Persisted Simulation History ({String(runs.length)})
              </label>
              <select
                id="mc-history-select"
                disabled={selectBusy}
                value={activeRun?.runId ?? ''}
                onChange={(e) => void handleSelectRun(e.target.value)}
                className="mt-1 border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
              >
                {runs.map((run) => (
                  <option key={run.runId} value={run.runId}>
                    Seed {String(run.seed)} · {String(run.iterationCount)} iter · Base{' '}
                    {run.baseOutcome} · {run.resultChecksum.slice(0, 8)}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() => setComposerOpen((open) => !open)}
              className="border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              {composerOpen ? 'Hide Assumption Builder' : 'Edit Assumption Bounds'}
            </button>
          </div>
          {activeRun !== null && (
            <span className="font-mono text-[11px] tabular-nums text-slate-600">
              Job ID: {activeRun.jobId.slice(0, 12)}…
            </span>
          )}
        </div>
      )}

      {composerOpen && (
        <div className="space-y-4 border border-slate-200 bg-slate-50/70 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
              Seeded Assumption &amp; Driver Bounds
            </h3>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  invalidatePendingKey();
                  setRowsDraft((prev) => [
                    ...prev,
                    {
                      driverKey: `driver.${String(prev.length + 1)}`,
                      accountCode: 'pl.opex.sm',
                      assumptionLabel: `Assumption Driver ${String(prev.length + 1)}`,
                      amount: '150.00',
                      distribution: 'uniform',
                      minFactor: '0.900000',
                      modeFactor: '1.000000',
                      maxFactor: '1.100000',
                      stdDevFactor: '0.050000',
                    },
                  ]);
                }}
                className="border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                Add Assumption Driver
              </button>
              <button
                type="button"
                disabled={runBusy || !companyId || !authToken}
                onClick={() => void handleRunSimulation(false)}
                className="bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {runBusy ? 'Running Seeded Simulation...' : 'Run Monte Carlo Simulation'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <div>
              <label htmlFor="mc-scenario" className="block text-xs font-medium text-slate-600">
                Scenario Label
              </label>
              <input
                id="mc-scenario"
                type="text"
                value={scenarioName}
                onChange={(e) => {
                  invalidatePendingKey();
                  setScenarioName(e.target.value);
                }}
                className="mt-1 w-full border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              />
            </div>
            <div>
              <label htmlFor="mc-seed" className="block text-xs font-medium text-slate-600">
                Committed Seed (0..2^32-1)
              </label>
              <input
                id="mc-seed"
                type="text"
                inputMode="numeric"
                value={seedInput}
                onChange={(e) => {
                  invalidatePendingKey();
                  setSeedInput(e.target.value);
                }}
                className="mt-1 w-full border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums"
              />
            </div>
            <div>
              <label htmlFor="mc-iterations" className="block text-xs font-medium text-slate-600">
                Iteration Count (1..10000)
              </label>
              <input
                id="mc-iterations"
                type="text"
                inputMode="numeric"
                value={iterationInput}
                onChange={(e) => {
                  invalidatePendingKey();
                  setIterationInput(e.target.value);
                }}
                className="mt-1 w-full border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums"
              />
            </div>
            <div>
              <label
                htmlFor="mc-target-account"
                className="block text-xs font-medium text-slate-600"
              >
                Target Account (Optional)
              </label>
              <input
                id="mc-target-account"
                type="text"
                placeholder="All modeled accounts"
                value={targetAccountCode}
                onChange={(e) => {
                  invalidatePendingKey();
                  setTargetAccountCode(e.target.value);
                }}
                className="mt-1 w-full border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
              />
            </div>
          </div>

          <div className="overflow-x-auto border border-slate-200 bg-white">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <caption className="sr-only">
                Monte Carlo driver parameters and perturbation distribution bounds
              </caption>
              <thead className="bg-slate-50 text-left uppercase tracking-wide text-slate-600">
                <tr>
                  <th scope="col" className="px-2.5 py-2">Driver Key</th>
                  <th scope="col" className="px-2.5 py-2">Account</th>
                  <th scope="col" className="px-2.5 py-2 text-right">Base Amount</th>
                  <th scope="col" className="px-2.5 py-2">Distribution</th>
                  <th scope="col" className="px-2.5 py-2 text-right">Min Factor</th>
                  <th scope="col" className="px-2.5 py-2 text-right">Mode Factor</th>
                  <th scope="col" className="px-2.5 py-2 text-right">Max Factor</th>
                  <th scope="col" className="px-2.5 py-2 text-right">StdDev</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rowsDraft.map((row, idx) => (
                  <tr key={`${row.driverKey}-${String(idx)}`}>
                    <td className="px-2 py-1.5">
                      <input
                        type="text"
                        aria-label={`Assumption driver key ${String(idx + 1)}`}
                        value={row.driverKey}
                        onChange={(e) => {
                          invalidatePendingKey();
                          const val = e.target.value;
                          setRowsDraft((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, driverKey: val } : item)),
                          );
                        }}
                        className="w-28 border border-slate-300 px-1.5 py-1 font-mono text-xs"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        type="text"
                        aria-label={`Assumption account ${String(idx + 1)}`}
                        value={row.accountCode}
                        onChange={(e) => {
                          invalidatePendingKey();
                          const val = e.target.value;
                          setRowsDraft((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, accountCode: val } : item,
                            ),
                          );
                        }}
                        className="w-32 border border-slate-300 px-1.5 py-1 font-mono text-xs"
                      />
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      <input
                        type="text"
                        aria-label={`Assumption amount ${String(idx + 1)}`}
                        value={row.amount}
                        onChange={(e) => {
                          invalidatePendingKey();
                          const val = e.target.value;
                          setRowsDraft((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, amount: val } : item)),
                          );
                        }}
                        className="w-24 border border-slate-300 px-1.5 py-1 text-right font-mono tabular-nums text-xs"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <select
                        aria-label={`Assumption distribution ${String(idx + 1)}`}
                        value={row.distribution}
                        onChange={(e) => {
                          invalidatePendingKey();
                          const val = e.target.value as DistributionKind;
                          setRowsDraft((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, distribution: val } : item,
                            ),
                          );
                        }}
                        className="border border-slate-300 bg-white px-1.5 py-1 text-xs"
                      >
                        <option value="uniform">Uniform</option>
                        <option value="triangular">Triangular</option>
                        <option value="normal">Normal</option>
                      </select>
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      <input
                        type="text"
                        aria-label={`Min factor ${String(idx + 1)}`}
                        value={row.minFactor}
                        onChange={(e) => {
                          invalidatePendingKey();
                          const val = e.target.value;
                          setRowsDraft((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, minFactor: val } : item)),
                          );
                        }}
                        className="w-20 border border-slate-300 px-1.5 py-1 text-right font-mono tabular-nums text-xs"
                      />
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      <input
                        type="text"
                        aria-label={`Mode factor ${String(idx + 1)}`}
                        value={row.modeFactor}
                        onChange={(e) => {
                          invalidatePendingKey();
                          const val = e.target.value;
                          setRowsDraft((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, modeFactor: val } : item,
                            ),
                          );
                        }}
                        className="w-20 border border-slate-300 px-1.5 py-1 text-right font-mono tabular-nums text-xs"
                      />
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      <input
                        type="text"
                        aria-label={`Max factor ${String(idx + 1)}`}
                        value={row.maxFactor}
                        onChange={(e) => {
                          invalidatePendingKey();
                          const val = e.target.value;
                          setRowsDraft((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, maxFactor: val } : item)),
                          );
                        }}
                        className="w-20 border border-slate-300 px-1.5 py-1 text-right font-mono tabular-nums text-xs"
                      />
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      <input
                        type="text"
                        aria-label={`StdDev factor ${String(idx + 1)}`}
                        value={row.stdDevFactor}
                        onChange={(e) => {
                          invalidatePendingKey();
                          const val = e.target.value;
                          setRowsDraft((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, stdDevFactor: val } : item,
                            ),
                          );
                        }}
                        className="w-20 border border-slate-300 px-1.5 py-1 text-right font-mono tabular-nums text-xs"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeRun !== null && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
            {(
              [
                { label: 'Base Outcome', value: activeRun.baseOutcome },
                { label: 'P10 (Downside)', value: activeRun.percentiles.p10 },
                { label: 'P50 (Median)', value: activeRun.percentiles.p50 },
                { label: 'P90 (Upside)', value: activeRun.percentiles.p90 },
                { label: 'Mean Outcome', value: activeRun.percentiles.mean },
                { label: 'Min Observed', value: activeRun.percentiles.min },
                { label: 'P90–P10 Spread', value: activeRun.percentiles.spreadP90P10 },
              ] as const
            ).map((card) => (
              <div key={card.label} className="border border-slate-200 bg-slate-50 px-3 py-2.5">
                <p className="text-[11px] font-medium text-slate-600">{card.label}</p>
                <p className="mt-1 font-mono text-sm font-semibold tabular-nums text-slate-900">
                  {card.value}
                </p>
              </div>
            ))}
          </div>

          <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
              Tornado Driver Sensitivity Ranking ({String(activeRun.tornadoRows.length)})
            </h3>
            <div className="overflow-x-auto border border-slate-200">
              <table className="min-w-full divide-y divide-slate-200 text-xs">
                <caption className="sr-only">
                  Tornado sensitivity breakdown showing low, base, and high modeled outcomes per
                  assumption driver
                </caption>
                <thead className="bg-slate-50 text-left uppercase tracking-wide text-slate-600">
                  <tr>
                    <th scope="col" className="px-3 py-2">Rank</th>
                    <th scope="col" className="px-3 py-2">Driver / Account</th>
                    <th scope="col" className="px-3 py-2">Impact Meter</th>
                    <th scope="col" className="px-3 py-2 text-right">Bounds</th>
                    <th scope="col" className="px-3 py-2 text-right">Low Outcome</th>
                    <th scope="col" className="px-3 py-2 text-right">Base Outcome</th>
                    <th scope="col" className="px-3 py-2 text-right">High Outcome</th>
                    <th scope="col" className="px-3 py-2 text-right">Swing Range</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {activeRun.tornadoRows.map((row, idx) => {
                    const zeroSwing = isZeroSpread(row.swingRange);
                    const rankBarPct =
                      zeroSwing || totalTornadoRows === 0
                        ? 0
                        : Math.round(((totalTornadoRows - idx) / totalTornadoRows) * 100);
                    return (
                      <tr key={`${row.driverKey}-${row.parameter}`}>
                        <td className="px-3 py-2 font-mono tabular-nums text-slate-600">
                          #{String(idx + 1)}
                        </td>
                        <th scope="row" className="px-3 py-2 text-left font-medium text-slate-900">
                          <div className="font-mono text-xs">{row.driverKey}</div>
                          <div className="text-[11px] font-normal text-slate-500">
                            {row.assumptionLabel} ({row.accountCode})
                          </div>
                        </th>
                        <td className="px-3 py-2 align-middle">
                          <div className="h-2.5 w-28 border border-slate-200 bg-slate-100">
                            <div
                              className="h-full bg-slate-800"
                              style={{ width: `${String(rankBarPct)}%` }}
                              aria-label={`Tornado sensitivity rank ${String(idx + 1)} of ${String(totalTornadoRows)}`}
                            />
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600">
                          {row.lowFactor}–{row.highFactor}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                          {row.lowOutput}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">
                          {row.baseOutput}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                          {row.highOutput}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-slate-900">
                          {row.swingRange}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {activeRun.histogramBuckets.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                Simulated Outcome Distribution Histogram ({String(activeRun.histogramBuckets.length)}{' '}
                buckets)
              </h3>
              <div className="space-y-1.5 border border-slate-200 bg-slate-50/50 p-3">
                {activeRun.histogramBuckets.map((bucket) => {
                  const bucketPct =
                    maxBucketCount > 0 ? Math.round((bucket.count / maxBucketCount) * 100) : 0;
                  return (
                    <div
                      key={bucket.bucketIndex}
                      className="grid grid-cols-[12rem_1fr_3.5rem] items-center gap-3 text-xs"
                    >
                      <span className="truncate font-mono tabular-nums text-slate-700">
                        {bucket.fromInclusive} – {bucket.toInclusive}
                      </span>
                      <div className="h-3 border border-slate-200 bg-white">
                        <div
                          className="h-full bg-slate-800"
                          style={{ width: `${String(bucketPct)}%` }}
                        />
                      </div>
                      <span className="text-right font-mono tabular-nums text-slate-800">
                        {String(bucket.count)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
