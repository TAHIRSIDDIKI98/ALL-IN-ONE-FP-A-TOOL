-- Migration 0024: M4 Billing, Subscriptions & Usage Metering
CREATE TABLE IF NOT EXISTS subscription_state (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  tier text NOT NULL DEFAULT 'starter' CHECK (tier IN ('starter', 'growth', 'enterprise')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('trialing', 'active', 'past_due', 'canceled')),
  stripe_customer_id text,
  stripe_subscription_id text,
  current_period_end timestamptz,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id)
);

CREATE TABLE IF NOT EXISTS usage_meter_event (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  meter_key text NOT NULL CHECK (meter_key IN ('seats', 'entities', 'ai_calls', 'api_calls')),
  quantity integer NOT NULL CHECK (quantity >= 0),
  idempotency_key text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_subscription_state_company ON subscription_state(company_id);
CREATE INDEX IF NOT EXISTS idx_usage_meter_company ON usage_meter_event(company_id);
