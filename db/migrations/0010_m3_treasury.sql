-- M3 13-Week Cash & Treasury Operating Module Schema (MASTER_PROMPT §2.6, SPEC.md §7.6 WI-0050B, DEC-029)
-- Forward-only migration adding tables #42-#43:
--   42. credit_facility (revolver limits, interest rate, commitment fee)
--   43. treasury_forecast_line (13-week operating cash receipts, disbursements, revolver draw/paydown)

CREATE TABLE credit_facility (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id            uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  facility_name         text NOT NULL DEFAULT 'Primary Revolver',
  commitment_limit      numeric(28,6) NOT NULL CHECK (commitment_limit >= 0),
  current_drawn         numeric(28,6) NOT NULL DEFAULT 0.00 CHECK (current_drawn >= 0 AND current_drawn <= commitment_limit),
  interest_rate_pct     numeric(10,4) NOT NULL DEFAULT 5.0000 CHECK (interest_rate_pct >= 0),
  min_cash_buffer       numeric(28,6) NOT NULL DEFAULT 0.00 CHECK (min_cash_buffer >= 0),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, facility_name)
);

CREATE INDEX idx_credit_facility_company ON credit_facility (company_id);

CREATE TABLE treasury_forecast_line (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id            uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  scenario_id           uuid NOT NULL,
  plan_version_id       uuid NOT NULL,
  week_index            int NOT NULL CHECK (week_index >= 1 AND week_index <= 13),
  week_label            text NOT NULL,
  cash_receipts         numeric(28,6) NOT NULL CHECK (cash_receipts >= 0),
  cash_disbursements    numeric(28,6) NOT NULL CHECK (cash_disbursements >= 0),
  revolver_draw         numeric(28,6) NOT NULL DEFAULT 0.00 CHECK (revolver_draw >= 0),
  revolver_paydown      numeric(28,6) NOT NULL DEFAULT 0.00 CHECK (revolver_paydown >= 0),
  ending_cash           numeric(28,6) NOT NULL,
  covenant_breach       boolean NOT NULL DEFAULT false,
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, scenario_id, plan_version_id, week_index),
  FOREIGN KEY (company_id, scenario_id)     REFERENCES scenario(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, plan_version_id) REFERENCES plan_version(company_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_treasury_forecast_line_lookup
  ON treasury_forecast_line (company_id, scenario_id, plan_version_id, week_index);
