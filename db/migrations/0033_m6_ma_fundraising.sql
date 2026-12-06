-- Migration 0033: M6 M&A Purchase Accounting & Fundraising Cap Table (DEC-045, WI-0089B)
-- Creates #75 ma_transaction and #76 equity_round_instrument. Money is NUMERIC(28,6) only.

CREATE TABLE IF NOT EXISTS ma_transaction (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  deal_name text NOT NULL,
  purchase_price NUMERIC(28,6) NOT NULL,
  cash_consideration NUMERIC(28,6) NOT NULL,
  stock_consideration NUMERIC(28,6) NOT NULL,
  goodwill NUMERIC(28,6) NOT NULL,
  pro_forma_eps NUMERIC(28,6) NOT NULL,
  accretion_status text NOT NULL CHECK (accretion_status IN ('accretive', 'dilutive', 'neutral')),
  payload_json jsonb NOT NULL,
  created_by uuid NOT NULL REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE INDEX IF NOT EXISTS idx_ma_transaction_company ON ma_transaction (company_id);
CREATE INDEX IF NOT EXISTS idx_ma_transaction_company_created ON ma_transaction (company_id, created_at DESC);

CREATE TABLE IF NOT EXISTS equity_round_instrument (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  round_name text NOT NULL,
  pre_money_valuation NUMERIC(28,6) NOT NULL,
  new_money_invested NUMERIC(28,6) NOT NULL,
  post_round_total_shares NUMERIC(28,6) NOT NULL,
  founder_ownership_pct NUMERIC(28,6) NOT NULL CHECK (founder_ownership_pct >= 0 AND founder_ownership_pct <= 100),
  payload_json jsonb NOT NULL,
  created_by uuid NOT NULL REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE INDEX IF NOT EXISTS idx_equity_round_instrument_company ON equity_round_instrument (company_id);
CREATE INDEX IF NOT EXISTS idx_equity_round_instrument_company_created ON equity_round_instrument (company_id, created_at DESC);
