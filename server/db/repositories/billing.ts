import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from '../migrate.js';
import { appendAuditLog } from '../../audit/index.js';
import { TierSchema, type SubscriptionState, type SubscriptionStatus, type Tier, type UpsertSubscriptionRequest } from '../../../shared/billing.js';
import { evaluateEntitlement } from '../../../core/ops/billing.js';
import { AppError } from '../../../shared/errors.js';

export const STRIPE_WEBHOOK_SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000001';

export async function ensureStripeWebhookSystemUser(db: SqlExecutor): Promise<string> {
  await db.query(
    `INSERT INTO app_user (id, firebase_uid, email, display_name)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (firebase_uid) DO NOTHING`,
    [
      STRIPE_WEBHOOK_SYSTEM_USER_ID,
      'system:stripe-webhook',
      'system-stripe@onefpa.internal',
      'Stripe Billing Webhook',
    ],
  );
  return STRIPE_WEBHOOK_SYSTEM_USER_ID;
}

export function mapStripeSubscriptionStatus(rawStatus: unknown): SubscriptionStatus {
  switch (rawStatus) {
    case 'trialing':
      return 'trialing';
    case 'active':
      return 'active';
    case 'past_due':
    case 'unpaid':
    case 'incomplete':
    case 'paused':
      return 'past_due';
    case 'canceled':
    case 'incomplete_expired':
    default:
      return 'canceled';
  }
}

export function resolveStripeTier(dataObj: Record<string, unknown> | undefined, fallbackTier: Tier): Tier {
  const metadata = (dataObj?.['metadata'] as Record<string, unknown> | undefined) ?? undefined;
  const items = (dataObj?.['items'] as { data?: Array<{ price?: { lookup_key?: unknown; metadata?: Record<string, unknown> } }> } | undefined)?.data;
  const firstPrice = items?.[0]?.price;
  const planMeta = (dataObj?.['plan'] as { metadata?: Record<string, unknown>; nickname?: unknown } | undefined)?.metadata;

  const candidates = [
    metadata?.['tier'],
    firstPrice?.metadata?.['tier'],
    planMeta?.['tier'],
    firstPrice?.lookup_key,
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const normalized = candidate.trim().toLowerCase();
    const parsed = TierSchema.safeParse(normalized);
    if (parsed.success) return parsed.data;
    if (normalized.includes('enterprise')) return 'enterprise';
    if (normalized.includes('growth')) return 'growth';
    if (normalized.includes('starter')) return 'starter';
  }
  return fallbackTier;
}

export async function getSubscriptionState(db: SqlExecutor, companyId: string): Promise<SubscriptionState | null> {
  const res = await db.query(
    `SELECT id, company_id AS "companyId", tier, status, stripe_customer_id AS "stripeCustomerId",
            stripe_subscription_id AS "stripeSubscriptionId", current_period_end AS "currentPeriodEnd",
            cancel_at_period_end AS "cancelAtPeriodEnd", updated_at AS "updatedAt", created_at AS "createdAt"
     FROM subscription_state WHERE company_id = $1`,
    [companyId],
  );
  const r = res.rows[0] as {
    id: string;
    companyId: string;
    tier: string;
    status: string;
    stripeCustomerId: string | null;
    stripeSubscriptionId: string | null;
    currentPeriodEnd: string | Date | null;
    cancelAtPeriodEnd: boolean;
    updatedAt: string | Date;
    createdAt: string | Date;
  } | undefined;

  if (!r) {
    return null;
  }

  return {
    id: r.id,
    companyId: r.companyId,
    tier: r.tier as SubscriptionState['tier'],
    status: r.status as SubscriptionState['status'],
    stripeCustomerId: r.stripeCustomerId,
    stripeSubscriptionId: r.stripeSubscriptionId,
    currentPeriodEnd: r.currentPeriodEnd ? (typeof r.currentPeriodEnd === 'string' ? r.currentPeriodEnd : new Date(r.currentPeriodEnd).toISOString()) : null,
    cancelAtPeriodEnd: Boolean(r.cancelAtPeriodEnd),
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : new Date(r.updatedAt).toISOString(),
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(r.createdAt).toISOString(),
  };
}

export async function upsertSubscriptionState(
  db: SqlExecutor,
  companyId: string,
  userId: string,
  input: UpsertSubscriptionRequest,
  occurredAt: string,
): Promise<SubscriptionState> {
  const existing = await getSubscriptionState(db, companyId);
  const id = existing?.id ?? randomUUID();

  const res = await db.query(
    `INSERT INTO subscription_state (id, company_id, tier, status, stripe_customer_id, stripe_subscription_id, current_period_end, cancel_at_period_end, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (company_id) DO UPDATE SET
       tier = EXCLUDED.tier,
       status = EXCLUDED.status,
       stripe_customer_id = COALESCE(EXCLUDED.stripe_customer_id, subscription_state.stripe_customer_id),
       stripe_subscription_id = COALESCE(EXCLUDED.stripe_subscription_id, subscription_state.stripe_subscription_id),
       current_period_end = COALESCE(EXCLUDED.current_period_end, subscription_state.current_period_end),
       cancel_at_period_end = EXCLUDED.cancel_at_period_end,
       updated_at = EXCLUDED.updated_at
     RETURNING id, company_id AS "companyId", tier, status, stripe_customer_id AS "stripeCustomerId",
               stripe_subscription_id AS "stripeSubscriptionId", current_period_end AS "currentPeriodEnd",
               cancel_at_period_end AS "cancelAtPeriodEnd", updated_at AS "updatedAt", created_at AS "createdAt"`,
    [
      id,
      companyId,
      input.tier,
      input.status,
      input.stripeCustomerId ?? null,
      input.stripeSubscriptionId ?? null,
      input.currentPeriodEnd ?? null,
      input.cancelAtPeriodEnd ?? false,
      occurredAt,
    ],
  );

  const r = res.rows[0] as {
    id: string;
    companyId: string;
    tier: string;
    status: string;
    stripeCustomerId: string | null;
    stripeSubscriptionId: string | null;
    currentPeriodEnd: string | Date | null;
    cancelAtPeriodEnd: boolean;
    updatedAt: string | Date;
    createdAt: string | Date;
  };

  const state: SubscriptionState = {
    id: r.id,
    companyId: r.companyId,
    tier: r.tier as SubscriptionState['tier'],
    status: r.status as SubscriptionState['status'],
    stripeCustomerId: r.stripeCustomerId,
    stripeSubscriptionId: r.stripeSubscriptionId,
    currentPeriodEnd: r.currentPeriodEnd ? (typeof r.currentPeriodEnd === 'string' ? r.currentPeriodEnd : new Date(r.currentPeriodEnd).toISOString()) : null,
    cancelAtPeriodEnd: Boolean(r.cancelAtPeriodEnd),
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : new Date(r.updatedAt).toISOString(),
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(r.createdAt).toISOString(),
  };

  await appendAuditLog(db, {
    companyId,
    actorId: userId,
    action: 'billing.subscription_upserted',
    targetTable: 'subscription_state',
    targetId: state.id,
    oldPayload: existing,
    newPayload: state,
    occurredAt,
  });

  return state;
}

export async function recordUsageMeterSafe(
  db: SqlExecutor,
  companyId: string,
  meterKey: 'seats' | 'entities' | 'ai_calls' | 'api_calls',
  quantity: number,
  idempotencyKey: string,
): Promise<{ readonly ok: boolean; readonly errorCode?: string }> {
  try {
    const id = randomUUID();
    await db.query(
      `INSERT INTO usage_meter_event (id, company_id, meter_key, quantity, idempotency_key)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (company_id, idempotency_key) DO NOTHING`,
      [id, companyId, meterKey, quantity, idempotencyKey],
    );
    return { ok: true };
  } catch (err) {
    return { ok: false, errorCode: err instanceof Error ? err.message : 'USAGE_METER_ERROR' };
  }
}

export async function assertCompanyEntitled(db: SqlExecutor, companyId: string, feature: string): Promise<void> {
  const sub = await getSubscriptionState(db, companyId);
  const tier = sub?.tier ?? 'starter';
  const status = sub?.status ?? 'active';

  const res = evaluateEntitlement({ tier, status, feature });
  if (!res.allowed) {
    throw new AppError(res.code === 'SUBSCRIPTION_INACTIVE' ? 'SUBSCRIPTION_INACTIVE' : 'ENTITLEMENT_REQUIRED', {
      userMessage: `Feature "${feature}" requires an active subscription tier supporting it.`,
      details: { tier, status, feature, code: res.code },
    });
  }
}

export async function applyStripeWebhookEvent(
  db: SqlExecutor,
  params: {
    readonly eventId: string;
    readonly eventCreated: number;
    readonly eventType: string;
    readonly dataObj: Record<string, unknown>;
    readonly occurredAt: string;
  },
): Promise<{
  readonly received: true;
  readonly applied: boolean;
  readonly deduplicated?: boolean;
  readonly staleIgnored?: boolean;
  readonly status?: SubscriptionStatus;
  readonly tier?: Tier;
}> {
  const customerId = typeof params.dataObj['customer'] === 'string' ? params.dataObj['customer'] : null;
  const subscriptionId = typeof params.dataObj['id'] === 'string' ? params.dataObj['id'] : null;
  if (!customerId) {
    return { received: true, applied: false };
  }

  const subRes = await db.query<{
    company_id: string;
    tier: Tier;
    last_stripe_event_id: string | null;
    last_stripe_event_created: string | number | null;
  }>(
    `SELECT company_id, tier, last_stripe_event_id, last_stripe_event_created
       FROM subscription_state
      WHERE stripe_customer_id = $1
      FOR UPDATE`,
    [customerId],
  );
  const row = subRes.rows[0];
  if (!row) {
    return { received: true, applied: false };
  }

  if (row.last_stripe_event_id === params.eventId) {
    return { received: true, applied: false, deduplicated: true };
  }
  const prevCreated = row.last_stripe_event_created !== null ? Number(row.last_stripe_event_created) : null;
  if (prevCreated !== null && Number.isFinite(prevCreated) && params.eventCreated < prevCreated) {
    return { received: true, applied: false, staleIgnored: true };
  }

  const systemUserId = await ensureStripeWebhookSystemUser(db);
  const status: SubscriptionStatus =
    params.eventType === 'customer.subscription.deleted'
      ? 'canceled'
      : mapStripeSubscriptionStatus(params.dataObj['status']);
  const tier = resolveStripeTier(params.dataObj, row.tier ?? 'starter');
  const cancelAtPeriodEnd = Boolean(params.dataObj['cancel_at_period_end']);

  await upsertSubscriptionState(
    db,
    row.company_id,
    systemUserId,
    {
      tier,
      status,
      stripeCustomerId: customerId,
      stripeSubscriptionId: subscriptionId,
      cancelAtPeriodEnd,
    },
    params.occurredAt,
  );

  await db.query(
    `UPDATE subscription_state
        SET last_stripe_event_id = $1,
            last_stripe_event_created = $2
      WHERE company_id = $3`,
    [params.eventId, params.eventCreated, row.company_id],
  );

  return { received: true, applied: true, status, tier };
}
