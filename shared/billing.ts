import { z } from 'zod';

export const TierSchema = z.enum(['starter', 'growth', 'enterprise']);
export type Tier = z.infer<typeof TierSchema>;

export const SubscriptionStatusSchema = z.enum(['trialing', 'active', 'past_due', 'canceled']);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatusSchema>;

export const SubscriptionStateSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  tier: TierSchema,
  status: SubscriptionStatusSchema,
  stripeCustomerId: z.string().nullable(),
  stripeSubscriptionId: z.string().nullable(),
  currentPeriodEnd: z.string().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  updatedAt: z.string(),
  createdAt: z.string(),
});
export type SubscriptionState = z.infer<typeof SubscriptionStateSchema>;

export const UpsertSubscriptionRequestSchema = z.object({
  tier: TierSchema,
  status: SubscriptionStatusSchema,
  stripeCustomerId: z.string().nullable().optional(),
  stripeSubscriptionId: z.string().nullable().optional(),
  currentPeriodEnd: z.string().nullable().optional(),
  cancelAtPeriodEnd: z.boolean().optional(),
});
export type UpsertSubscriptionRequest = z.infer<typeof UpsertSubscriptionRequestSchema>;
