import { describe, it, expect } from 'vitest';
import { computeManifestDigest, verifyListingManifest, validateGrantedScopes } from './registry.js';
import { sha256Hex } from '../audit/sha256.js';

describe('Marketplace Registry & Manifest Verifier', () => {
  const slug = 'excel-bridge-pro';
  const version = '1.0.0';
  const publisherKey = 'pub_key_12345';
  const requestedScopes = ['read:statements', 'read:trial-balance'];

  it('computes manifest digest and verifies valid signature successfully', () => {
    const manifestSha256 = computeManifestDigest({ slug, version, publisherKey, requestedScopes });
    const signatureHex = sha256Hex(`${publisherKey}:${manifestSha256}`);

    const res = verifyListingManifest({
      slug,
      version,
      publisherKey,
      requestedScopes,
      manifestSha256,
      signatureHex,
    });

    expect(res.valid).toBe(true);
    expect(res.code).toBeNull();
  });

  it('rejects manifest with tampered digest', () => {
    const manifestSha256 = computeManifestDigest({ slug, version, publisherKey, requestedScopes });
    const signatureHex = sha256Hex(`${publisherKey}:${manifestSha256}`);

    const res = verifyListingManifest({
      slug,
      version,
      publisherKey,
      requestedScopes,
      manifestSha256: 'deadbeef00000000000000000000000000000000000000000000000000000000',
      signatureHex,
    });

    expect(res.valid).toBe(false);
    expect(res.code).toBe('MANIFEST_SIGNATURE_INVALID');
  });

  it('rejects scope escalation beyond allowed scopes', () => {
    const requested = ['read:statements', 'admin:all'];
    const manifestSha256 = computeManifestDigest({ slug, version, publisherKey, requestedScopes: requested });
    const signatureHex = sha256Hex(`${publisherKey}:${manifestSha256}`);

    const res = verifyListingManifest({
      slug,
      version,
      publisherKey,
      requestedScopes: requested,
      manifestSha256,
      signatureHex,
    });

    expect(res.valid).toBe(false);
    expect(res.code).toBe('SCOPE_ESCALATION_DENIED');
  });

  it('validates granted scopes subset', () => {
    const req = ['read:statements', 'read:trial-balance'];
    const granted = ['read:statements'];
    expect(validateGrantedScopes(req, granted).valid).toBe(true);

    const invalidGranted = ['read:statements', 'write:proposals'];
    expect(validateGrantedScopes(req, invalidGranted).valid).toBe(false);
  });
});
