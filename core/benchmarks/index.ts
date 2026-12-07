import Decimal from 'decimal.js';
import { sha256Hex } from '../audit/sha256.js';
import { money, sum, div } from '../money/index.js';

export interface ComputeCohortParams {
  readonly metricKey: string;
  readonly vertical: string;
  readonly samples: readonly (string | Decimal)[];
  readonly minCohortSize?: number;
}

export interface BenchmarkCohortOutput {
  readonly metricKey: string;
  readonly vertical: string;
  readonly status: 'published' | 'suppressed';
  readonly cohortSize: number;
  readonly errorCode: string | null;
  readonly p25: string | null;
  readonly p50: string | null;
  readonly p75: string | null;
  readonly mean: string | null;
}

export function computeBenchmarkCohort(params: ComputeCohortParams): BenchmarkCohortOutput {
  const minCohortSize = Math.max(5, params.minCohortSize ?? 5);
  const rawSamples = params.samples;
  const n = rawSamples.length;

  if (n < minCohortSize) {
    return {
      metricKey: params.metricKey,
      vertical: params.vertical,
      status: 'suppressed',
      cohortSize: n,
      errorCode: 'INSUFFICIENT_COHORT_SIZE',
      p25: null,
      p50: null,
      p75: null,
      mean: null,
    };
  }

  const parsed = rawSamples.map((s) => money(s));
  const sorted = [...parsed].sort((a, b) => a.comparedTo(b));

  function percentile(p: number): string {
    const pos = new Decimal(n - 1).times(p);
    const lo = pos.floor().toNumber();
    const hi = pos.ceil().toNumber();
    if (lo === hi) {
      return sorted[lo]!.toFixed(2);
    }
    const frac = pos.minus(lo);
    const valLo = sorted[lo]!;
    const valHi = sorted[hi]!;
    const diff = valHi.minus(valLo);
    const interpolated = valLo.plus(diff.times(frac));
    return interpolated.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
  }

  const p25 = percentile(0.25);
  const p50 = percentile(0.50);
  const p75 = percentile(0.75);

  const total = sum(sorted);
  const meanVal = div(total, new Decimal(n), 2, 'HALF_UP');
  const mean = meanVal ? meanVal.toFixed(2) : null;

  return {
    metricKey: params.metricKey,
    vertical: params.vertical,
    status: 'published',
    cohortSize: n,
    errorCode: null,
    p25,
    p50,
    p75,
    mean,
  };
}

/**
 * Licensed partner benchmark feeds (`WI-0093A`, `VERT3`).
 *
 * A partner feed is only trustworthy if it is (a) attributed and (b) byte-identical to what the
 * partner licensed. The digest is computed over canonically sorted point lines, so re-ordered input
 * cannot smuggle a different cohort past the checksum.
 */

export interface PartnerBenchmarkPoint {
  readonly metricKey: string;
  readonly p25: string;
  readonly p50: string;
  readonly p75: string;
  readonly cohortSize: number;
}

export type PartnerBenchmarkErrorCode =
  | 'BENCHMARK_ATTRIBUTION_REQUIRED'
  | 'BENCHMARK_CHECKSUM_MISMATCH';

export interface PartnerBenchmarkValidationInput {
  readonly partnerName: string;
  readonly licenseId: string;
  readonly vintage: string;
  readonly points: readonly PartnerBenchmarkPoint[];
  readonly expectedSha256: string;
}

export type PartnerBenchmarkValidationResult =
  | { readonly ok: true; readonly computedSha256: string }
  | { readonly ok: false; readonly errorCode: PartnerBenchmarkErrorCode };

/**
 * Canonical digest of a partner feed: sorted `metricKey|p25|p50|p75|cohortSize` lines, SHA-256 hex.
 *
 * Sorting is on the serialized line, so the digest is independent of the caller's point order while
 * still binding every percentile and cohort size.
 */
export function computePartnerFeedDigest(points: readonly PartnerBenchmarkPoint[]): string {
  const lines = points
    .map((point) => `${point.metricKey.trim()}|${point.p25}|${point.p50}|${point.p75}|${String(point.cohortSize)}`)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return sha256Hex(lines.join('\n'));
}

export function validatePartnerBenchmarkFeed(
  input: PartnerBenchmarkValidationInput,
): PartnerBenchmarkValidationResult {
  if (!input.partnerName.trim() || !input.licenseId.trim() || !input.vintage.trim()) {
    return { ok: false, errorCode: 'BENCHMARK_ATTRIBUTION_REQUIRED' };
  }
  const computedSha256 = computePartnerFeedDigest(input.points);
  if (input.expectedSha256.trim().toLowerCase() !== computedSha256) {
    return { ok: false, errorCode: 'BENCHMARK_CHECKSUM_MISMATCH' };
  }
  return { ok: true, computedSha256 };
}
