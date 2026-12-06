-- OneFP&A M5 BI Serving Star Schema & Read-Only Views (Migration 0029, DEC-045, WH1-3, BI1-3, WI-0082A)
-- Creates table bi_export_manifest (#70) and 5 read-only analytical SQL views.

CREATE TABLE IF NOT EXISTS bi_export_manifest (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  dataset_name text NOT NULL CHECK (dataset_name IN ('dim_account','dim_period','dim_entity','fact_gl_actuals','fact_plan')),
  row_count integer NOT NULL CHECK (row_count >= 0),
  payload_sha256 text NOT NULL,
  total_debit NUMERIC(28,6) NOT NULL DEFAULT 0,
  total_credit NUMERIC(28,6) NOT NULL DEFAULT 0,
  created_by uuid NOT NULL REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE INDEX IF NOT EXISTS idx_bi_export_manifest_company ON bi_export_manifest(company_id);

CREATE OR REPLACE VIEW dim_account AS
  SELECT id AS account_id, company_id, code, name, type AS account_type, is_postable
  FROM account;

CREATE OR REPLACE VIEW dim_period AS
  SELECT id AS period_id, company_id, code AS period_code, start_date, end_date
  FROM fiscal_period;

CREATE OR REPLACE VIEW dim_entity AS
  SELECT id AS entity_id, company_id, code, name, currency AS functional_currency
  FROM entity;

CREATE OR REPLACE VIEW fact_gl_actuals AS
  SELECT gl.id AS gl_line_id, gl.company_id, ge.period_id, gl.account_id, gl.entity_id, gl.department_id, gl.debit, gl.credit, ge.entry_date
  FROM gl_line gl
  JOIN gl_entry ge ON ge.company_id = gl.company_id AND ge.id = gl.entry_id;

CREATE OR REPLACE VIEW fact_plan AS
  SELECT pl.id AS plan_line_id, pl.company_id, pl.scenario_id, pl.version_id, pl.period_id, pl.account_id, pl.entity_id, pl.department_id, pl.amount
  FROM plan_line pl;
