import { z } from 'zod';

export const CreateApiKeySchema = z.object({
  name: z.string().min(1),
  scopes: z.array(z.string()).default(['read:statements']),
});
export type CreateApiKeyInput = z.infer<typeof CreateApiKeySchema>;

export const ApiKeyRecordSchema = z.object({
  id: z.string().min(1),
  companyId: z.string().min(1),
  name: z.string().min(1),
  keyPrefix: z.string().min(1),
  scopes: z.array(z.string()),
  createdBy: z.string().min(1),
  revokedAt: z.string().nullable(),
  createdAt: z.string().min(1),
});
export type ApiKeyRecordDto = z.infer<typeof ApiKeyRecordSchema>;

export const CreateApiKeyResponseSchema = z.object({
  record: ApiKeyRecordSchema,
  rawToken: z.string().min(1),
});
export type CreateApiKeyResponseDto = z.infer<typeof CreateApiKeyResponseSchema>;

export const CreateWebhookSubscriptionSchema = z.object({
  url: z.string().url(),
  events: z.array(z.string()).default(['import.committed']),
  secret: z.string().min(8),
});
export type CreateWebhookSubscriptionInput = z.infer<typeof CreateWebhookSubscriptionSchema>;

export const WebhookSubscriptionRecordSchema = z.object({
  id: z.string().min(1),
  companyId: z.string().min(1),
  url: z.string().min(1),
  events: z.array(z.string()),
  status: z.enum(['active', 'paused']),
  createdBy: z.string().min(1),
  createdAt: z.string().min(1),
});
export type WebhookSubscriptionRecordDto = z.infer<typeof WebhookSubscriptionRecordSchema>;

export const WebhookPingResponseSchema = z.object({
  status: z.enum(['delivered', 'failed', 'preview_signed']),
  delivered: z.boolean().optional(),
  signature: z.string().min(1),
});
export type WebhookPingResponseDto = z.infer<typeof WebhookPingResponseSchema>;

export const SetFeatureFlagSchema = z.object({
  flagKey: z.string().min(1),
  enabled: z.boolean(),
});
export type SetFeatureFlagInput = z.infer<typeof SetFeatureFlagSchema>;

export const FeatureFlagsMapSchema = z.record(z.string(), z.boolean());
export type FeatureFlagsMapDto = z.infer<typeof FeatureFlagsMapSchema>;
