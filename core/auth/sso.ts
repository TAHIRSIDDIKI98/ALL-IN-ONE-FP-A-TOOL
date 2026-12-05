/**
 * Enterprise SSO SAML/OIDC Pure Core Logic (§8.6, §3.2)
 * Prohibits importing from ../../shared/ (core purity S4).
 */

export type SsoProtocol = 'saml' | 'oidc';

export interface SsoProviderRecord {
  readonly id: string;
  readonly companyId: string;
  readonly protocol: SsoProtocol;
  readonly issuerUrl: string;
  readonly allowedDomains: readonly string[];
  readonly certificateFingerprint: string;
  readonly clientId: string;
  readonly enforced: boolean;
  readonly updatedBy: string;
  readonly updatedAt: string;
}

export interface SsoConfigInput {
  readonly protocol: SsoProtocol;
  readonly issuerUrl: string;
  readonly allowedDomains: readonly string[];
  readonly certificateFingerprint: string;
  readonly clientId: string;
}

export interface SsoAssertionInput {
  readonly issuer: string;
  readonly email: string;
  readonly signatureValid: boolean;
  readonly notExpired: boolean;
}

export interface SsoValidationResult {
  readonly valid: boolean;
  readonly error?: string;
}

export interface SsoVerificationResult {
  readonly success: boolean;
  readonly errorCode?: 'SSO_DOMAIN_NOT_ALLOWED' | 'SSO_SIGNATURE_INVALID' | 'SSO_ASSERTION_EXPIRED' | 'SSO_ISSUER_MISMATCH';
  readonly message?: string;
}

export function validateSsoConfigInput(input: SsoConfigInput): SsoValidationResult {
  if (!input.issuerUrl || !input.issuerUrl.startsWith('https://')) {
    return { valid: false, error: 'Issuer URL must be a secure https:// URL.' };
  }
  if (!input.allowedDomains || input.allowedDomains.length === 0) {
    return { valid: false, error: 'At least one allowed email domain is required.' };
  }
  for (const domain of input.allowedDomains) {
    if (!domain.trim() || domain.includes('@')) {
      return { valid: false, error: `Invalid domain format: "${domain}".` };
    }
  }
  if (!input.certificateFingerprint.trim()) {
    return { valid: false, error: 'Certificate fingerprint is required.' };
  }
  if (!input.clientId.trim()) {
    return { valid: false, error: 'Client ID / Entity ID is required.' };
  }
  return { valid: true };
}

export function verifySyntheticSsoAssertion(
  config: SsoProviderRecord,
  assertion: SsoAssertionInput,
): SsoVerificationResult {
  if (assertion.issuer !== config.issuerUrl) {
    return {
      success: false,
      errorCode: 'SSO_ISSUER_MISMATCH',
      message: `Assertion issuer "${assertion.issuer}" does not match configured issuer "${config.issuerUrl}".`,
    };
  }

  if (!assertion.notExpired) {
    return {
      success: false,
      errorCode: 'SSO_ASSERTION_EXPIRED',
      message: 'SAML/OIDC assertion token has expired.',
    };
  }

  if (!assertion.signatureValid) {
    return {
      success: false,
      errorCode: 'SSO_SIGNATURE_INVALID',
      message: 'IdP signature validation failed or certificate fingerprint mismatch.',
    };
  }

  const emailDomain = assertion.email.split('@')[1]?.toLowerCase();
  const allowed = config.allowedDomains.some((d) => d.toLowerCase() === emailDomain);
  if (!emailDomain || !allowed) {
    return {
      success: false,
      errorCode: 'SSO_DOMAIN_NOT_ALLOWED',
      message: `Email domain "@${emailDomain ?? 'unknown'}" is not authorized for this Enterprise SSO tenant.`,
    };
  }

  return { success: true };
}
