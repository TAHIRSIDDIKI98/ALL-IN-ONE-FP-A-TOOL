-- OneFP&A M5 Cloud Data Warehouse Ingest: Snowflake, BigQuery, Redshift, Databricks (Migration 0028, DEC-045, CON1-CON5, WI-0081B)
-- Widens connector_config_source_system_check to allow warehouse connectors ('snowflake', 'bigquery', 'redshift', 'databricks')
-- Creates table warehouse_sync_schema (#69).

ALTER TABLE connector_config
  DROP CONSTRAINT IF EXISTS connector_config_source_system_check,
  ADD CONSTRAINT connector_config_source_system_check
    CHECK (source_system IN ('google_sheets', 'quickbooks_online', 'xero', 'netsuite', 'dynamics_365', 'hris_workday', 'crm_salesforce', 'billing_stripe', 'bank_plaid', 'sap_s4hana', 'oracle_fusion', 'snowflake', 'bigquery', 'redshift', 'databricks'));

CREATE TABLE IF NOT EXISTS warehouse_sync_schema (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  connector_id uuid NOT NULL,
  source_dataset text NOT NULL,
  column_map_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_row_digest text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, connector_id) REFERENCES connector_config(company_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_warehouse_sync_schema_company ON warehouse_sync_schema(company_id);
CREATE INDEX IF NOT EXISTS idx_warehouse_sync_schema_connector ON warehouse_sync_schema(company_id, connector_id);
