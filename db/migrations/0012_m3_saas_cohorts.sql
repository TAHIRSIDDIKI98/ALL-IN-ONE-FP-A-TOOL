-- M3 SaaS Metrics & Cohort Unit Economics Schema (MASTER_PROMPT §2.6, SPEC.md §7.8 WI-0052B, DEC-031)
-- Forward-only migration adding table #46:
--   46. saas_cohort_fact (cohort retention, ARR movement, logo churn by cohort_month & period_code)

CREATE TABLE saas_cohort_fact (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  cohort_month      text NOT NULL CHECK (cohort_month ~ '^\d{4}-\d{2}$'),
  period_code       text NOT NULL CHECK (period_code ~ '^P\d{2}$'),
  starting_arr      numeric(28,6) NOT NULL CHECK (starting_arr >= 0),
  expansion_arr     numeric(28,6) NOT NULL DEFAULT 0 CHECK (expansion_arr >= 0),
  contraction_arr   numeric(28,6) NOT NULL DEFAULT 0 CHECK (contraction_arr >= 0),
  churn_arr         numeric(28,6) NOT NULL DEFAULT 0 CHECK (churn_arr >= 0),
  ending_arr        numeric(28,6) NOT NULL CHECK (ending_arr >= 0),
  starting_logos    int NOT NULL CHECK (starting_logos >= 0),
  new_logos         int NOT NULL DEFAULT 0 CHECK (new_logos >= 0),
  churned_logos     int NOT NULL DEFAULT 0 CHECK (churned_logos >= 0 AND churned_logos <= starting_logos),
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, cohort_month, period_code),
  FOREIGN KEY (company_id, created_by) REFERENCES membership(company_id, user_id) ON DELETE SET NULL
);

CREATE INDEX idx_saas_cohort_fact_company ON saas_cohort_fact (company_id, period_code, cohort_month);
