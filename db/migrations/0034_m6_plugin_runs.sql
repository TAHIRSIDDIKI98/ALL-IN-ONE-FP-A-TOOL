-- Migration 0034: M6 Plugin Runtime Runs
CREATE TABLE IF NOT EXISTS plugin_execution_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  listing_id uuid NOT NULL,
  fuel_limit integer NOT NULL CHECK (fuel_limit > 0 AND fuel_limit <= 500),
  fuel_used integer NOT NULL CHECK (fuel_used >= 0),
  status text NOT NULL CHECK (status IN ('ok', 'error')),
  output_json jsonb NOT NULL,
  error_code text,
  executed_by uuid NOT NULL REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, listing_id) REFERENCES marketplace_listing(company_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_plugin_execution_run_company ON plugin_execution_run(company_id);
CREATE INDEX IF NOT EXISTS idx_plugin_execution_run_listing ON plugin_execution_run(company_id, listing_id);
