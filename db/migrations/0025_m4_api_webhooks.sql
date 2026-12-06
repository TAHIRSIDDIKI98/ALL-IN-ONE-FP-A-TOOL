-- Migration 0025: M4 API Keys, Webhooks & Feature Flags
CREATE TABLE IF NOT EXISTS api_key (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  name text NOT NULL,
  key_prefix text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  scopes jsonb NOT NULL DEFAULT '["read:statements"]'::jsonb,
  created_by uuid NOT NULL REFERENCES app_user(id),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS webhook_subscription (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  url text NOT NULL,
  events jsonb NOT NULL DEFAULT '["import.committed"]'::jsonb,
  secret_hash text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  created_by uuid NOT NULL REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS webhook_delivery (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL,
  event_type text NOT NULL,
  payload_sha256 text NOT NULL,
  signature_header text NOT NULL,
  status text NOT NULL CHECK (status IN ('delivered', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, subscription_id) REFERENCES webhook_subscription(company_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS feature_flag (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  flag_key text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  updated_by uuid NOT NULL REFERENCES app_user(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, flag_key)
);

CREATE INDEX IF NOT EXISTS idx_api_key_company ON api_key(company_id);
CREATE INDEX IF NOT EXISTS idx_webhook_sub_company ON webhook_subscription(company_id);
CREATE INDEX IF NOT EXISTS idx_webhook_del_company ON webhook_delivery(company_id);
CREATE INDEX IF NOT EXISTS idx_feature_flag_company ON feature_flag(company_id);
