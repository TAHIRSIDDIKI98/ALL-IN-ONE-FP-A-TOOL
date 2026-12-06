import { z } from 'zod';

export const BenchmarkCohortRequestSchema = z.object({
  metricKey: z.string().min(1),
  vertical: z.string().min(1),
  samples: z.array(z.string()),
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
