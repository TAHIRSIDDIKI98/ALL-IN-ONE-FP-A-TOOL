import { canonicalJson, sha256Hex } from '../../../core/audit/index.js';
import { money, round, scaleForCurrency, serialize, STORAGE_SCALE } from '../../../core/money/index.js';
import { MonteCarloCoreError, runMonteCarloSimulation } from '../../../core/montecarlo/index.js';
import type { DriverDefinition } from '../../../core/planning/index.js';
import { canActorCreateTask } from '../../../core/workflow/index.js';
import { AppError } from '../../../shared/errors.js';
import {
  HistogramBucketSchema,
  TornadoSensitivityRowSchema,
  type HistogramBucket,
  type MonteCarloRunRequest,
  type PersistedSimulationRun,
  type SimulationListResponse,
  type TornadoSensitivityRow,
} from '../../../shared/montecarlo.js';
import type { MembershipRole } from '../../../shared/workflow.js';
import { appendAuditLog } from '../../audit/index.js';
import type { SqlExecutor } from '../migrate.js';

interface CompanyRow extends Record<string, unknown> {
  base_currency: string;
}

interface RoleRow extends Record<string, unknown> {
  role: MembershipRole;
}

interface ExistingJobRow extends Record<string, unknown> {
  id: string;
  payload: unknown;
}

interface SimulationDbRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  job_id: string;
  created_by: string;
  idempotency_key: string;
  fiscal_year: number;
  scenario_name: string | null;
  target_account_code: string | null;
  seed: string | number;
  iteration_count: number;
  currency_scale: number;
  status: 'queued' | 'running' | 'completed' | 'failed';
  progress_pct: number;
  disclosure: 'Simulated Assumption Distribution';
  base_outcome: string | number;
  min_outcome: string | number;
  p10: string | number;
  p50: string | number;
  p90: string | number;
  max_outcome: string | number;
  mean_outcome: string | number;
  spread_p90_p10: string | number;
  result_checksum: string;
  tornado_rows: unknown;
  histogram_buckets: unknown;
  created_at: Date | string;
  completed_at: Date | string | null;
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toIsoNullable(value: Date | string | null): string | null {
  if (value === null) return null;
  return toIsoString(value);
}

function readScale(raw: number): 0 | 2 | 3 {
  if (raw === 0 || raw === 2 || raw === 3) {
    return raw;
  }
  throw new AppError('INTERNAL_ERROR', {
    userMessage: 'Stored simulation currency scale is invalid.',
  });
}

function formatStoredOutcome(raw: string | number, scale: 0 | 2 | 3): string {
  return serialize(round(money(String(raw)), scale, 'HALF_UP'), scale);
}

function parseTornadoRows(raw: unknown): TornadoSensitivityRow[] {
  const arr = Array.isArray(raw) ? raw : [];
  return arr.map((item) => TornadoSensitivityRowSchema.parse(item));
}

function parseHistogramBuckets(raw: unknown): HistogramBucket[] {
  const arr = Array.isArray(raw) ? raw : [];
  return arr.map((item) => HistogramBucketSchema.parse(item));
}

function mapSimulationRow(row: SimulationDbRow, replayed: boolean): PersistedSimulationRun {
  const currencyScale = readScale(Number(row.currency_scale));
  return {
    runId: row.id,
    companyId: row.company_id,
    jobId: row.job_id,
    fiscalYear: Number(row.fiscal_year),
    scenarioName: row.scenario_name,
    idempotencyKey: row.idempotency_key,
    status: row.status,
    progressPct: Number(row.progress_pct),
    replayed,
    createdBy: row.created_by,
    createdAt: toIsoString(row.created_at),
    completedAt: toIsoNullable(row.completed_at),
    disclosure: row.disclosure,
    seed: Number(row.seed),
    iterationCount: Number(row.iteration_count),
    currencyScale,
    targetAccountCode: row.target_account_code,
    baseOutcome: formatStoredOutcome(row.base_outcome, currencyScale),
    percentiles: {
      min: formatStoredOutcome(row.min_outcome, currencyScale),
      p10: formatStoredOutcome(row.p10, currencyScale),
      p50: formatStoredOutcome(row.p50, currencyScale),
      p90: formatStoredOutcome(row.p90, currencyScale),
      max: formatStoredOutcome(row.max_outcome, currencyScale),
      mean: formatStoredOutcome(row.mean_outcome, currencyScale),
      spreadP90P10: formatStoredOutcome(row.spread_p90_p10, currencyScale),
    },
    tornadoRows: parseTornadoRows(row.tornado_rows),
    histogramBuckets: parseHistogramBuckets(row.histogram_buckets),
    resultChecksum: row.result_checksum,
  };
}

const SIMULATION_SELECT_COLUMNS = `
  id, company_id, job_id, created_by, idempotency_key,
  fiscal_year, scenario_name, target_account_code,
  seed, iteration_count, currency_scale, status, progress_pct, disclosure,
  base_outcome, min_outcome, p10, p50, p90, max_outcome, mean_outcome, spread_p90_p10,
  result_checksum, tornado_rows, histogram_buckets, created_at, completed_at
`;

export async function runAndPersistSimulation(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly idempotencyKey: string;
    readonly request: MonteCarloRunRequest;
    readonly occurredAt: string;
  },
): Promise<PersistedSimulationRun> {
  const companyRes = await tx.query<CompanyRow>(
    `SELECT base_currency FROM company WHERE id = $1 LIMIT 1`,
    [params.companyId],
  );
  const currency = companyRes.rows[0]?.base_currency;
  if (currency === undefined) {
    throw new AppError('NOT_FOUND', { userMessage: 'The company workspace no longer exists.' });
  }
  const currencyScale = scaleForCurrency(currency);

  const roleRes = await tx.query<RoleRow>(
    `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2 LIMIT 1`,
    [params.companyId, params.actorId],
  );
  const role = roleRes.rows[0]?.role;
  if (role === undefined || !canActorCreateTask(role)) {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: 'Only workspace owners or editors can execute Monte Carlo simulations.',
    });
  }

  const trimmedKey = params.idempotencyKey.trim();
  if (trimmedKey.length === 0) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'An Idempotency-Key header is required to run a simulation.',
      details: { issues: ['Idempotency-Key: required'] },
    });
  }

  const requestHash = sha256Hex(canonicalJson(params.request));
  const namespacedJobKey = `simulation:${trimmedKey}`;

  // JOB1 / FC4: Replay protection backed by durable `job` unique key `(company_id, kind, idempotency_key)`
  const existingJobRes = await tx.query<ExistingJobRow>(
    `SELECT id, payload
       FROM job
      WHERE company_id = $1
        AND kind = 'simulation.run'
        AND idempotency_key = $2
      LIMIT 1`,
    [params.companyId, namespacedJobKey],
  );
  const existingJob = existingJobRes.rows[0];
  if (existingJob !== undefined) {
    const existingHash =
      typeof existingJob.payload === 'object' &&
      existingJob.payload !== null &&
      'requestHash' in existingJob.payload
        ? String((existingJob.payload as { requestHash?: unknown }).requestHash ?? '')
        : '';
    if (existingHash !== requestHash) {
      throw new AppError('VALIDATION_FAILED', {
        userMessage: 'Idempotency-Key was already used with a different simulation configuration.',
        details: { issues: [`IDEMPOTENCY_KEY_CONFLICT:${trimmedKey}`] },
      });
    }

    const existingRunRes = await tx.query<SimulationDbRow>(
      `SELECT ${SIMULATION_SELECT_COLUMNS}
         FROM simulation_run
        WHERE company_id = $1 AND idempotency_key = $2
        LIMIT 1`,
      [params.companyId, trimmedKey],
    );
    const existingRun = existingRunRes.rows[0];
    if (existingRun !== undefined) {
      return mapSimulationRow(existingRun, true);
    }
  }

  const targetAccountCode = params.request.targetAccountCode ?? null;
  const scenarioName = params.request.scenarioName ?? null;

  // JOB4 Step 1 -> 2 (0 -> 50%): Insert durable job row in running state
  const jobInsertRes = await tx.query<{ id: string }>(
    `INSERT INTO job (
       company_id, kind, idempotency_key, status, attempts, payload, created_by, created_at
     )
     VALUES ($1, 'simulation.run', $2, 'running', 1, $3::jsonb, $4, $5::timestamptz)
     RETURNING id`,
    [
      params.companyId,
      namespacedJobKey,
      JSON.stringify({
        requestHash,
        progressPct: 50,
        progressSteps: [0, 50],
        fiscalYear: params.request.fiscalYear,
        seed: params.request.seed,
        iterationCount: params.request.iterationCount,
      }),
      params.actorId,
      params.occurredAt,
    ],
  );
  const jobId = jobInsertRes.rows[0]!.id;

  const normalizedDrivers: DriverDefinition[] = params.request.drivers.map((d) => {
    const overrides = d.periodOverrides !== undefined ? { periodOverrides: d.periodOverrides } : {};
    if (d.kind === 'fixed') {
      return {
        kind: 'fixed',
        driverKey: d.driverKey,
        accountCode: d.accountCode,
        assumptionLabel: d.assumptionLabel,
        amount: d.amount,
        ...overrides,
      };
    }
    if (d.kind === 'growth_rate') {
      return {
        kind: 'growth_rate',
        driverKey: d.driverKey,
        accountCode: d.accountCode,
        assumptionLabel: d.assumptionLabel,
        baseAmount: d.baseAmount,
        ratePerPeriod: d.ratePerPeriod,
        ...overrides,
      };
    }
    if (d.kind === 'percent_of_account') {
      return {
        kind: 'percent_of_account',
        driverKey: d.driverKey,
        accountCode: d.accountCode,
        assumptionLabel: d.assumptionLabel,
        sourceAccountCode: d.sourceAccountCode,
        ratio: d.ratio,
        ...overrides,
      };
    }
    return {
      kind: 'price_times_volume',
      driverKey: d.driverKey,
      accountCode: d.accountCode,
      assumptionLabel: d.assumptionLabel,
      unitPriceByPeriod: d.unitPriceByPeriod,
      volumeByPeriod: d.volumeByPeriod,
      ...overrides,
    };
  });

  let mcResult: ReturnType<typeof runMonteCarloSimulation>;
  try {
    mcResult = runMonteCarloSimulation({
      periods: params.request.periods,
      drivers: normalizedDrivers,
      assumptions: params.request.assumptions,
      seed: params.request.seed,
      iterationCount: params.request.iterationCount,
      currencyScale,
      targetAccountCode,
    });
  } catch (err) {
    if (err instanceof MonteCarloCoreError) {
      throw new AppError('VALIDATION_FAILED', {
        userMessage: `Invalid simulation parameters: ${err.message}`,
        details: { issues: [err.message] },
      });
    }
    throw err;
  }

  const runInsertRes = await tx.query<SimulationDbRow>(
    `INSERT INTO simulation_run (
       company_id, job_id, created_by, idempotency_key,
       fiscal_year, scenario_name, target_account_code,
       seed, iteration_count, currency_scale, status, progress_pct, disclosure,
       base_outcome, min_outcome, p10, p50, p90, max_outcome, mean_outcome, spread_p90_p10,
       result_checksum, request_payload, tornado_rows, histogram_buckets, created_at, completed_at
     )
     VALUES (
       $1, $2, $3, $4,
       $5, $6, $7,
       $8, $9, $10, 'completed', 100, $11,
       $12, $13, $14, $15, $16, $17, $18, $19,
       $20, $21::jsonb, $22::jsonb, $23::jsonb, $24::timestamptz, $24::timestamptz
     )
     RETURNING ${SIMULATION_SELECT_COLUMNS}`,
    [
      params.companyId,
      jobId,
      params.actorId,
      trimmedKey,
      params.request.fiscalYear,
      scenarioName,
      mcResult.targetAccountCode,
      mcResult.seed,
      mcResult.iterationCount,
      mcResult.currencyScale,
      mcResult.disclosure,
      serialize(money(mcResult.baseOutcome), STORAGE_SCALE),
      serialize(money(mcResult.percentiles.min), STORAGE_SCALE),
      serialize(money(mcResult.percentiles.p10), STORAGE_SCALE),
      serialize(money(mcResult.percentiles.p50), STORAGE_SCALE),
      serialize(money(mcResult.percentiles.p90), STORAGE_SCALE),
      serialize(money(mcResult.percentiles.max), STORAGE_SCALE),
      serialize(money(mcResult.percentiles.mean), STORAGE_SCALE),
      serialize(money(mcResult.percentiles.spreadP90P10), STORAGE_SCALE),
      mcResult.resultChecksum,
      JSON.stringify(params.request),
      JSON.stringify(mcResult.tornadoRows),
      JSON.stringify(mcResult.histogramBuckets),
      params.occurredAt,
    ],
  );
  const insertedRow = runInsertRes.rows[0]!;

  // JOB4 Step 3 (50 -> 100%): Finalize durable job ledger with deterministic progress steps
  await tx.query(
    `UPDATE job
        SET status = 'completed',
            payload = $3::jsonb,
            result_ref = $4::jsonb,
            completed_at = $5::timestamptz
      WHERE company_id = $1 AND id = $2`,
    [
      params.companyId,
      jobId,
      JSON.stringify({
        requestHash,
        progressPct: 100,
        progressSteps: [0, 50, 100],
        fiscalYear: params.request.fiscalYear,
        seed: mcResult.seed,
        iterationCount: mcResult.iterationCount,
      }),
      JSON.stringify({
        runId: insertedRow.id,
        resultChecksum: mcResult.resultChecksum,
      }),
      params.occurredAt,
    ],
  );

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'simulations.run',
    targetTable: 'simulation_run',
    targetId: insertedRow.id,
    oldPayload: null,
    newPayload: {
      runId: insertedRow.id,
      jobId,
      fiscalYear: params.request.fiscalYear,
      scenarioName,
      targetAccountCode: mcResult.targetAccountCode,
      seed: mcResult.seed,
      iterationCount: mcResult.iterationCount,
      currencyScale: mcResult.currencyScale,
      baseOutcome: mcResult.baseOutcome,
      p10: mcResult.percentiles.p10,
      p50: mcResult.percentiles.p50,
      p90: mcResult.percentiles.p90,
      resultChecksum: mcResult.resultChecksum,
      idempotencyKey: trimmedKey,
    },
    occurredAt: params.occurredAt,
  });

  return mapSimulationRow(insertedRow, false);
}

export async function listCompanySimulations(
  db: SqlExecutor,
  companyId: string,
  options: { readonly limit?: number } = {},
): Promise<SimulationListResponse> {
  const limit = Math.max(1, Math.min(100, options.limit ?? 25));
  const res = await db.query<SimulationDbRow>(
    `SELECT ${SIMULATION_SELECT_COLUMNS}
       FROM simulation_run
      WHERE company_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT $2`,
    [companyId, limit],
  );

  return {
    companyId,
    runs: res.rows.map((row) => mapSimulationRow(row, false)),
  };
}

export async function getCompanySimulation(
  db: SqlExecutor,
  companyId: string,
  runId: string,
): Promise<PersistedSimulationRun> {
  const res = await db.query<SimulationDbRow>(
    `SELECT ${SIMULATION_SELECT_COLUMNS}
       FROM simulation_run
      WHERE company_id = $1 AND id = $2
      LIMIT 1`,
    [companyId, runId],
  );
  const row = res.rows[0];
  if (row === undefined) {
    throw new AppError('NOT_FOUND', {
      userMessage: 'The requested simulation run was not found.',
    });
  }
  return mapSimulationRow(row, false);
}
