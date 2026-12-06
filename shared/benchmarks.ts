import { z } from 'zod';

export const BenchmarkCohortRequestSchema = z.object({
  metricKey: z.string().min(1),
  vertical: z.string().min(1),
  /**
   * Canonical decimal strings only (`M5-A05`). Rejecting non-numeric samples at the contract
   * boundary turns a former raw-`Error` 500 into a typed `422 VALIDATION_FAILED`.
   */
  samples: z.array(z.string().regex(/^[+-]?\d+(?:\.\d+)?$/, 'samples must be canonical decimal strings')),
  minCohortSize: z.number().int().min(1).default(5),
});
export type BenchmarkCohortRequest = z.infer<typeof BenchmarkCohortRequestSchema>;

export const BenchmarkCohortResultSchema = z.object({
  metricKey: z.string(),
  vertical: z.string(),
  status: z.enum(['published', 'suppressed']),
  cohortSize: z.number().int(),
  errorCode: z.string().nullable(),
  p25: z.string().nullable(),
  p50: z.string().nullable(),
  p75: z.string().nullable(),
  mean: z.string().nullable(),
});
export type BenchmarkCohortResult = z.infer<typeof BenchmarkCohortResultSchema>;

export interface BenchmarkSeriesRecord {
  readonly id: string;
  readonly companyId: string;
  readonly vertical: string;
  readonly metricKey: string;
  readonly cohortSize: number;
  readonly p25: string | null;
  readonly p50: string | null;
  readonly p75: string | null;
  readonly meanValue: string | null;
  readonly status: 'published' | 'suppressed';
  readonly vintage: string;
  readonly createdAt: string;
}

/**
 * Licensed partner benchmark contracts (`WI-0093A`/`WI-0093B`, `VERT3`).
 *
 * Attribution (`partnerName`, `licenseId`, `vintage`) is mandatory on every feed and every point is
 * stored as a canonical decimal string, so a partner percentile is never re-derived in the browser.
 */
export const PartnerBenchmarkPointSchema = z.object({
  metricKey: z.string().min(1).max(64),
  p25: z.string().regex(/^[+-]?\d+(?:\.\d+)?$/, 'p25 must be a canonical decimal string'),
  p50: z.string().regex(/^[+-]?\d+(?:\.\d+)?$/, 'p50 must be a canonical decimal string'),
  p75: z.string().regex(/^[+-]?\d+(?:\.\d+)?$/, 'p75 must be a canonical decimal string'),
  cohortSize: z.number().int().min(5),
});
export type PartnerBenchmarkPointDto = z.infer<typeof PartnerBenchmarkPointSchema>;

export const IngestPartnerBenchmarkFeedRequestSchema = z.object({
  partnerName: z.string().min(1).max(160),
  licenseId: z.string().min(1).max(64),
  vintage: z.string().min(1).max(32),
  vertical: z.string().min(1).max(64),
  payloadSha256: z.string().regex(/^[0-9a-f]{64}$/, 'payloadSha256 must be a lowercase SHA-256 hex digest'),
  points: z.array(PartnerBenchmarkPointSchema).min(1),
});
export type IngestPartnerBenchmarkFeedRequest = z.infer<typeof IngestPartnerBenchmarkFeedRequestSchema>;

export const PartnerBenchmarkFeedRecordSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  partnerName: z.string(),
  licenseId: z.string(),
  vintage: z.string(),
  vertical: z.string(),
  payloadSha256: z.string(),
  status: z.enum(['active', 'quarantined']),
  points: z.array(PartnerBenchmarkPointSchema),
  createdAt: z.string(),
});
export type PartnerBenchmarkFeedRecord = z.infer<typeof PartnerBenchmarkFeedRecordSchema>;
