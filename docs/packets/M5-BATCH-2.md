# Dispatch Packet — `M5-BATCH-2` (Wave 7: `WI-0081A`, `WI-0081B`, `WI-0082A`, `WI-0082B`, `WI-0083`)

- **Role**: Executor (**Gemini 3.5 Flash Lite**) · **Playbook**: `docs/EXECUTOR_PLAYBOOK.md`
- **Pre-Staged by Neon (`S-016`, `DEC-045`)**:
  - Tables `#69 warehouse_sync_schema` (`0028`) and `#70 bi_export_manifest` (`0029`) unlocked in `scripts/schema-scope.mjs`.
  - Golden oracles `fixtures/oracles/connectors/warehouse_ingest_expected.json` & `fixtures/oracles/bi/star_schema_expected.json` committed.
- **Next Batch Immediately After**: `docs/packets/M5-BATCH-3.md` (`WI-0084A` – `WI-0085B`).

---

## §WI-0081A · Cloud Data Warehouse Ingest Core (`CON1`, `CON5`, `LIN2`)
1. **Inspect**: `fixtures/oracles/connectors/warehouse_ingest_expected.json`.
2. **Create Synthetic Fixtures** under `fixtures/connectors/m5/` (`snowflake.json`, `bigquery.json`, `redshift.json`, `databricks.json`) matching `warehouse_ingest_expected.json`.
3. **Update `shared/integrations.ts` & `core/integrations/index.ts`**:
   - Add `'snowflake' | 'bigquery' | 'redshift' | 'databricks'` to provider union/schema.
   - Add pure `normalizeWarehouseTableBatch(provider, rows)` enforcing all 6 `requiredCanonicalColumns` (`entry_ref`, `entry_date`, `account_code`, `debit`, `credit`, `currency`) and rejecting missing columns or >6 decimal places (`"100.1234567"`) with error code `'WAREHOUSE_SCHEMA_DRIFT'`.
4. **Tests (`core/integrations/integrations.test.ts`)**: add `"WI-0081A Warehouse connectors"` asserting exact oracle tie-out for all 4 warehouses + both negative `WAREHOUSE_SCHEMA_DRIFT` cases.
5. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/integrations/integrations.test.ts && npm run verify:fast`.

---

## §WI-0081B · Warehouse Ingest API + UI (`0028_m5_warehouses.sql`)
1. **Create `db/migrations/0028_m5_warehouses.sql`** (brings total to `69` base tables):
   - Widen `connector_config` provider CHECK constraint to add `'snowflake'`, `'bigquery'`, `'redshift'`, `'databricks'`.
   - Create `#69 warehouse_sync_schema`:
     `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `connector_id uuid NOT NULL`, `source_dataset text NOT NULL`, `column_map_json jsonb NOT NULL DEFAULT '{}'::jsonb`, `last_row_digest text`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`, `FOREIGN KEY (company_id, connector_id) REFERENCES connector_config(company_id, id) ON DELETE CASCADE`.
   - **Recipe A + E**: Register sentinel in `server/db/migrate.ts`, classify `#69` in `shared/privacy.ts`, run `npx tsx scripts/schema-parity.ts --update`.
2. **Update `server/db/repositories/connectors.ts`, `server/app.ts`, and `src/components/ConnectorsPanel.tsx`**:
   - Route all 4 warehouse connectors through single `commitImport` sync pipeline (mismatch quarantines safely, credentials SHA-256 hashed & hidden `CON4`, `owner`/`editor` RBAC, `audit_log`).
   - Add Snowflake, BigQuery, Redshift, and Databricks cards inside `ConnectorsPanel.tsx` (`/import`, `DEC-015`).
3. **Tests**: `shared/privacy.test.ts`, `server/db/schema.test.ts` (`0028`), `server/server.test.ts` (`"WI-0081B Warehouse ingest"`), `src/spine.test.tsx`.
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run shared/privacy.test.ts server/db/schema.test.ts src/spine.test.tsx && npx vitest run server/server.test.ts -t "WI-0081B" && npm run verify:fast`.

---

## §WI-0082A · BI Serving Star Schema & Read-Only Views (`0029_m5_bi_serving.sql`, `WH1–3`, `BI1–3`)
1. **Create `db/migrations/0029_m5_bi_serving.sql`** (brings total to `70` base tables + `5` read-only SQL views):
   - Create `#70 bi_export_manifest`:
     `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `dataset_name text NOT NULL CHECK (dataset_name IN ('dim_account','dim_period','dim_entity','fact_gl_actuals','fact_plan'))`, `row_count integer NOT NULL CHECK (row_count >= 0)`, `payload_sha256 text NOT NULL`, `total_debit NUMERIC(28,6) NOT NULL DEFAULT 0`, `total_credit NUMERIC(28,6) NOT NULL DEFAULT 0`, `created_by uuid NOT NULL REFERENCES app_user(id)`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`.
   - Create 5 read-only SQL views (every view MUST expose `company_id`):
     - `CREATE OR REPLACE VIEW dim_account AS SELECT id AS account_id, company_id, code, name, account_type, is_postable FROM account;`
     - `CREATE OR REPLACE VIEW dim_period AS SELECT id AS period_id, company_id, period_code, start_date, end_date, lock_status FROM fiscal_period;`
     - `CREATE OR REPLACE VIEW dim_entity AS SELECT id AS entity_id, company_id, code, name, functional_currency FROM entity;`
     - `CREATE OR REPLACE VIEW fact_gl_actuals AS SELECT gl.id AS gl_line_id, gl.company_id, ge.period_id, gl.account_id, gl.entity_id, gl.department_id, gl.debit, gl.credit, ge.entry_date FROM gl_line gl JOIN gl_entry ge ON ge.company_id = gl.company_id AND ge.id = gl.entry_id;`
     - `CREATE OR REPLACE VIEW fact_plan AS SELECT pl.id AS plan_line_id, pl.company_id, pl.plan_version_id, pl.period_id, pl.account_id, pl.amount FROM plan_line pl;`
   - *(Note: inspect actual column names of `account`, `fiscal_period`, `entity`, `gl_line`, `gl_entry`, `plan_line` in `0001_m1_spine.sql` and `0005_m3_close_management.sql` before writing the view SQL so every column name matches 100%!)*
   - **Recipe A + E**: Register sentinel `'0029_m5_bi_serving.sql': "SELECT to_regclass('public.bi_export_manifest') AS reg"` in `server/db/migrate.ts`, classify `bi_export_manifest` in `shared/privacy.ts`, run `npx tsx scripts/schema-parity.ts --update`.
2. **Create `shared/biServing.ts` & `server/db/repositories/biServing.ts`**:
   - Export `exportBiDataset(tx, { companyId, actorId, datasetName })` querying ONLY the allowed view for that `companyId`, computing deterministic JSON/CSV payload + `sha256` + `totalDebit`/`totalCredit`, persisting `bi_export_manifest` + `audit_log`.
   - Enforce read-only guard: `assertBiReadOnlyMethod(method)` throws `AppError('BI_READONLY_VIOLATION', ..., 403)` for any `POST`/`PUT`/`PATCH`/`DELETE` against `/v1/bi/*`.
3. **Tests**: `shared/privacy.test.ts`, `server/db/schema.test.ts` (`0029` views + `bi_export_manifest`), `server/server.test.ts` (`"WI-0082A BI star schema"` verifying exact tie-out with `star_schema_expected.json` & `/statements`, cross-tenant isolation, and `403 BI_READONLY_VIOLATION`).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run shared/privacy.test.ts server/db/schema.test.ts && npx vitest run server/server.test.ts -t "WI-0082A" && npm run verify:fast`.

---

## §WI-0082B · BI Serving Public API & Setup Panel (`WH1–2`, `BI1–2`, `API1`)
1. **Update `server/app.ts` & `docs/openapi/v1.json`**:
   - Expose `GET /v1/bi/exports/:dataset` (authenticated via `X-API-Key`; MUST require scope `'read:bi-exports'` else `403 TENANT_FORBIDDEN`; returns `{ dataset, rows, manifest: { rowCount, payloadSha256, totalDebit, totalCredit } }`).
   - Reject `POST`/`PUT`/`PATCH`/`DELETE /v1/bi/exports/:dataset` with `403 BI_READONLY_VIOLATION`.
   - Expose `GET /api/companies/:companyId/bi/manifests` (company actor read-only list of recorded export manifests — NEVER querying BI views directly for UI statements `WH3`).
   - Add `/bi/exports/{dataset}` to `docs/openapi/v1.json` (and update the path-key assertion in `server/server.test.ts` line ~8623 to include `'/bi/exports/{dataset}'`!).
2. **Update `src/api/client.ts` & Create `src/components/BiServingPanel.tsx`** (mount inside `src/pages/SetupWizardPage.tsx` `/setup`, `DEC-015`):
   - Add `listBiExportManifests(companyId)` to `src/api/client.ts` + test in `src/api/client.test.ts`.
   - `BiServingPanel.tsx`: displays PowerBI/Tableau/Looker read-only `/v1/bi/exports/:dataset` endpoint reference, required `read:bi-exports` scope, and recorded manifest SHA-256 checksums across `loading`, `empty`, `error`, and populated states; zero `.rounded-full` pills, zero extra `<h1>`.
3. **Tests**: `src/api/client.test.ts`, `src/spine.test.tsx` (`"WI-0082B BiServingPanel"`), `server/server.test.ts` (`"WI-0082B HTTP BI export"`).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run src/api/client.test.ts src/spine.test.tsx && npx vitest run server/server.test.ts -t "WI-0082B|WI-0070A" && npm run verify:fast`.

---

## §WI-0083 · Slack & Microsoft Teams Interactive Approval Callbacks (`OMNI1–3`, `SOX1`)
1. **Create `shared/omniActions.ts`, pure `core/ops/omniActions.ts` (export from `core/index.ts`), and `core/ops/omniActions.test.ts`**:
   - `buildSlackSignatureBaseString(timestamp, rawBody)` (`v0:${timestamp}:${rawBody}`), `parseOmniApprovalAction(payload)` validating `{ companyId, taskId, actorId, decision: 'approve' | 'reject', comment }`.
   - `buildOmniNotificationPayload({ channel, taskId, status, deepLinkPath })` ensuring parity across web/Slack/Teams (`OMNI2`) with zero raw GL values (`SEC10`).
2. **Update `server/app.ts`**:
   - Expose `POST /api/integrations/slack/actions` (verifies `x-slack-request-timestamp` & `x-slack-signature` HMAC-SHA256 against `process.env.ONEFPA_SLACK_SIGNING_SECRET ?? 'onefpa-dev-slack-secret'` via timing-safe compare -> invalid signature returns `401 OMNI_SIGNATURE_INVALID`).
   - Expose `POST /api/integrations/teams/actions` (verifies `x-teams-signature` HMAC-SHA256 -> invalid signature returns `401 OMNI_SIGNATURE_INVALID`).
   - Both routes validate company membership (`403` non-reviewer/viewer), enforce SOX SoD (`preparer !== approver`, else `403 SOX_SOD_VIOLATION`), transition `approval_task` inside `db.transaction`, insert parity `notification`, and append chained `audit_log`.
3. **Tests**: `core/ops/omniActions.test.ts`, `server/server.test.ts` (`"WI-0083 Slack/Teams interactive webhooks"` testing valid signed Slack approve, valid signed Teams reject, invalid signature `401`, viewer `403`, SoD self-approve `403`, notification parity, and `verifyCompanyAuditLog`).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/ops/omniActions.test.ts && npx vitest run server/server.test.ts -t "WI-0083" && npm run verify:fast`.
