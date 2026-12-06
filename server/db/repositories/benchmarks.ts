import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from '../migrate.js';
import { appendAuditLog } from '../../audit/index.js';
import type { BenchmarkCohortResult, BenchmarkSeriesRecord } from '../../../shared/benchmarks.js';

export async function listBenchmarkSeries(db: SqlExecutor, companyId: string): Promise<readonly BenchmarkSeriesRecord[]> {
  const res = await db.query<{
    id: string;
    company_id: string;
    vertical: string;
    metric_key: string;
    cohort_size: number;
    p25: string | null;
    p50: string | null;
    p75: string | null;
    mean_value: string | null;
    status: string;
    vintage: string;
    created_at: string | Date;
  }>(
    `SELECT id, company_id, vertical, metric_key, cohort_size, p25, p50, p75, mean_value, status, vintage, created_at
     FROM public_benchmark_series WHERE company_id = $1 ORDER BY created_at DESC`,
    [companyId],
  );

  return res.rows.map((r) => ({
    id: r.id,
    companyId: r.company_id,
    vertical: r.vertical,
    metricKey: r.metric_key,
    cohortSize: Number(r.cohort_size),
    p25: r.p25 !== null ? String(r.p25) : null,
    p50: r.p50 !== null ? String(r.p50) : null,
    p75: r.p75 !== null ? String(r.p75) : null,
    meanValue: r.mean_value !== null ? String(r.mean_value) : null,
    status: r.status as 'published' | 'suppressed',
    vintage: r.vintage,
    createdAt: typeof r.created_at === 'string' ? r.created_at : new Date(r.created_at).toISOString(),
  }));
}

export async function publishBenchmarkCohort(
  db: SqlExecutor,
  companyId: string,
  actorId: string,
  vertical: string,
  metricKey: string,
  result: BenchmarkCohortResult,
  vintage: string,
  occurredAt: string,
): Promise<BenchmarkSeriesRecord> {
  const id = randomUUID();
  const res = await db.query<{
    id: string;
    company_id: string;
    vertical: string;
    metric_key: string;
    cohort_size: number;
    p25: string | null;
    p50: string | null;
    p75: string | null;
    mean_value: string | null;
    status: string;
    vintage: string;
    created_at: string | Date;
  }>(
    `INSERT INTO public_benchmark_series (id, company_id, vertical, metric_key, cohort_size, p25, p50, p75, mean_value, status, vintage, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING id, company_id, vertical, metric_key, cohort_size, p25, p50, p75, mean_value, status, vintage, created_at`,
    [
      id,
      companyId,
      vertical,
      metricKey,
      result.cohortSize,
      result.p25,
      result.p50,
      result.p75,
      result.mean,
      result.status,
      vintage,
      occurredAt,
    ],
  );

  const r = res.rows[0]!;
  const record: BenchmarkSeriesRecord = {
    id: r.id,
    companyId: r.company_id,
    vertical: r.vertical,
    metricKey: r.metric_key,
    cohortSize: Number(r.cohort_size),
    p25: r.p25 !== null ? String(r.p25) : null,
    p50: r.p50 !== null ? String(r.p50) : null,
    p75: r.p75 !== null ? String(r.p75) : null,
    meanValue: r.mean_value !== null ? String(r.mean_value) : null,
    status: r.status as 'published' | 'suppressed',
    vintage: r.vintage,
    createdAt: typeof r.created_at === 'string' ? r.created_at : new Date(r.created_at).toISOString(),
  };

  await appendAuditLog(db, {
    companyId,
    actorId,
    action: 'benchmarks.cohort_published',
    targetTable: 'public_benchmark_series',
    targetId: record.id,
    oldPayload: null,
    newPayload: record,
    occurredAt,
  });

  return record;
}
