-- OneFP&A M3 ERP Connectors: NetSuite & Dynamics 365 (Migration 0015, DEC-034, CON1-CON5, WI-0055B)
-- Widens connector_config_source_system_check to allow M3 ERPs ('netsuite', 'dynamics_365')
-- alongside M2 connectors while keeping M5 ERPs ('sap_s4', 'oracle_fusion') blocked.

ALTER TABLE connector_config
  DROP CONSTRAINT connector_config_source_system_check,
  ADD CONSTRAINT connector_config_source_system_check
    CHECK (source_system IN ('google_sheets', 'quickbooks_online', 'xero', 'netsuite', 'dynamics_365'));
