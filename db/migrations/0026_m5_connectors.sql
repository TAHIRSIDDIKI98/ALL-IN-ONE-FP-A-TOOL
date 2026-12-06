-- OneFP&A M5 Feed Connectors: HRIS Workday, CRM Salesforce, Billing Stripe, Bank Plaid (Migration 0026, DEC-045, CON1-CON5, WI-0079B)
-- Widens connector_config_source_system_check to allow M5 feed connectors ('hris_workday', 'crm_salesforce', 'billing_stripe', 'bank_plaid')
-- Creates table connector_feed_mapping (#67).

ALTER TABLE connector_config
  DROP CONSTRAINT IF EXISTS connector_config_source_system_check,
  ADD CONSTRAINT connector_config_source_system_check
    CHECK (source_system IN ('google_sheets', 'quickbooks_online', 'xero', 'netsuite', 'dynamics_365', 'hris_workday', 'crm_salesforce', 'billing_stripe', 'bank_plaid'));

CREATE TABLE IF NOT EXISTS connector_feed_mapping (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  connector_id uuid NOT NULL,
  feed_kind text NOT NULL CHECK (feed_kind IN ('hris_workday', 'crm_salesforce', 'billing_stripe', 'bank_plaid')),
  target_module text NOT NULL CHECK (target_module IN ('workforce', 'sales', 'saas', 'treasury')),
  source_field text NOT NULL,
  target_account_code text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, connector_id) REFERENCES connector_config(company_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_connector_feed_mapping_company ON connector_feed_mapping(company_id);
CREATE INDEX IF NOT EXISTS idx_connector_feed_mapping_connector ON connector_feed_mapping(company_id, connector_id);
