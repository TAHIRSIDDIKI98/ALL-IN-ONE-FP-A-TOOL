-- OneFP&A M5 Enterprise ERP Connectors: SAP S/4HANA & Oracle Fusion (Migration 0027, DEC-045, CON1-CON5, WI-0080B)
-- Widens connector_config_source_system_check to allow 'sap_s4hana' and 'oracle_fusion'
-- Creates table erp_company_code_map (#68).

ALTER TABLE connector_config
  DROP CONSTRAINT IF EXISTS connector_config_source_system_check,
  ADD CONSTRAINT connector_config_source_system_check
    CHECK (source_system IN ('google_sheets', 'quickbooks_online', 'xero', 'netsuite', 'dynamics_365', 'hris_workday', 'crm_salesforce', 'billing_stripe', 'bank_plaid', 'sap_s4hana', 'oracle_fusion'));

CREATE TABLE IF NOT EXISTS erp_company_code_map (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('sap_s4hana', 'oracle_fusion')),
  external_company_code text NOT NULL,
  entity_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, provider, external_company_code),
  FOREIGN KEY (company_id, entity_id) REFERENCES entity(company_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_erp_company_code_map_company ON erp_company_code_map(company_id);
CREATE INDEX IF NOT EXISTS idx_erp_company_code_map_entity ON erp_company_code_map(company_id, entity_id);
