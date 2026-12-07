import { describe, it, expect } from 'vitest';
import { computeBenchmarkCohort, computePartnerFeedDigest, validatePartnerBenchmarkFeed } from './index.js';
import * as fs from 'node:fs';
import * as path from 'node:path';

const partnerOracle = JSON.parse(
  fs.readFileSync(
    path.resolve(process.cwd(), 'fixtures/oracles/benchmarks/partner_benchmarks_oracle.json'),
    'utf8',
  ),
);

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

  it('FIX-08: clamps minCohortSize < 5 up to 5 to enforce k-anonymity floor', () => {
    const res = computeBenchmarkCohort({
      metricKey: 'small_bypass_attempt',
      vertical: 'saas',
      samples: ['10.00', '20.00', '30.00', '40.00'],
      minCohortSize: 2,
    });
    expect(res.status).toBe('suppressed');
    expect(res.errorCode).toBe('INSUFFICIENT_COHORT_SIZE');
    expect(res.p50).toBeNull();
  });
});

describe('WI-0093A licensed partner benchmark feed validation', () => {
  const oracle = partnerOracle as {
    feed: {
      partnerName: string;
      licenseId: string;
      vintage: string;
      vertical: string;
      points: readonly { metricKey: string; p25: string; p50: string; p75: string; cohortSize: number }[];
    };
    negativeCases: { missingAttributionCode: string; checksumMismatchCode: string };
  };

  it('accepts the licensed feed when attribution and checksum both match', () => {
    const digest = computePartnerFeedDigest(oracle.feed.points);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);

    const result = validatePartnerBenchmarkFeed({
      partnerName: oracle.feed.partnerName,
      licenseId: oracle.feed.licenseId,
      vintage: oracle.feed.vintage,
      points: oracle.feed.points,
      expectedSha256: digest,
    });
    expect(result.ok).toBe(true);
    expect(result.ok && result.computedSha256).toBe(digest);

    // The digest is order-independent over the canonically sorted lines.
    const reordered = [...oracle.feed.points].reverse();
    expect(computePartnerFeedDigest(reordered)).toBe(digest);
  });

  it('requires partner attribution before any digest work', () => {
    const result = validatePartnerBenchmarkFeed({
      partnerName: '   ',
      licenseId: oracle.feed.licenseId,
      vintage: oracle.feed.vintage,
      points: oracle.feed.points,
      expectedSha256: computePartnerFeedDigest(oracle.feed.points),
    });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.errorCode).toBe(oracle.negativeCases.missingAttributionCode);

    const missingLicense = validatePartnerBenchmarkFeed({
      partnerName: oracle.feed.partnerName,
      licenseId: '',
      vintage: oracle.feed.vintage,
      points: oracle.feed.points,
      expectedSha256: computePartnerFeedDigest(oracle.feed.points),
    });
    expect(!missingLicense.ok && missingLicense.errorCode).toBe('BENCHMARK_ATTRIBUTION_REQUIRED');
  });

  it('rejects a tampered percentile with BENCHMARK_CHECKSUM_MISMATCH', () => {
    const tampered = oracle.feed.points.map((point, index) =>
      index === 0 ? { ...point, p50: '99.99' } : point,
    );
    const result = validatePartnerBenchmarkFeed({
      partnerName: oracle.feed.partnerName,
      licenseId: oracle.feed.licenseId,
      vintage: oracle.feed.vintage,
      points: tampered,
      expectedSha256: computePartnerFeedDigest(oracle.feed.points),
    });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.errorCode).toBe(oracle.negativeCases.checksumMismatchCode);
  });
});
