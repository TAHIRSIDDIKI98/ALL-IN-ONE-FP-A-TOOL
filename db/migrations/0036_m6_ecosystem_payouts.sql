-- Migration 0036: M6 Ecosystem Publishers & Revenue-Share Payouts (WI-0092A, EXT4, BIL3)
-- Creates #79 publisher_account and #80 marketplace_usage_payout. Money is NUMERIC(28,6) only and a
-- payout never touches gl_line: it is an ecosystem settlement record, not a journal posting.

CREATE TABLE IF NOT EXISTS publisher_account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  publisher_key text NOT NULL,
  display_name text NOT NULL,
  kyc_status text NOT NULL DEFAULT 'pending' CHECK (kyc_status IN ('pending', 'verified', 'rejected')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, publisher_key)
);

CREATE TABLE IF NOT EXISTS marketplace_usage_payout (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  publisher_id uuid NOT NULL,
  period_code text NOT NULL,
  gross_amount NUMERIC(28,6) NOT NULL,
  publisher_amount NUMERIC(28,6) NOT NULL,
  platform_amount NUMERIC(28,6) NOT NULL,
  payout_status text NOT NULL CHECK (payout_status IN ('eligible', 'deferred_below_threshold', 'paid')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, publisher_id) REFERENCES publisher_account(company_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_publisher_account_company ON publisher_account(company_id);
CREATE INDEX IF NOT EXISTS idx_marketplace_usage_payout_company
  ON marketplace_usage_payout (company_id, period_code);
