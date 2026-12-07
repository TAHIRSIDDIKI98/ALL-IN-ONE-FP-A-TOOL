import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from '../migrate.js';
import { appendAuditLog } from '../../audit/index.js';
import type {
  BenchmarkCohortResult,
  BenchmarkSeriesRecord,
  IngestPartnerBenchmarkFeedRequest,
  PartnerBenchmarkFeedRecord,
} from '../../../shared/benchmarks.js';
import { validatePartnerBenchmarkFeed } from '../../../core/benchmarks/index.js';
import { AppError } from '../../../shared/errors.js';
import { money, serialize } from '../../../core/money/index.js';

export async function listBenchmarkSeries(
  db: SqlExecutor,
  companyId: string,
  options?: { readonly limit?: number; readonly offset?: number },
): Promise<readonly BenchmarkSeriesRecord[]> {
  const limit = Math.min(500, Math.max(1, Math.trunc(options?.limit ?? 200)));
  const offset = Math.max(0, Math.trunc(options?.offset ?? 0));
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
     FROM public_benchmark_series WHERE company_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
    [companyId, limit, offset],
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

/**
 * Licensed partner benchmark feed ingestion (`WI-0093A`, `0037`, `VERT3`).
 *
 * - Attribution and checksum are validated by the pure `core/benchmarks` engine before any insert, so
 *   a tampered percentile is a typed `422` and never a stored row.
 * - Partner feeds live beside (never inside) the k-anonymous v1 `public_benchmark_series`, so a
 *   licensed feed can never leak into the public cohort surface.
 */

interface PartnerFeedRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  partner_name: string;
  license_id: string;
  vintage: string;
  vertical: string;
  payload_sha256: string;
  status: 'active' | 'quarantined';
  created_at: Date | string;
}

interface PartnerPointRow extends Record<string, unknown> {
  feed_id: string;
  metric_key: string;
  p25: string;
  p50: string;
  p75: string;
  cohort_size: number;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export async function listPartnerBenchmarkFeeds(
  db: SqlExecutor,
  companyId: string,
  options?: { readonly limit?: number; readonly offset?: number },
): Promise<readonly PartnerBenchmarkFeedRecord[]> {
  const limit = Math.min(500, Math.max(1, Math.trunc(options?.limit ?? 200)));
  const offset = Math.max(0, Math.trunc(options?.offset ?? 0));
  const feeds = await db.query<PartnerFeedRow>(
    `SELECT id, company_id, partner_name, license_id, vintage, vertical, payload_sha256, status, created_at
       FROM licensed_benchmark_feed
      WHERE company_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT $2 OFFSET $3`,
    [companyId, limit, offset],
  );
  if (feeds.rows.length === 0) return [];

  const feedIds = feeds.rows.map((f) => f.id);
  const points = await db.query<PartnerPointRow>(
    `SELECT feed_id, metric_key, p25::text AS p25, p50::text AS p50, p75::text AS p75, cohort_size
       FROM licensed_benchmark_point
      WHERE company_id = $1 AND feed_id = ANY($2::uuid[])
      ORDER BY metric_key ASC
      LIMIT 1000`,
    [companyId, feedIds],
  );

  return feeds.rows.map((feed) => ({
    id: feed.id,
    companyId: feed.company_id,
    partnerName: feed.partner_name,
    licenseId: feed.license_id,
    vintage: feed.vintage,
    vertical: feed.vertical,
    payloadSha256: feed.payload_sha256,
    status: feed.status,
    points: points.rows
      .filter((point) => point.feed_id === feed.id)
      .map((point) => ({
        metricKey: point.metric_key,
        p25: serialize(money(point.p25), 2),
        p50: serialize(money(point.p50), 2),
        p75: serialize(money(point.p75), 2),
        cohortSize: Number(point.cohort_size),
      })),
    createdAt: toIso(feed.created_at),
  }));
}

export async function ingestPartnerBenchmarkFeed(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly request: IngestPartnerBenchmarkFeedRequest;
    readonly occurredAt: string;
  },
): Promise<PartnerBenchmarkFeedRecord> {
  const roleRes = await tx.query<{ role: string }>(
    `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
    [params.companyId, params.actorId],
  );
  if (roleRes.rows[0]?.role !== 'owner') {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: 'Only company owners may ingest a licensed partner benchmark feed.',
    });
  }

  const validation = validatePartnerBenchmarkFeed({
    partnerName: params.request.partnerName,
    licenseId: params.request.licenseId,
    vintage: params.request.vintage,
    points: params.request.points,
    expectedSha256: params.request.payloadSha256,
  });
  if (!validation.ok) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage:
        validation.errorCode === 'BENCHMARK_ATTRIBUTION_REQUIRED'
          ? 'A licensed feed must name its partner, license and vintage.'
          : 'The licensed feed digest does not match its payload.',
      details: { code: validation.errorCode },
    });
  }

  const feedRes = await tx.query<PartnerFeedRow>(
    `INSERT INTO licensed_benchmark_feed (
       company_id, partner_name, license_id, vintage, vertical, payload_sha256, status, created_by, created_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $8::timestamptz)
     RETURNING id, company_id, partner_name, license_id, vintage, vertical, payload_sha256, status, created_at`,
    [
      params.companyId,
      params.request.partnerName,
      params.request.licenseId,
      params.request.vintage,
      params.request.vertical,
      validation.computedSha256,
      params.actorId,
      params.occurredAt,
    ],
  );
  const feed = feedRes.rows[0];
  if (feed === undefined) {
    throw new AppError('INTERNAL_ERROR', { userMessage: 'The licensed benchmark feed could not be stored.' });
  }

  for (const point of params.request.points) {
    await tx.query(
      `INSERT INTO licensed_benchmark_point (
         company_id, feed_id, metric_key, p25, p50, p75, cohort_size, created_at
       )
       VALUES ($1, $2, $3, $4::numeric, $5::numeric, $6::numeric, $7, $8::timestamptz)`,
      [
        params.companyId,
        feed.id,
        point.metricKey,
        point.p25,
        point.p50,
        point.p75,
        point.cohortSize,
        params.occurredAt,
      ],
    );
  }

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'benchmarks.partner_feed_ingested',
    targetTable: 'licensed_benchmark_feed',
    targetId: feed.id,
    oldPayload: null,
    newPayload: {
      partnerName: feed.partner_name,
      licenseId: feed.license_id,
      vintage: feed.vintage,
      payloadSha256: validation.computedSha256,
      pointCount: params.request.points.length,
    },
    occurredAt: params.occurredAt,
  });

  const stored = await listPartnerBenchmarkFeeds(tx, params.companyId);
  const record = stored.find((row) => row.id === feed.id);
  if (record === undefined) {
    throw new AppError('INTERNAL_ERROR', { userMessage: 'The licensed benchmark feed could not be read back.' });
  }
  return record;
}
