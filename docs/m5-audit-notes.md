# OneFP&A — Neon Forensic Audit Notes: Interrupted M5 Batch 1 (`S-017` -> `S-018`)

> **Authority**: `DEC-046` (Zero-Omission Audit & Executor Remediation Protocol — Neon audits & documents exact fixes; **Gemini 3.5 Flash Lite** executes every fix in product code).  
> **Audited By**: Gemini 4 Neon (`S-018`, `2026-12-06`).  
> **Scope**: `WI-0079A` (`EXISTS_UNVERIFIED`, completed cleanly in `S-017`) plus an **interrupted, unlogged follow-up Executor turn** that partially wrote `WI-0079B`, `WI-0080A`, and `WI-0080B` on disk and left `5` compile/test/parity defects.

---

## Mandatory Step 0 for Gemini 3.5 Flash Lite (Fix Before Moving to `WI-0081A`!)

Do **NOT** redo `WI-0079A` from scratch, and do **NOT** skip straight to `WI-0081A`. Fix these **5 exact findings** in order to finish `WI-0079B`, `WI-0080A`, and `WI-0080B` and restore `17/17` `npm run verify` green!

### Finding `M5-F01` (Critical — `tsc --noEmit` Break in `shared/integrations.ts:337`)
- **Symptom**:
  - `shared/integrations.ts(337,3): error TS2304: Cannot find name 'BankPlaidSyncPayloadSchema'.`
  - Cascades into `server/db/repositories/connectors.ts(384,386,389): error TS18046: 'params.request.payload' is of type 'unknown'.`
- **Root Cause**: The interrupted turn edited `shared/integrations.ts` while adding `SapS4HanaSyncPayloadSchema` / `OracleFusionSyncPayloadSchema` and accidentally deleted or renamed the definition of `BankPlaidSyncPayloadSchema` while still referencing it in `ConnectorSyncPayloadSchema` (line 337).
- **Exact Fix**:
  1. Open `shared/integrations.ts`, locate line 337 (`BankPlaidSyncPayloadSchema`), and restore the `export const BankPlaidSyncPayloadSchema = z.object({ ... })` definition matching `fixtures/connectors/m5/bank_plaid.json` and `normalizeBankPlaid` in `core/integrations/index.ts`.
  2. Verify `npx tsc --noEmit` no longer reports `TS2304` or `TS18046`.

### Finding `M5-F02` (Critical — `tsc --noEmit` Break in `src/components/ConnectorsPanel.tsx:40`)
- **Symptom**:
  - `src/components/ConnectorsPanel.tsx(40,66): error TS2366: Function lacks ending return statement and return type does not include 'undefined'.`
- **Root Cause**: `sourceSystem` expanded to include `'sap_s4hana'` and `'oracle_fusion'`, but the helper function at line 40 only returned labels/branches for the earlier source systems without covering `'sap_s4hana'` and `'oracle_fusion'`.
- **Exact Fix**:
  1. Open `src/components/ConnectorsPanel.tsx` around line 40 and add explicit `'sap_s4hana'` (`'SAP S/4HANA'`) and `'oracle_fusion'` (`'Oracle Fusion Cloud ERP'`) cases so the function is exhaustive across all `ConnectorSourceSystem` union members.
  2. Ensure zero `.rounded-full` pills (`TASTE1`), zero extra `<h1>` (`U1`), and non-empty `onClick` handlers (`S-DEAD-CONTROL`).

### Finding `M5-F03` (Critical — Wrong Fixture Path & `expectedRowCount` in `WI-0080A`)
- **Symptom**:
  - `npx vitest run core/integrations/integrations.test.ts` fails (`1 failed | 5 passed`):
    `ENOENT: no such file or directory, open '/app/applet/fixtures/oracles/connectors/sap_s4hana.json'` at `core/integrations/integrations.test.ts:451` (and line `473`).
- **Root Cause**:
  1. `core/integrations/integrations.test.ts:451` & `:473` call `readFixtureJson('sap_s4hana.json')` (which reads from `fixtures/oracles/connectors/`), whereas the M5 SAP/Oracle fixtures live in `fixtures/connectors/m5/` (just like `readM5FixtureJson` used for `WI-0079A`).
  2. In `fixtures/connectors/m5/sap_s4hana.json`, `fixtures/connectors/m5/oracle_fusion.json`, and `fixtures/connectors/m5/sap_s4hana_jpy.json`, `"expectedRowCount"` is currently set to entry count (`2`, `2`, `1`), whereas each double-entry journal produces **2 lines** (`lineCount = 4`, `4`, `2`). Reconciling against `expectedRowCount: 2` will trigger `ROW_COUNT_MISMATCH`.
- **Exact Fix**:
  1. Update `core/integrations/integrations.test.ts:451` and `:473` to read from `fixtures/connectors/m5/` (using `readM5FixtureJson`).
  2. Check `expectedRowCount` in `fixtures/connectors/m5/{sap_s4hana,oracle_fusion,sap_s4hana_jpy}.json` and align with `lineCount` (`4`, `4`, `2`) so `reconcileNormalizedBatch` ties cleanly to `fixtures/oracles/connectors/sap_oracle_expected.json` (NEVER edit `fixtures/oracles/**` — `SC7`!).

### Finding `M5-F04` (Medium — Unbalanced Batch Guard Parity in `core/integrations/index.ts`)
- **Symptom**: `normalizeCrmSalesforce` and `normalizeBankPlaid` do not have the same explicit `hasDebit && hasCredit && compare(debit, credit) !== 0` -> `CONNECTOR_SCHEMA_DRIFT` imbalance throw that `normalizeHrisWorkday` and `normalizeBillingStripe` enforce.
- **Exact Fix**:
  1. Add the matching `debit !== credit` -> `CONNECTOR_SCHEMA_DRIFT` guard in `normalizeCrmSalesforce` and `normalizeBankPlaid` inside `core/integrations/index.ts`.
  2. Confirm `core/integrations/integrations.test.ts` passes `100%` across `WI-0040`, `WI-0055A`, `WI-0079A`, and `WI-0080A` (all tied to `fixtures/oracles/connectors/{connectors_expected,m5_feeds_expected,sap_oracle_expected}.json`).

### Finding `M5-F05` (Critical — Incomplete `WI-0079B` & `WI-0080B` Schema Parity, Routes, & Tests)
- **Symptom**:
  - `npx tsx scripts/schema-parity.ts` fails: `unexpected table erp_company_code_map` because `db/migrations/0026_m5_connectors.sql` (`#67 connector_feed_mapping`) and `db/migrations/0027_m5_erp_enterprise.sql` (`#68 erp_company_code_map`) exist on disk and are registered in `server/db/migrate.ts` & `shared/privacy.ts`, **but `db/schema.snapshot.json` was NOT regenerated after `0027`**.
  - `WI-0079B` and `WI-0080B` routes, tests, and `docs/EXECUTOR_LOG.md` entries were never finished.
- **Exact Fix**:
  1. Run `npx tsx scripts/schema-parity.ts --update` to sync `db/schema.snapshot.json` (`68` base tables across `0001`–`0027`).
  2. Verify `server/db/schema.test.ts`: update the old M3 `0015` negative test that asserted `'oracle_fusion'` was rejected (since `0027` explicitly unlocks `'sap_s4hana'` and `'oracle_fusion'`), and add positive + composite-FK negative assertions for `0026` (`connector_feed_mapping`) and `0027` (`erp_company_code_map`).
  3. Complete `WI-0079B` & `WI-0080B` per `docs/packets/M5-BATCH-1.md`:
     - Routes: `GET/POST /api/companies/:companyId/connectors/feed-mappings` (`owner`/`editor`, `viewer` -> `403`, `audit_log`), `GET/POST /api/companies/:companyId/connectors/erp-company-codes` (`owner`/`editor`, `viewer` -> `403`, `audit_log`), and sync execution through single `commitImport`.
     - Client & UI: `src/api/client.ts` methods + `src/api/client.test.ts`, `src/components/ConnectorsPanel.tsx` cards for all 6 new sources (`hris_workday`, `crm_salesforce`, `billing_stripe`, `bank_plaid`, `sap_s4hana`, `oracle_fusion`), mounted in `src/pages/ImportWizardPage.tsx` (`/import`), tested in `src/spine.test.tsx`.
     - Server tests: `"WI-0079B"` and `"WI-0080B"` suites in `server/server.test.ts` (including `401`, `403` wrong tenant, `403` viewer, `422`, and `verifyCompanyAuditLog`).
  4. Verify `shared/privacy.test.ts` passes for all `68` tables.
  5. Run `rm -f bun.lock && npm run verify` -> MUST pass **`17/17` green (`< 60s`)**!
  6. Update `docs/EXECUTOR_LOG.md` (`§1B` + `§2`) marking `WI-0079B`, `WI-0080A`, and `WI-0080B` as `EXISTS_UNVERIFIED`, then proceed nonstop to `WI-0081A` -> `WI-0098B`!
