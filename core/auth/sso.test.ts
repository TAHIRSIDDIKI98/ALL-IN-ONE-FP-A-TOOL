import { describe, it, expect } from 'vitest';
import { validateSsoConfigInput, verifySyntheticSsoAssertion, type SsoProviderRecord } from './sso.js';

describe('Enterprise SSO Core Logic (§8.6)', () => {
  it('validates SSO configuration input correctly', () => {
    const valid = validateSsoConfigInput({
      protocol: 'saml',
      issuerUrl: 'https://idp.example.com/saml',
      allowedDomains: ['example.com'],
      certificateFingerprint: 'AA:BB:CC:DD',
      clientId: 'urn:example:client',
    });
    expect(valid.valid).toBe(true);

    const invalidUrl = validateSsoConfigInput({
      protocol: 'saml',
      issuerUrl: 'http://insecure.com',
      allowedDomains: ['example.com'],
      certificateFingerprint: 'AA:BB',
      clientId: 'id',
    });
    expect(invalidUrl.valid).toBe(false);

    const noDomains = validateSsoConfigInput({
      protocol: 'saml',
      issuerUrl: 'https://idp.example.com/saml',
      allowedDomains: [],
      certificateFingerprint: 'AA:BB',
      clientId: 'id',
    });
    expect(noDomains.valid).toBe(false);
  });

  it('verifies synthetic assertions correctly and enforces rules', () => {
    const config: SsoProviderRecord = {
      id: '11111111-1111-1111-1111-111111111111',
      companyId: '22222222-2222-2222-2222-222222222222',
      protocol: 'saml',
      issuerUrl: 'https://auth.company.com',
      allowedDomains: ['company.com'],
      certificateFingerprint: '12:34:56:78',
      clientId: 'app-client-id',
      enforced: true,
      updatedBy: '33333333-3333-3333-3333-333333333333',
      updatedAt: new Date().toISOString(),
    };

    const successRes = verifySyntheticSsoAssertion(config, {
      issuer: 'https://auth.company.com',
      email: 'user@company.com',
      signatureValid: true,
      notExpired: true,
    });
    expect(successRes.success).toBe(true);

    const wrongDomain = verifySyntheticSsoAssertion(config, {
      issuer: 'https://auth.company.com',
      email: 'attacker@external.com',
      signatureValid: true,
      notExpired: true,
    });
    expect(wrongDomain.success).toBe(false);
    expect(wrongDomain.errorCode).toBe('SSO_DOMAIN_NOT_ALLOWED');

    const invalidSig = verifySyntheticSsoAssertion(config, {
      issuer: 'https://auth.company.com',
      email: 'user@company.com',
      signatureValid: false,
      notExpired: true,
    });
    expect(invalidSig.success).toBe(false);
    expect(invalidSig.errorCode).toBe('SSO_SIGNATURE_INVALID');

    const expired = verifySyntheticSsoAssertion(config, {
      issuer: 'https://auth.company.com',
      email: 'user@company.com',
      signatureValid: true,
      notExpired: false,
    });
    expect(expired.success).toBe(false);
    expect(expired.errorCode).toBe('SSO_ASSERTION_EXPIRED');
  });
});
