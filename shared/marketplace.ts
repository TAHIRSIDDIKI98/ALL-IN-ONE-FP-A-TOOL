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
