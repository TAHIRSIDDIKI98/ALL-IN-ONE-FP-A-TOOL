import { z } from 'zod';
import type { SsoProviderRecord } from '../core/index.js';

export type { SsoProviderRecord };

export const SsoProviderRecordSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  protocol: z.enum(['saml', 'oidc']),
  issuerUrl: z.string().url(),
  allowedDomains: z.array(z.string().min(1)),
  certificateFingerprint: z.string().min(1),
  clientId: z.string().min(1),
  enforced: z.boolean(),
  updatedBy: z.string().uuid(),
  updatedAt: z.string(),
});

export const UpsertSsoConfigRequestSchema = z.object({
  protocol: z.enum(['saml', 'oidc']),
  issuerUrl: z.string().url(),
  allowedDomains: z.array(z.string().min(1)).min(1),
  certificateFingerprint: z.string().min(1),
  clientId: z.string().min(1),
  clientSecret: z.string().min(1).optional(),
  enforced: z.boolean(),
});

export type UpsertSsoConfigRequest = z.infer<typeof UpsertSsoConfigRequestSchema>;

export const VerifySsoAssertionRequestSchema = z.object({
  companyId: z.string().uuid(),
  assertion: z.object({
    issuer: z.string(),
    email: z.string().email(),
    signatureValid: z.boolean(),
    notExpired: z.boolean(),
  }),
});

export type VerifySsoAssertionRequest = z.infer<typeof VerifySsoAssertionRequestSchema>;
