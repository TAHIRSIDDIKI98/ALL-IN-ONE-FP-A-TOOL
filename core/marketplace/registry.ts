import { sha256Hex } from '../audit/sha256.js';
import { verifyEd25519Signature } from './ed25519.js';

export const ALLOWED_MARKETPLACE_SCOPES = [
  'read:statements',
  'read:trial-balance',
  'read:benchmarks',
  'write:proposals',
] as const;

export interface ComputeManifestDigestParams {
  readonly slug: string;
  readonly version: string;
  readonly publisherKey: string;
  readonly requestedScopes: readonly string[];
}

export function computeManifestDigest(params: ComputeManifestDigestParams): string {
  const payload = {
    slug: params.slug.trim(),
    version: params.version.trim(),
    publisherKey: params.publisherKey.trim(),
    requestedScopes: [...params.requestedScopes].sort(),
  };
  return sha256Hex(JSON.stringify(payload));
}

export interface VerifyListingManifestParams {
  readonly slug: string;
  readonly version: string;
  readonly publisherKey: string;
  readonly requestedScopes: readonly string[];
  readonly manifestSha256: string;
  readonly signatureHex: string;
  readonly allowedScopes?: readonly string[];
}

export interface VerifyListingResult {
  readonly valid: boolean;
  readonly code: string | null;
}

export function verifyListingManifest(params: VerifyListingManifestParams): VerifyListingResult {
  const allowed = params.allowedScopes ?? ALLOWED_MARKETPLACE_SCOPES;

  for (const scope of params.requestedScopes) {
    if (!allowed.includes(scope as (typeof ALLOWED_MARKETPLACE_SCOPES)[number])) {
      return { valid: false, code: 'SCOPE_ESCALATION_DENIED' };
    }
  }

  const computedSha = computeManifestDigest({
    slug: params.slug,
    version: params.version,
    publisherKey: params.publisherKey,
    requestedScopes: params.requestedScopes,
  });

  if (computedSha !== params.manifestSha256) {
    return { valid: false, code: 'MANIFEST_SIGNATURE_INVALID' };
  }

  if (
    !verifyEd25519Signature({
      publisherKey: params.publisherKey,
      message: params.manifestSha256,
      signatureHex: params.signatureHex,
    })
  ) {
    return { valid: false, code: 'MANIFEST_SIGNATURE_INVALID' };
  }

  return { valid: true, code: null };
}

export function validateGrantedScopes(
  requestedScopes: readonly string[],
  grantedScopes: readonly string[],
): { readonly valid: boolean; readonly code: string | null } {
  for (const scope of grantedScopes) {
    if (!requestedScopes.includes(scope)) {
      return { valid: false, code: 'SCOPE_ESCALATION_DENIED' };
    }
  }
  return { valid: true, code: null };
}
