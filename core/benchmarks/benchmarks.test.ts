import { describe, it, expect } from 'vitest';
import { computeBenchmarkCohort } from './index.js';
import * as fs from 'node:fs';
import * as path from 'node:path';

describe('Public Benchmarks v1 k-Anonymity Engine', () => {
  const oraclePath = path.resolve(process.cwd(), 'fixtures/oracles/benchmarks/benchmarks_v1_oracle.json');
  const oracleContent = JSON.parse(fs.readFileSync(oraclePath, 'utf8'));

  for (const cohort of oracleContent.cohorts) {
    it(`matches oracle cohort ${cohort.id}`, () => {
      const res = computeBenchmarkCohort({
        metricKey: cohort.metricKey,
        vertical: cohort.vertical,
        samples: cohort.samples,
        minCohortSize: oracleContent.minCohortSize,
      });

      expect(res.status).toBe(cohort.expected.status);
      expect(res.cohortSize).toBe(cohort.expected.cohortSize);
      expect(res.errorCode).toBe(cohort.expected.errorCode ?? null);
      expect(res.p25).toBe(cohort.expected.p25);
      expect(res.p50).toBe(cohort.expected.p50);
      expect(res.p75).toBe(cohort.expected.p75);
      expect(res.mean).toBe(cohort.expected.mean);
    });
  }

  it('handles empty samples with suppression', () => {
    const res = computeBenchmarkCohort({
      metricKey: 'empty_test',
      vertical: 'saas',
      samples: [],
      minCohortSize: 5,
    });
    expect(res.status).toBe('suppressed');
    expect(res.errorCode).toBe('INSUFFICIENT_COHORT_SIZE');
    expect(res.p25).toBeNull();
  });
});
