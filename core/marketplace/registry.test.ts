import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { computeManifestDigest, verifyListingManifest, validateGrantedScopes } from './registry.js';

function createEd25519Publisher() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spkiDer = publicKey.export({ format: 'der', type: 'spki' });
  const rawPublicHex = Buffer.from(spkiDer).subarray(-32).toString('hex');
  const spkiPem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
  return {
    rawPublicHex,
    spkiPem,
    signDigest: (manifestSha256: string) =>
      sign(null, Buffer.from(manifestSha256, 'utf8'), privateKey).toString('hex'),
  };
}

describe('Marketplace Registry & Manifest Verifier (Real Ed25519)', () => {
  const slug = 'excel-bridge-pro';
  const version = '1.0.0';
  const requestedScopes = ['read:statements', 'read:trial-balance'];

  it('computes manifest digest and verifies valid Ed25519 signature (64-hex raw key & SPKI PEM)', () => {
    const pub = createEd25519Publisher();

    for (const publisherKey of [pub.rawPublicHex, pub.spkiPem]) {
      const manifestSha256 = computeManifestDigest({ slug, version, publisherKey, requestedScopes });
      const signatureHex = pub.signDigest(manifestSha256);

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
    }
  });

  it('rejects manifest with forged Ed25519 signature, mismatched signer, or plain non-key string', () => {
    const pub = createEd25519Publisher();
    const attacker = createEd25519Publisher();
    const publisherKey = pub.rawPublicHex;
    const manifestSha256 = computeManifestDigest({ slug, version, publisherKey, requestedScopes });

    const forgedByOtherKey = verifyListingManifest({
      slug,
      version,
      publisherKey,
      requestedScopes,
      manifestSha256,
      signatureHex: attacker.signDigest(manifestSha256),
    });
    expect(forgedByOtherKey.valid).toBe(false);
    expect(forgedByOtherKey.code).toBe('MANIFEST_SIGNATURE_INVALID');

    const garbageKey = verifyListingManifest({
      slug,
      version,
      publisherKey: 'pub_key_12345',
      requestedScopes,
      manifestSha256: computeManifestDigest({ slug, version, publisherKey: 'pub_key_12345', requestedScopes }),
      signatureHex: '00'.repeat(64),
    });
    expect(garbageKey.valid).toBe(false);
    expect(garbageKey.code).toBe('MANIFEST_SIGNATURE_INVALID');
  });

  it('rejects manifest with tampered digest', () => {
    const pub = createEd25519Publisher();
    const publisherKey = pub.rawPublicHex;
    const manifestSha256 = computeManifestDigest({ slug, version, publisherKey, requestedScopes });
    const signatureHex = pub.signDigest(manifestSha256);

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
    const pub = createEd25519Publisher();
    const publisherKey = pub.rawPublicHex;
    const requested = ['read:statements', 'admin:all'];
    const manifestSha256 = computeManifestDigest({ slug, version, publisherKey, requestedScopes: requested });
    const signatureHex = pub.signDigest(manifestSha256);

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
