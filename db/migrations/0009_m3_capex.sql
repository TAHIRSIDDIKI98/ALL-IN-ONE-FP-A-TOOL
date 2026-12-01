-- M3 CapEx & Depreciation Operating Module Schema (MASTER_PROMPT §2.6, SPEC.md §7.5 WI-0049B, DEC-028)
-- Forward-only migration adding tables #40-#41:
--   40. capex_asset (asset register with SL, DDB, useful life, salvage, disposal)
--   41. capex_schedule_event (committed plan driver event log and audit trail)

CREATE TABLE capex_asset (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id             uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  asset_code             text NOT NULL,
  description            text NOT NULL,
  asset_class            text NOT NULL CHECK (asset_class IN ('it_hardware', 'machinery', 'leasehold', 'software')),
  entity_code            text NOT NULL,
  department_code        text,
  in_service_period_code text NOT NULL,
  useful_life_months     int NOT NULL CHECK (useful_life_months > 0 AND useful_life_months <= 600),
  method                 text NOT NULL CHECK (method IN ('straight_line', 'double_declining')),
  cost_gross             numeric(28,6) NOT NULL CHECK (cost_gross >= 0),
  salvage_value          numeric(28,6) NOT NULL CHECK (salvage_value >= 0 AND salvage_value <= cost_gross),
  accum_depr_opening     numeric(28,6) NOT NULL DEFAULT 0.00 CHECK (accum_depr_opening >= 0),
  disposal_period_code   text,
  disposal_proceeds      numeric(28,6) CHECK (disposal_proceeds IS NULL OR disposal_proceeds >= 0),
  created_at             timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at             timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, asset_code)
);

CREATE INDEX idx_capex_asset_company ON capex_asset (company_id);

CREATE TABLE capex_schedule_event (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  scenario_id         uuid NOT NULL,
  plan_version_id     uuid NOT NULL,
  total_assets_count  int NOT NULL DEFAULT 0 CHECK (total_assets_count >= 0),
  total_depreciation  numeric(28,6) NOT NULL DEFAULT 0.00 CHECK (total_depreciation >= 0),
  committed_at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, scenario_id)     REFERENCES scenario(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, plan_version_id) REFERENCES plan_version(company_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_capex_schedule_event_company ON capex_schedule_event (company_id, committed_at DESC);
