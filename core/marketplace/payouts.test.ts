import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MIN_PAYOUT_THRESHOLD,
  PayoutError,
  computePublisherPayoutSplit,
} from './payouts.js';
import payoutOracle from '../../fixtures/oracles/marketplace/payout_oracle.json' with { type: 'json' };

/**
 * Golden-oracle tie-out for ecosystem revenue-share payouts (`WI-0092A`, `EXT4`, `BIL3`).
 * Every expected amount is asserted as an exact decimal string — no float comparison anywhere.
 */

interface OracleCase {
  readonly id: string;
  readonly grossAmount?: string;
  readonly publisherShareBps?: number;
  readonly platformShareBps?: number;
  readonly publisherStatus?: 'active' | 'revoked';
  readonly expected?: { readonly [key: string]: string };
  readonly expectedErrorCode?: string;
}

const cases = payoutOracle.cases as readonly OracleCase[];

function caseById(id: string): OracleCase {
  const found = cases.find((c) => c.id === id);
  expect(found, id).toBeTruthy();
  return found as OracleCase;
}

describe('WI-0092A ecosystem revenue-share payouts', () => {
  it('ties every split case exactly to payout_oracle.json with zero penny drift', () => {
    expect(payoutOracle.minPayoutThreshold).toBe(DEFAULT_MIN_PAYOUT_THRESHOLD);
    for (const oracleCase of cases.filter((c) => c.expected !== undefined)) {
      const result = computePublisherPayoutSplit({
        grossAmount: oracleCase.grossAmount as string,
        publisherShareBps: oracleCase.publisherShareBps as number,
        platformShareBps: oracleCase.platformShareBps as number,
        minPayoutThreshold: payoutOracle.minPayoutThreshold,
        ...(oracleCase.publisherStatus !== undefined
          ? { publisherStatus: oracleCase.publisherStatus }
          : {}),
      });
      for (const [key, expected] of Object.entries(oracleCase.expected as Record<string, string>)) {
        expect(String((result as unknown as Record<string, unknown>)[key]), `${oracleCase.id}.${key}`).toBe(
          expected,
        );
      }
      // The invariant that matters: the two shares reconstruct the gross amount exactly.
      expect(result.sumCheck, oracleCase.id).toBe(oracleCase.expected!.sumCheck);
    }
  });

  it('refuses a revoked publisher with PUBLISHER_REVOKED before any arithmetic', () => {
    const oracleCase = caseById('revoked_publisher_blocked');
    expect(() =>
      computePublisherPayoutSplit({
        grossAmount: '1000.00',
        publisherShareBps: 8000,
        platformShareBps: 2000,
        publisherStatus: oracleCase.publisherStatus as 'revoked',
      }),
    ).toThrow(PayoutError);

    try {
      computePublisherPayoutSplit({
        grossAmount: '1000.00',
        publisherShareBps: 8000,
        platformShareBps: 2000,
        publisherStatus: 'revoked',
      });
      expect.unreachable('expected a typed payout error');
    } catch (error) {
      expect((error as PayoutError).code).toBe(oracleCase.expectedErrorCode);
    }
  });

  it('rejects malformed basis points instead of silently mis-weighting a payout', () => {
    expect(() =>
      computePublisherPayoutSplit({ grossAmount: '100.00', publisherShareBps: 8000, platformShareBps: 1000 }),
    ).toThrow(PayoutError);
    expect(() =>
      computePublisherPayoutSplit({ grossAmount: '100.00', publisherShareBps: 8000.5, platformShareBps: 1999.5 }),
    ).toThrow(PayoutError);
  });
});
