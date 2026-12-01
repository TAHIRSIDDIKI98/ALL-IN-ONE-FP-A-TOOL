-- M3 Sales Quotas & Commission Accrual Schema (MASTER_PROMPT §2.6, SPEC.md §7.7 WI-0051B, DEC-030)
-- Forward-only migration adding tables #44-#45:
--   44. sales_quota (rep quotas, ramp months, attainment ratio, overrides, target CoA accounts)
--   45. commission_tier (contiguous marginal progressive commission accelerator brackets)

CREATE TABLE sales_quota (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id              uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  rep_code                text NOT NULL CHECK (btrim(rep_code) <> ''),
  rep_name                text NOT NULL CHECK (btrim(rep_name) <> ''),
  segment                 text NOT NULL DEFAULT 'Enterprise',
  entity_code             text NOT NULL DEFAULT 'HQ',
  start_period_code       text NOT NULL CHECK (start_period_code ~ '^P\d{2}$'),
  ramp_months             int NOT NULL CHECK (ramp_months >= 0 AND ramp_months <= 60),
  monthly_quota           numeric(28,6) NOT NULL CHECK (monthly_quota >= 0),
  attainment_ratio        numeric(28,6) NOT NULL DEFAULT 1.0000 CHECK (attainment_ratio >= 0),
  bookings_by_period_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  revenue_account_code    text NOT NULL DEFAULT '4000',
  commission_account_code text NOT NULL DEFAULT '6300',
  created_by              uuid,
  created_at              timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at              timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, rep_code),
  FOREIGN KEY (company_id, created_by) REFERENCES membership(company_id, user_id) ON DELETE SET NULL
);

CREATE INDEX idx_sales_quota_company ON sales_quota (company_id, rep_code);

CREATE TABLE commission_tier (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  tier_code           text NOT NULL CHECK (btrim(tier_code) <> ''),
  min_attainment_pct  numeric(28,6) NOT NULL CHECK (min_attainment_pct >= 0),
  max_attainment_pct  numeric(28,6) CHECK (max_attainment_pct IS NULL OR max_attainment_pct > min_attainment_pct),
  commission_rate     numeric(28,6) NOT NULL CHECK (commission_rate >= 0 AND commission_rate <= 1),
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, tier_code),
  FOREIGN KEY (company_id, created_by) REFERENCES membership(company_id, user_id) ON DELETE SET NULL
);

CREATE INDEX idx_commission_tier_company ON commission_tier (company_id, min_attainment_pct ASC);
