# Lineage & Pre-Commit DQ Thrash Audit Report (`WI-D3`)

- **Author**: Executor (Account A, Gemini 3.5 Flash Lite) · **Neon Audit & Correction**: Gemini 4 Neon (`S-006` / `WI-D8`)
- **Session**: `S-004` (`WI-D3`), audited in `S-006` (`WI-D8`)
- **Date**: 2026-12-04
- **Milestone**: M3/M4 Continuity Repair (`DEC-041` / `WI-D3`)

## 1. Executive Summary & Root Cause Analysis
This forensic audit reviews the Dec 2 four-touch lineage and pre-commit Data Quality (DQ) modifications.
- **Root Cause of Thrash**: During M3 import hardening, `commitImport`, connector sync, and read-side statement drill-down required unified alignment across `DQ-BAL-001`, `DQ-COMP-001`, `DQ-RNG-001`, and `DQ-REF-001` (mapped onto `EXC-003`, `EXC-004`, `EXC-024`, and `EXC-026`) plus type signatures across core domain rules (`core/lineage/index.ts`), shared contracts (`shared/lineage.ts`), and database persistence (`server/db/repositories/lineage.ts`).
- **Resolution**: Verified that `core/lineage/index.ts` serves as the single canonical pure DAG & DQ engine, while `server/db/repositories/lineage.ts` wraps database persistence cleanly with zero duplicate path bifurcation.

## 2. Exact Exported Function & Schema Inventory

### 2.1 `core/lineage/index.ts` (Pure Core Domain Engine)
- `evaluatePreCommitDataQuality(params)`: Single canonical pre-commit DQ evaluation pipeline checking balance (`DQ-BAL-001`), completeness (`DQ-COMP-001`), range bounds (`DQ-RNG-001`), and referential integrity (`DQ-REF-001`).
- `buildStatementLineLineage(params)`: Single canonical DAG builder constructing nodes (`raw_row`, `import_batch`, `connector_sync`, `coa_mapping`, `gl_entry`, `statement_line`) and edges, preserving `#DRILL` sum invariants against the independent oracle.

### 2.2 `server/db/repositories/lineage.ts` & `db/migrations/0016_m3_lineage.sql` (Persistence Layer)
- `evaluateAndAuditPreCommitDq(db, params)`: Evaluates pre-commit rules via `evaluatePreCommitDataQuality` and persists blocking findings to `exception_finding` and `audit_log`.
- `persistBatchLineageNodes(db, params)`: Writes canonical batch lineage DAG nodes and edges into `lineage_node` and `lineage_edge`.
- `linkConnectorSyncLineageNode(db, params)`: Connects connector `sync_run` ancestors into `lineage_node` / `lineage_edge`.
- `getStatementLineLineageGraph(db, params)`: Company-scoped retrieval wrapping core DAG construction for `GET /api/companies/:companyId/lineage/:statementLineKey`.

## 3. Verification & Compliance
- `fixtures/oracles/lineage/lineage_oracle.json` verified 100% matching (`core/lineage/lineage.test.ts` `3 passed (3)` in `17ms`).
- Paired Vitest suites (`core/lineage/lineage.test.ts`, `server/db/schema.test.ts`, `server/server.test.ts`, `src/planning.test.tsx`) and `npm run verify` (`17/17` gates) passed cleanly.
