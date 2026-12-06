-- Migration 0032: M5 Marketplace Foundation
CREATE TABLE IF NOT EXISTS marketplace_listing (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  publisher_key text NOT NULL,
  version text NOT NULL,
  requested_scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
  manifest_sha256 text NOT NULL,
  signature_hex text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, slug, version)
);

CREATE TABLE IF NOT EXISTS marketplace_install (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  listing_id uuid NOT NULL,
  granted_scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
  installed_by uuid NOT NULL REFERENCES app_user(id),
  status text NOT NULL DEFAULT 'installed' CHECK (status IN ('installed', 'uninstalled', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, listing_id) REFERENCES marketplace_listing(company_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_marketplace_listing_company ON marketplace_listing(company_id);
CREATE INDEX IF NOT EXISTS idx_marketplace_install_company ON marketplace_install(company_id);
