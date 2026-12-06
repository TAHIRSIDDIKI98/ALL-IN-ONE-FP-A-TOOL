import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from '../migrate.js';
import { appendAuditLog } from '../../audit/index.js';
import type { SubscriptionState, UpsertSubscriptionRequest } from '../../../shared/billing.js';
import { evaluateEntitlement } from '../../../core/ops/billing.js';
import { AppError } from '../../../shared/errors.js';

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
