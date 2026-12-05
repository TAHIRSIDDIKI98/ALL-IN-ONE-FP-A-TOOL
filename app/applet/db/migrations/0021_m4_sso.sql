-- Migration 0021: Enterprise SSO SAML/OIDC Configuration (#57)
CREATE TABLE IF NOT EXISTS sso_provider_config (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  protocol text NOT NULL CHECK (protocol IN ('saml', 'oidc')),
  issuer_url text NOT NULL,
  allowed_domains jsonb NOT NULL DEFAULT '[]'::jsonb,
  certificate_fingerprint text NOT NULL,
  client_id text NOT NULL,
  secret_hash text NOT NULL,
  enforced boolean NOT NULL DEFAULT false,
  updated_by uuid NOT NULL REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id)
);
