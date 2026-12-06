import { z } from 'zod';

export const ALLOWED_MARKETPLACE_SCOPES = [
  'read:statements',
  'read:trial-balance',
  'read:benchmarks',
  'write:proposals',
] as const;

export const MarketplaceScopeSchema = z.enum(ALLOWED_MARKETPLACE_SCOPES);
export type MarketplaceScope = z.infer<typeof MarketplaceScopeSchema>;

export const CreateListingRequestSchema = z.object({
  slug: z.string().min(1),
  name: z.string().min(1),
  publisherKey: z.string().min(1),
  version: z.string().min(1),
  requestedScopes: z.array(MarketplaceScopeSchema),
  /**
   * Caller-supplied digest of the signed manifest (`M5-A06`). Required so a tampered manifest can
   * actually be rejected: the server re-derives the digest and compares it with this value.
   */
  manifestSha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/, 'manifestSha256 must be a lowercase 64-hex SHA-256 digest'),
  signatureHex: z.string().min(1),
});
export type CreateListingRequest = z.infer<typeof CreateListingRequestSchema>;

export const InstallListingRequestSchema = z.object({
  listingId: z.string().uuid(),
  grantedScopes: z.array(MarketplaceScopeSchema),
  consentConfirmed: z.boolean(),
});
export type InstallListingRequest = z.infer<typeof InstallListingRequestSchema>;

export interface MarketplaceListingRecord {
  readonly id: string;
  readonly companyId: string;
  readonly slug: string;
  readonly name: string;
  readonly publisherKey: string;
  readonly version: string;
  readonly requestedScopes: readonly string[];
  readonly manifestSha256: string;
  readonly signatureHex: string;
  readonly status: 'active' | 'suspended';
  readonly createdAt: string;
}

export interface MarketplaceInstallRecord {
  readonly id: string;
  readonly companyId: string;
  readonly listingId: string;
  readonly grantedScopes: readonly string[];
  readonly installedBy: string;
  readonly status: 'installed' | 'uninstalled' | 'revoked';
  readonly createdAt: string;
}

/**
 * Ecosystem publisher & payout contracts (`WI-0092A`/`WI-0092B`, `EXT4`, `BIL3`).
 *
 * A payout is a settlement record, never a journal entry: the split is computed by the pure
 * `core/marketplace/payouts.ts` engine and only ever read back as canonical decimal strings.
 */
export const PublisherAccountSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  publisherKey: z.string().min(1),
  displayName: z.string().min(1),
  kycStatus: z.enum(['pending', 'verified', 'rejected']),
  status: z.enum(['active', 'revoked']),
  revokedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type PublisherAccountRecord = z.infer<typeof PublisherAccountSchema>;

export const CreatePublisherRequestSchema = z.object({
  publisherKey: z.string().min(1).max(64),
  displayName: z.string().min(1).max(160),
  kycStatus: z.enum(['pending', 'verified', 'rejected']).default('pending'),
});
export type CreatePublisherRequest = z.infer<typeof CreatePublisherRequestSchema>;

export const MarketplacePayoutSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  publisherId: z.string().uuid(),
  periodCode: z.string().min(1),
  grossAmount: z.string(),
  publisherAmount: z.string(),
  platformAmount: z.string(),
  payoutStatus: z.enum(['eligible', 'deferred_below_threshold', 'paid']),
  createdAt: z.string(),
});
export type MarketplacePayoutRecord = z.infer<typeof MarketplacePayoutSchema>;

export const CreateMarketplacePayoutRequestSchema = z.object({
  publisherId: z.string().uuid(),
  periodCode: z.string().min(1).max(16),
  grossAmount: z.string().regex(/^\d+(?:\.\d{1,2})?$/, 'grossAmount must be a canonical decimal string'),
  publisherShareBps: z.number().int().min(0).max(10_000),
  platformShareBps: z.number().int().min(0).max(10_000),
});
export type CreateMarketplacePayoutRequest = z.infer<typeof CreateMarketplacePayoutRequestSchema>;

export const MarketplacePayoutCreateResponseSchema = z.object({
  record: MarketplacePayoutSchema,
  split: z.object({
    grossAmount: z.string(),
    publisherAmount: z.string(),
    platformAmount: z.string(),
    sumCheck: z.string(),
    payoutStatus: z.enum(['eligible', 'deferred_below_threshold']),
  }),
});
