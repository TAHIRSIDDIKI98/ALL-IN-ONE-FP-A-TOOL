import Decimal from 'decimal.js';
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
  const minCohortSize = params.minCohortSize ?? 5;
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
