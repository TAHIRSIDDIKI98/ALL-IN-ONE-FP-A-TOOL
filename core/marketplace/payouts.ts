import { allocate, money, serialize } from '../money/index.js';

/**
 * Ecosystem revenue-share payouts & publisher revocation (`WI-0092A`, `EXT4`, `BIL3`).
 *
 * Two invariants are structural:
 *
 * 1. **Zero penny drift.** The split runs through largest-remainder `allocate`, so
 *    `publisherAmount + platformAmount === grossAmount` exactly at scale 2 for every gross amount,
 *    including odd-cent amounts like `99.99`.
 * 2. **Revocation is absolute.** A revoked publisher never receives a new split — the engine refuses
 *    with `PUBLISHER_REVOKED` before any arithmetic runs.
 *
 * Oracle: `fixtures/oracles/marketplace/payout_oracle.json`.
 */

export const PUBLISHER_REVOKED_ERROR = 'PUBLISHER_REVOKED' as const;
export const DEFAULT_MIN_PAYOUT_THRESHOLD = '25.00';

export type PayoutErrorCode = typeof PUBLISHER_REVOKED_ERROR;
export type PublisherStatus = 'active' | 'revoked';
export type PayoutStatus = 'eligible' | 'deferred_below_threshold' | 'paid';

export class PayoutError extends Error {
  public readonly code: PayoutErrorCode;
  constructor(code: PayoutErrorCode, message: string) {
    super(message);
    this.name = 'PayoutError';
    this.code = code;
  }
}

export interface PayoutSplitInput {
  readonly grossAmount: string;
  readonly publisherShareBps: number;
  readonly platformShareBps: number;
  readonly minPayoutThreshold?: string;
  readonly publisherStatus?: PublisherStatus;
}

export interface PayoutSplitResult {
  readonly grossAmount: string;
  readonly publisherAmount: string;
  readonly platformAmount: string;
  readonly sumCheck: string;
  readonly payoutStatus: Exclude<PayoutStatus, 'paid'>;
  readonly publisherShareBps: number;
  readonly platformShareBps: number;
}

/**
 * Splits a gross ecosystem amount into publisher/platform shares at scale 2.
 *
 * Share basis points are validated as non-negative integers summing to 10,000 so a malformed split
 * is a programming error rather than a silently mis-weighted payout.
 */
export function computePublisherPayoutSplit(input: PayoutSplitInput): PayoutSplitResult {
  if ((input.publisherStatus ?? 'active') === 'revoked') {
    throw new PayoutError(
      PUBLISHER_REVOKED_ERROR,
      'This publisher has been revoked; no further payouts may be computed.',
    );
  }

  const { publisherShareBps, platformShareBps } = input;
  if (
    !Number.isInteger(publisherShareBps) ||
    !Number.isInteger(platformShareBps) ||
    publisherShareBps < 0 ||
    platformShareBps < 0 ||
    publisherShareBps + platformShareBps !== 10_000
  ) {
    throw new PayoutError(
      PUBLISHER_REVOKED_ERROR,
      'Basis points must be non-negative integers that sum to 10000.',
    );
  }

  const gross = money(input.grossAmount);
  const threshold = money(input.minPayoutThreshold ?? DEFAULT_MIN_PAYOUT_THRESHOLD);

  const shares = allocate(
    gross,
    [
      { key: 'publisher', weight: money(String(publisherShareBps)) },
      { key: 'platform', weight: money(String(platformShareBps)) },
    ],
    2,
  );

  const publisherShare = shares.find((share) => share.key === 'publisher')?.amount ?? money('0');
  const platformShare = shares.find((share) => share.key === 'platform')?.amount ?? money('0');

  const publisherAmount = serialize(publisherShare, 2);
  const platformAmount = serialize(platformShare, 2);
  const grossAmount = serialize(gross, 2);

  return {
    grossAmount,
    publisherAmount,
    platformAmount,
    sumCheck: serialize(publisherShare.plus(platformShare), 2),
    payoutStatus: publisherShare.lt(threshold) ? 'deferred_below_threshold' : 'eligible',
    publisherShareBps,
    platformShareBps,
  };
}
