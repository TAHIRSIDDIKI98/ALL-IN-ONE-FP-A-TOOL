export type Tier = 'starter' | 'growth' | 'enterprise';
export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'canceled';

export interface TierLimitConfig {
  readonly maxSeats: number;
  readonly maxEntities: number;
  readonly aiCallsPerMonth: number;
  readonly features: readonly string[];
}

export const TIER_LIMITS: Record<Tier, TierLimitConfig> = {
  starter: {
    maxSeats: 5,
    maxEntities: 1,
    aiCallsPerMonth: 50,
    features: ['core_spine', 'planning', 'board_pack'],
  },
  growth: {
    maxSeats: 25,
    maxEntities: 5,
    aiCallsPerMonth: 500,
    features: ['core_spine', 'planning', 'board_pack', 'consolidation', 'simulations', 'distributions'],
  },
  enterprise: {
    maxSeats: 250,
    maxEntities: 50,
    aiCallsPerMonth: 5000,
    features: ['core_spine', 'planning', 'board_pack', 'consolidation', 'simulations', 'distributions', 'sso', 'sox', 'public_api'],
  },
};

export interface EvaluateEntitlementInput {
  readonly tier: Tier;
  readonly status: SubscriptionStatus;
  readonly feature: string;
}

export interface EntitlementResult {
  readonly allowed: boolean;
  readonly code: string | null;
}

export function evaluateEntitlement(input: EvaluateEntitlementInput): EntitlementResult {
  if (input.status === 'canceled' || input.status === 'past_due') {
    if (input.feature !== 'core_spine') {
      return { allowed: false, code: 'SUBSCRIPTION_INACTIVE' };
    }
  }

  const limits = TIER_LIMITS[input.tier];
  if (!limits) {
    return { allowed: false, code: 'ENTITLEMENT_REQUIRED' };
  }

  const hasFeature = limits.features.includes(input.feature);
  if (!hasFeature) {
    return { allowed: false, code: 'ENTITLEMENT_REQUIRED' };
  }

  return { allowed: true, code: null };
}
