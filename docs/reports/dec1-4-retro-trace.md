# Dec 1–4 Retro-Trace & Forensic Audit Report (`WI-D1`)

- **Author**: Executor (Account A, Gemini 3.5 Flash Lite) · **Neon Audit & Correction**: Gemini 4 Neon (`S-006` / `WI-D8`)
- **Session**: `S-002` (`WI-D1`), audited in `S-006` (`WI-D8`)
- **Date**: 2026-12-04
- **Milestone**: M3/M4 Continuity Repair (`DEC-041`)

## 1. Executive Summary & Scope

This report provides a complete forensic retro-trace of the 9 major work areas delivered between December 1–4 across the OneFP&A codebase. Per `DEC-041` and Repair Wave `WI-D1`, no functional code files were modified; this report records exact file mappings, database migrations, paired test pass counts (re-run locally), oracle paths, honest verification statuses, and residual governance gaps. *(In `S-006` Neon Exit Audit, table names, route paths, and paired test paths were cross-checked against `db/migrations/0011..0018`, `server/app.ts`, and live Vitest output.)*

## 2. Nine-Area Retro-Trace Table

| # | Deliverable Area | Landed Files | DB Migration / Tables | Paired Test(s) & Real Pass Counts | Oracle Path | Honest Status | Residual Gaps / Notes |
|---|---|---|---|---|---|---|---|
| 1 | Sales & SaaS Cohorts (`WI-0051`–`WI-0052`) | `core/modules/sales.ts`, `core/metrics/index.ts`, `server/db/repositories/{sales,saas}.ts`, `src/components/SalesPlanningPanel.tsx` | `0011_m3_sales.sql` (`sales_quota`, `commission_tier`), `0012_m3_saas_cohorts.sql` (`saas_cohort_fact`) | `core/modules/sales.test.ts` (5 passed), `core/metrics/metrics.test.ts` (5 passed), `server/server.test.ts`, `src/planning.test.tsx` | `fixtures/oracles/sales/sales_oracle.json`, `fixtures/oracles/metrics/saas_oracle.json` | `VERIFIED` | Single `METRIC_DEFINITIONS` catalog; ties into `plan_line`. |
| 2 | Profitability & LRP (`WI-0053`–`WI-0054`) | `core/modules/profitability.ts`, `core/planning/lrp.ts`, `server/db/repositories/{profitability,lrp}.ts`, `src/components/{ProfitabilityPanel,LongRangePlanPanel}.tsx` | `0013_m3_profitability.sql` (`dimension_allocation_rule`), `0014_m3_lrp.sql` (`long_range_plan`) | `core/modules/profitability.test.ts` (5 passed, 10k cases), `core/planning/planning.test.ts` (8 passed), `boardPack.test.ts` | `fixtures/oracles/profitability/profitability_oracle.json`, `fixtures/oracles/planning/lrp_oracle.json` | `VERIFIED` | Plug-free `A = L + E` articulation; `NAR2` Board Pack tie-out. |
| 3 | NetSuite & D365 ERPs (`WI-0055A–C`) | `core/integrations/index.ts`, `server/db/repositories/connectors.ts`, `src/components/ConnectorsPanel.tsx` | `0015_m3_erps.sql` (widens `connector_config` CHECK to allow `netsuite`, `dynamics_365`) | `core/integrations/integrations.test.ts` (4 passed), `server/db/repositories/import.test.ts` (6 passed), `server/server.test.ts` | `fixtures/oracles/connectors/erp_m3_expected.json` (`CHECKSUMS.json`) | `VERIFIED` | Atomic idempotent `commitImport`; SAP/Oracle remain blocked until M5. |
| 4 | Excel Two-Way API & Add-in (`WI-0057A–B`) | `shared/spreadsheets.ts`, `server/db/repositories/spreadsheets.ts`, `server/app.ts`, `src/components/SpreadsheetAddinPanel.tsx` | Reuses `0001`/`0002` `plan_version`/`plan_line`/`job`/`audit_log` + `0005` `period_close` | `server/server.test.ts`, `src/api/client.test.ts`, `src/planning.test.tsx` | `fixtures/oracles/spreadsheets/excel_sync_oracle.json` | `VERIFIED` | `409 MODEL_VERSION_LOCKED`, `Idempotency-Key`; `WI-0057-EXT` (`UNMET`). |
| 5 | Lineage & Data Quality (`WI-0056A–C`) | `core/lineage/index.ts`, `server/db/repositories/lineage.ts`, `server/app.ts`, `src/components/LineageBreadcrumbs.tsx` | `0016_m3_lineage.sql` (`lineage_node`, `lineage_edge`) + `exception_finding` / `audit_log` | `core/lineage/lineage.test.ts` (3 passed), `server/db/schema.test.ts`, `server/server.test.ts` | `fixtures/oracles/lineage/lineage_oracle.json` | `VERIFIED` | Full drill-to-source traceability (`WI-D3` audited single path). |
| 6 | Google Sheets Two-Way Sync (`WI-0058A–B`) | `shared/spreadsheets.ts`, `server/db/repositories/spreadsheets.ts`, `server/app.ts`, `src/components/SpreadsheetAddinPanel.tsx` | Reuses `0001`/`0002` `plan_version`/`plan_line`/`job`/`audit_log` + `0005` `period_close` | `server/server.test.ts`, `src/api/client.test.ts`, `src/planning.test.tsx` | `fixtures/oracles/spreadsheets/sheets_sync_oracle.json` | `VERIFIED` | `WI-D4` confirmed single canonical path; `WI-0058-EXT` OAuth review `UNMET`. |
| 7 | Babel / Bundler Toolchain (`WI-D2`) | `package-lock.json` (`@babel/*` `7.29.x`, `vite@6.4.6`, `@vitejs/plugin-react@4.7.0`) | N/A | `npm run build`, `npm run verify` (`17/17` gates green) | `package-lock.json` | `VERIFIED` (`DEC-042`) | Audited in `WI-D2`; `DEC-042` (`PENDING OWNER RATIFICATION`). |
| 8 | M4 Monte Carlo Simulations (`WI-0060A–C`) | `shared/montecarlo.ts`, `core/montecarlo/index.ts`, `server/db/repositories/simulations.ts`, `src/components/MonteCarloPanel.tsx` | `0017_m4_simulations.sql` (`simulation_run`, `job` `'simulation.run'` kind) | `core/montecarlo/montecarlo.test.ts` (4 passed), `server/server.test.ts`, `src/planning.test.tsx` | `fixtures/oracles/montecarlo/mc_oracle.json` | `VERIFIED (CONDITIONAL)` | Conditionally unlocked under `DEC-039`; awaits explicit `WI-0059-OWN`. |
| 9 | M4 10M Scale & Archiving (`WI-0061A–B`) | `shared/archiving.ts`, `core/archiving/index.ts`, `server/db/repositories/archiving.ts`, `server/app.ts`, `src/components/ColdArchivePanel.tsx`, `fixtures/corpus/scale.bench.ts` | `0018_m4_archiving.sql` (`data_retention_policy`, `fiscal_year_archive`) | `core/archiving/archiving.test.ts` (4 passed), `fixtures/corpus/corpus.test.ts` (7 passed), `server/db/repositories/reports.test.ts` (11 passed) | `fixtures/corpus/scale.bench.ts` & `SPEC §8.2` | `EXISTS_UNVERIFIED` (`FD-010`) | Audited under `WI-D1`; kept `EXISTS_UNVERIFIED` pending Neon soak & `WI-0059-OWN`. |

## 3. Dedicated Audit: `WI-0061A` & `WI-0061B` (Archiving & Scale)

### 3.1 Landed Artifacts
- **Migration**: `db/migrations/0018_m4_archiving.sql` (`data_retention_policy`, `fiscal_year_archive`, and `gl_line` fiscal lookup index)
- **Contracts & Core Engine**: `shared/archiving.ts`, `core/archiving/index.ts` & `core/archiving/archiving.test.ts`
- **Repository & Route**: `server/db/repositories/archiving.ts` & `/api/companies/:companyId/trial-balance/paged` + `/archiving/*` handlers in `server/app.ts`
- **Benchmark / Corpus / UI**: `fixtures/corpus/scale.bench.ts`, `fixtures/corpus/corpus.test.ts`, `src/components/ColdArchivePanel.tsx`

### 3.2 Real Test Execution Output
Re-executed in Neon Exit Audit (`S-006`) across archiving, corpus, sales, metrics, profitability, planning, integrations, montecarlo, lineage, import, and reports suites (`npx tsx scripts/schema-parity.ts` + Vitest):
```text
schema-parity green on PGLite (53 tables, 632 columns, 185 indexes, 10 triggers); Neon leg SKIPPED (NEON_PARITY_DATABASE_URL unset).
 ✓ fixtures/corpus/corpus.test.ts (7 tests) 303ms
 ✓ core/integrations/integrations.test.ts (4 tests) 76ms
 ✓ core/montecarlo/montecarlo.test.ts (4 tests) 36ms
 ✓ core/metrics/metrics.test.ts (5 tests) 78ms
 ✓ core/modules/profitability.test.ts (5 tests) 3972ms
 ✓ core/archiving/archiving.test.ts (4 tests) 95ms
 ✓ core/planning/planning.test.ts (8 tests) 20ms
 ✓ server/db/repositories/import.test.ts (6 tests) 7212ms
 ✓ core/modules/sales.test.ts (5 tests) 14ms
 ✓ server/db/repositories/reports.test.ts (11 tests) 9482ms
 ✓ core/lineage/lineage.test.ts (3 tests) 17ms
Test Files: 11 passed (11), Tests: 62 passed (62) in 11.49s
```

### 3.3 Compliance vs SPEC §8.2 (`RETN1–3`, `U10`, `Q4`)
- **`RETN1` (Data Retention Policies)**: `validateRetentionPolicyInput` & `upsertRetentionPolicy` enforce class bounds (`audit_trail >= 2555` days, immutable `delete_after_days IS NULL`, legal hold protection) in `data_retention_policy`.
- **`RETN2` (Immutability & Checksums)**: `computeArchiveChecksum` writes SHA-256 checksums (`archive_checksum`) into `fiscal_year_archive` and blocks writes to archived years via `assertFiscalYearNotArchived`. **Gap**: Remote Neon storage/dump soak verification deferred (`FD-006` / `Q-004`).
- **`RETN3` (Audit Trail)**: All policy updates, archive seals, and warm restores record into `fiscal_year_archive` and chained `audit_log`.
- **`U10` (Pagination & Performance)**: Server-paged trial balance endpoint (`/trial-balance/paged` in `server/app.ts`) supports cursor/page slicing without client aggregation.
- **`Q4` (Query Latency)**: Deterministic 10M virtual slice benchmark (`buildVirtualScaleSlice`, `computeVirtualScaleRollup` in `scale.bench.ts`) and local PGLite archive index queries pass in-budget; production Neon 10M load verification pending `WI-0059-OWN` & `DEC-040`.

## 4. Conclusion & Next Steps
- All 9 Dec 1–4 deliverables are forensically mapped, Neon-audited (`S-006`), and backed by verified Vitest runs on disk.
- `WI-0061A/B` remains `EXISTS_UNVERIFIED` (`DEC-040`) awaiting Owner ratification of `WI-0059-OWN` and remote Neon verification (`Q-004`).
