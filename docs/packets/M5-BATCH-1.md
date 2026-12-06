# Dispatch Packet — `M5-BATCH-1` (Wave 7: `WI-0079A`, `WI-0079B`, `WI-0080A`, `WI-0080B`)

- **Role**: Executor (**Gemini 3.5 Flash Lite**) · **Playbook**: `docs/EXECUTOR_PLAYBOOK.md` (follow Recipes A–E + §4 Zero-Omission Self-Check!)
- **Pre-Staged by Neon (`S-016`, `DEC-045`)**:
  - Tables `#67 connector_feed_mapping` (`0026`) and `#68 erp_company_code_map` (`0027`) are ALREADY unlocked in `scripts/schema-scope.mjs`.
  - Golden oracles `fixtures/oracles/connectors/m5_feeds_expected.json` and `fixtures/oracles/connectors/sap_oracle_expected.json` are ALREADY committed.
- **Status on Finish**: Mark each completed WI **`EXISTS_UNVERIFIED`** in `docs/EXECUTOR_LOG.md` & `TASKBOARD.md` (NEVER `VERIFIED`).
- **Next Batch Immediately After**: `docs/packets/M5-BATCH-2.md` (`WI-0081A` – `WI-0083`).

---

## §WI-0079A · HRIS, CRM, Billing & Bank Feed Connectors Core (`CON1`, `CON5`)
1. **Inspect First**: `core/integrations/index.ts`, `core/integrations/integrations.test.ts`, `shared/integrations.ts`, and `fixtures/oracles/connectors/m5_feeds_expected.json`.
2. **Create Synthetic Class A Fixtures** under `fixtures/connectors/m5/` (`hris_workday.json`, `crm_salesforce.json`, `billing_stripe.json`, `bank_plaid.json`) whose exact balanced entries & Decimal totals tie 100% to `fixtures/oracles/connectors/m5_feeds_expected.json`.
3. **Update `shared/integrations.ts`**: add `'hris_workday' | 'crm_salesforce' | 'billing_stripe' | 'bank_plaid'` to `ConnectorProviderSchema` / provider union types.
4. **Update `core/integrations/index.ts`**:
   - Add pure normalizers `normalizeHrisWorkdayBatch`, `normalizeCrmSalesforceBatch`, `normalizeBillingStripeBatch`, `normalizeBankPlaidBatch` (and wire into the central provider dispatch function) projecting all 4 into the ONE canonical `NormalizedConnectorBatch` (`CON1`).
   - Validate ISO 4217 currency against `CURRENCY_SCALES` and balanced debits === credits; throw typed error with code `'CONNECTOR_SCHEMA_DRIFT'` on invalid currency (`ZZZ`) or unbalanced entry (`500.00` vs `490.00`).
   - Zero Node imports, zero float math on money.
5. **Tests (`core/integrations/integrations.test.ts`)**: add `"WI-0079A HRIS CRM Billing Bank"` loading `fixtures/oracles/connectors/m5_feeds_expected.json` and asserting all 4 providers' exact entryCount, lineCount, totalDebits, totalCredits, departments, and negative `CONNECTOR_SCHEMA_DRIFT` cases.
6. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/integrations/integrations.test.ts && npm run verify:fast`.

---

## §WI-0079B · HRIS, CRM, Billing & Bank Feed API + UI (`0026_m5_connectors.sql`)
1. **Create `db/migrations/0026_m5_connectors.sql`** (brings total to `67` base tables):
   - Widen `connector_config` provider CHECK constraint to add `'hris_workday'`, `'crm_salesforce'`, `'billing_stripe'`, `'bank_plaid'` (drop old named check constraint cleanly with `ALTER TABLE connector_config DROP CONSTRAINT IF EXISTS ...` — inspect `0015_m3_erps.sql` for the exact constraint name!).
   - Create `#67 connector_feed_mapping`:
     `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `connector_id uuid NOT NULL`, `feed_kind text NOT NULL CHECK (feed_kind IN ('hris_workday','crm_salesforce','billing_stripe','bank_plaid'))`, `target_module text NOT NULL CHECK (target_module IN ('workforce','sales','saas','treasury'))`, `source_field text NOT NULL`, `target_account_code text NOT NULL`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`, `FOREIGN KEY (company_id, connector_id) REFERENCES connector_config(company_id, id) ON DELETE CASCADE`.
   - **Recipe A + E**: Register `'0026_m5_connectors.sql': "SELECT to_regclass('public.connector_feed_mapping') AS reg"` in `server/db/migrate.ts`, add `connector_feed_mapping` + columns to `shared/privacy.ts`, and run `npx tsx scripts/schema-parity.ts --update`.
2. **Update `server/db/repositories/connectors.ts` & `server/app.ts`**:
   - Allow `'hris_workday'`, `'crm_salesforce'`, `'billing_stripe'`, `'bank_plaid'` through existing `POST /api/companies/:companyId/connectors` & `POST .../sync` -> single `commitImport` pipeline (idempotent cursor replay, mismatch quarantine, zero secret exposure `CON4`, `owner`/`editor` RBAC, `403` for `viewer`, `audit_log`).
   - Add `GET/POST /api/companies/:companyId/connectors/:connectorId/feed-mappings` (`owner`/`editor` writes, `audit_log`).
3. **Update `src/components/ConnectorsPanel.tsx`** (already mounted inside `src/pages/ImportWizardPage.tsx` `/import`, `DEC-015`):
   - Add provider cards/options for Workday HRIS, Salesforce CRM, Stripe Billing, and Plaid Bank Feeds with write-only secret input (cleared on save), zero `.rounded-full` pills, zero extra `<h1>`.
4. **Tests**:
   - `server/db/schema.test.ts` (`0026_m5_connectors.sql` table + composite FK negative test)
   - `shared/privacy.test.ts`
   - `server/server.test.ts` (`"WI-0079B M5 HRIS/CRM/Billing/Bank"` — happy sync, idempotent replay, `401`, `403` viewer & foreign tenant, `422` invalid feed, zero secret in response, `verifyCompanyAuditLog`)
   - `src/spine.test.tsx` (assert `ConnectorsPanel` renders the 4 new M5 feed options with zero `.rounded-full` pills).
5. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run shared/privacy.test.ts server/db/schema.test.ts src/spine.test.tsx && npx vitest run server/server.test.ts -t "WI-0079B" && npm run verify:fast`.

---

## §WI-0080A · SAP S/4HANA & Oracle Fusion Enterprise ERP Core (`CON1`, `CON5`, `K4`)
1. **Inspect**: `fixtures/oracles/connectors/sap_oracle_expected.json`.
2. **Create Synthetic Class A Fixtures** under `fixtures/connectors/m5/` (`sap_s4hana.json`, `oracle_fusion.json`, `sap_s4hana_jpy.json`) tying 100% to `sap_oracle_expected.json`.
3. **Update `shared/integrations.ts` & `core/integrations/index.ts`**:
   - Add `'sap_s4hana' | 'oracle_fusion'` to provider union/schema.
   - Add pure OData/REST normalizers `normalizeSapS4HanaBatch` and `normalizeOracleFusionBatch` (zero native RFC/C++ SDKs `K4`) preserving exact leading-zero string account codes (`"0001101000"`, `"010-000-1100"`), leading-zero cost centers (`"0000100100"`), `EUR`/`USD` 2-dec and `JPY` 0-dec.
4. **Tests (`core/integrations/integrations.test.ts`)**: add `"WI-0080A SAP S4 & Oracle Fusion"` tying 100% to `fixtures/oracles/connectors/sap_oracle_expected.json` (including `JPY` zero-decimal case and leading-zero preservation).
5. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/integrations/integrations.test.ts && npm run verify:fast`.

---

## §WI-0080B · SAP S/4HANA & Oracle Fusion API + UI (`0027_m5_erp_enterprise.sql`)
1. **Create `db/migrations/0027_m5_erp_enterprise.sql`** (brings total to `68` base tables):
   - Widen `connector_config` provider CHECK constraint to include `'sap_s4hana'` and `'oracle_fusion'`.
   - Create `#68 erp_company_code_map`:
     `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `provider text NOT NULL CHECK (provider IN ('sap_s4hana','oracle_fusion'))`, `external_company_code text NOT NULL`, `entity_id uuid NOT NULL`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`, `UNIQUE (company_id, provider, external_company_code)`, `FOREIGN KEY (company_id, entity_id) REFERENCES entity(company_id, id) ON DELETE CASCADE`.
   - **Recipe A + E**: Register sentinel in `server/db/migrate.ts`, classify `erp_company_code_map` in `shared/privacy.ts`, run `npx tsx scripts/schema-parity.ts --update`.
   - **TRAP AVOIDANCE**: In `server/db/schema.test.ts` (around line 1381), update the old M3 test that asserted `'oracle_fusion'` was blocked by `0015` so it now asserts `'sap_s4hana'` and `'oracle_fusion'` succeed under `0027` while an unknown provider `'unknown_erp_future'` is still rejected by CHECK!
2. **Update `server/db/repositories/connectors.ts`, `server/app.ts`, and `src/components/ConnectorsPanel.tsx`**:
   - Wire `'sap_s4hana'` & `'oracle_fusion'` into connector CRUD + `commitImport` sync (cursor checkpointing, `full_repull`, mismatch quarantine, zero secret exposure `CON4`), plus `GET/POST /api/companies/:companyId/connectors/erp-company-codes` (`owner`/`editor`, `audit_log`).
   - Add SAP S/4HANA & Oracle Fusion cards inside `ConnectorsPanel.tsx` (`/import`, `DEC-015`).
3. **Tests**: `shared/privacy.test.ts`, `server/db/schema.test.ts` (`0027`), `server/server.test.ts` (`"WI-0080B HTTP SAP Oracle"`), `src/spine.test.tsx`.
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run shared/privacy.test.ts server/db/schema.test.ts src/spine.test.tsx && npx vitest run server/server.test.ts -t "WI-0080B" && npm run verify:fast`.
