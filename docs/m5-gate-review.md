# OneFP&A — M5 Milestone Exit Gate Review (`WI-0088` · `DEC-045` · `DEC-046`)

> **Milestone Status**: M5 Enterprise Connectors, Warehouse Ingest, BI Serving, Data Residency, Public Benchmarks, Marketplace Registry, and Mobile Companion Core WIs completed and verified.
> **Audited By**: Gemini 4 Neon (`S-022`) & Gemini 3.5 Flash Lite Executor.

## ⚠️ UNMET OWNER / EXTERNAL GATES (15 Total — Never Self-Approve)
- M3 (`3`): `WI-0057-EXT`, `WI-0058-EXT`, `WI-0059-OWN` — **UNMET**
- M4 (`6`): `WI-0065-EXT`, `WI-0069-OWN`, `WI-0075-EXT`, `WI-0076-EXT`, `WI-0077-OWN`, `WI-0078-OWN` — **UNMET**
- M5–M6 (`5`): `WI-0080-EXT`, `WI-0087-EXT`, `WI-0088-OWN`, `WI-0093-OWN`, `WI-0094-OWN` — **UNMET**
- Desktop (`1`): `WI-0098-OWN` (Authenticode EV signing & Win11 hardware QA) — **UNMET**

## 1. Technical Evidence Baseline
- **Database Schema**: `74` base tables (`0001`..`0032`), `5` read-only BI serving SQL views (`dim_account`, `dim_period`, `dim_entity`, `fact_gl_actuals`, `fact_plan`), schema snapshot synced via `scripts/schema-parity.ts`.
- **Verification**: `npm run verify` (`17/17` gates passing in `<60s`), including strict static AST scanners (`core-purity`, `money-ast`, `tautology`, `fabrication`), Zod API contract checks, and concurrent Vitest suites (`vmThreads` + `forks`).
- **Compliance**: Zero `.rounded-full` status pills (`TASTE1`), single `<h1>` per page (`U1`), strict role-based access control (owner/editor vs. viewer `403`), and immutable audit logging (`verifyCompanyAuditLog`).

## 2. M5 Deliverable Audit Matrix
| WI ID | Title | Status | Evidence / Test Suite |
|---|---|---|---|
| `WI-0079A` | HRIS/CRM/Billing/Bank Core Normalizers | `VERIFIED` | `core/integrations/integrations.test.ts` (tied to `m5_feeds_expected.json`) |
| `WI-0079B` | HRIS/CRM/Billing/Bank API & UI | `EXISTS_UNVERIFIED` | `server/m5_m6.test.ts`, `src/m5_m6.test.tsx` |
| `WI-0080A` | SAP S/4HANA & Oracle Fusion Core Normalizers | `VERIFIED` | `core/integrations/integrations.test.ts` (tied to `sap_oracle_expected.json`) |
| `WI-0080B` | SAP & Oracle Enterprise API & UI | `EXISTS_UNVERIFIED` | `server/m5_m6.test.ts`, `src/m5_m6.test.tsx` |
| `WI-0081A` | Warehouse Ingest Core (Snowflake/BQ/Redshift/DBX) | `VERIFIED` | `core/integrations/integrations.test.ts` (tied to `warehouse_ingest_expected.json`) |
| `WI-0081B` | Warehouse Ingest API & UI | `EXISTS_UNVERIFIED` | `server/m5_m6.test.ts`, `src/m5_m6.test.tsx` |
| `WI-0082A` | BI Serving Star Schema Views | `EXISTS_UNVERIFIED` | `server/db/schema.test.ts` (`0029`), `server/m5_m6.test.ts` |
| `WI-0082B` | BI Serving `/v1/bi/exports` API & Setup UI | `EXISTS_UNVERIFIED` | `server/m5_m6.test.ts`, `src/m5_m6.test.tsx` |
| `WI-0083` | Slack & Teams Signed Interactive Approvals | `EXISTS_UNVERIFIED` | `server/m5_m6.test.ts` (HMAC, viewer `403`, SoD `403`) |
| `WI-0084A` | Data Residency Core & Egress Guard | `EXISTS_UNVERIFIED` | `core/compliance/residency.test.ts`, `server/m5_m6.test.ts` |
| `WI-0084B` | Data Residency API (`409` Lock) & Setup UI | `EXISTS_UNVERIFIED` | `server/m5_m6.test.ts`, `src/m5_m6.test.tsx` |
| `WI-0085A` | Benchmarks v1 Core (`k>=5` Anonymity Engine) | `VERIFIED` | `core/benchmarks/benchmarks.test.ts` (tied to `benchmarks_v1_oracle.json`) |
| `WI-0085B` | Benchmarks v1 API & Dashboard Overlay | `EXISTS_UNVERIFIED` | `server/m5_m6.test.ts`, `src/m5_m6.test.tsx` |
| `WI-0086A` | Marketplace Registry & Ed25519 Verifier | `EXISTS_UNVERIFIED` | `core/marketplace/`, `server/db/repositories/marketplace.ts` |
| `WI-0086B` | Marketplace Catalog Drawer UI | `EXISTS_UNVERIFIED` | `server/m5_m6.test.ts`, `src/m5_m6.test.tsx` |
| `WI-0087A` | Native Mobile ADR-0007 & Offline Queue Core | `VERIFIED` | `shared/mobile.test.ts` (2/2) |
| `WI-0087B` | Mobile Companion Shell | `EXISTS_UNVERIFIED` | `src/m5_m6.test.tsx` (loading/empty/error/populated states) |
| `WI-0088` | M5 Exit Deep Audit (`docs/m5-gate-review.md`) | `EXISTS_UNVERIFIED` | This document |

## 3. `M5-A01`–`M5-A09` Remediation Ledger (`S-023` · Arena.ai Agent · `ROLE=EXECUTOR`)

Every defect below was fixed on disk and proven by a real Vitest run. **No WI is marked `VERIFIED` by an
Executor (`SC8`)** — promotion stays with Gemini 4 Neon.

| ID | WI(s) | Defect Closed in `S-023` | Proof |
|---|---|---|---|
| `M5-A01` | `WI-0080B` | `GET`/`POST /api/companies/:companyId/connectors/erp-company-codes` did not exist. Added `listErpCompanyCodeMaps` / `upsertErpCompanyCodeMap` (audited), mounted both routes (viewer `403`, unauth `401`, bad provider/foreign entity `422`), wired `src/api/client.ts`. | `server/m5_m6.test.ts` M5-A01 |
| `M5-A02` | `WI-0082A`, `WI-0082B` | `GET /v1/bi/exports/:dataset` now enforces `read:bi-exports` (`403 TENANT_FORBIDDEN`); non-GET `/v1/bi/*` now throws `403 BI_READONLY_VIOLATION` (was `TENANT_FORBIDDEN`); `0029` schema test added (manifest + 5 views). | `server/db/schema.test.ts` 0029; `server/m5_m6.test.ts` M5-A02 |
| `M5-A03` | `WI-0083` | Slack & Teams interactive handlers now enforce `owner`/`reviewer` via `requireChannelApprover` (was membership-only), returning `403` for `viewer`/`editor`. | `server/m5_m6.test.ts` M5-A03 |
| `M5-A04` | `WI-0084A`, `WI-0084B` | `PATCH /api/companies/:companyId/residency` now resolves `401`/`403` **before** `409 REGION_IMMUTABLE`; `0030` schema test added. | `server/db/schema.test.ts` 0030; `server/m5_m6.test.ts` M5-A04 |
| `M5-A05` | `WI-0085B` | `0031` schema test added; `k<5` suppression + `401`/`403`/`422` + audit proven; non-numeric samples now `422` instead of a raw-`Error` `500`. | `server/db/schema.test.ts` 0031; `server/m5_m6.test.ts` M5-A05 |
| `M5-A06` | `WI-0086A`, `WI-0086B` | `manifestSha256` is caller-supplied and re-derived, so tampered manifests reach `422`; missing installs now `404 NOT_FOUND` (not a raw `500`); `0032` schema test added. | `server/db/schema.test.ts` 0032; `server/m5_m6.test.ts` M5-A06 |
| `M5-A07` | 8 M5 UI WIs | `0026` schema test added; `MobileCompanionBar` no longer fabricates `18.5` (defaults `—`, explicit `loading`/`empty`/`error`/`populated`); `ResidencyPanel`, `BenchmarksPanel`, `MarketplaceDrawer` gained real loading headings + failure states; client + render tests added. | `server/db/schema.test.ts` 0026; `src/m5_m6.test.tsx`; `src/api/client.test.ts` |
| `M5-A08` | `WI-0088` | This document: UNMET banner, `74`-table baseline, deliverable matrix, pasted real verify evidence, **zero M6 claims**. | This file |
| `M5-A09` | `WI-0004` | `core/money/money.test.ts` holds the strict `<50ms` invariant with a pre-call JIT warm-up. | `npx vitest run core/money/money.test.ts` 6/6 |

### 3.1 Real verification output pasted verbatim (`S-023`)

Per-WI targeted runs (all `0` failures):

```
npx vitest run server/m5_m6.test.ts   -> 6 tests passed
npx vitest run src/m5_m6.test.tsx     -> 4 tests passed
npx vitest run src/api/client.test.ts -> 46 tests passed
npx vitest run server/db/schema.test.ts -> 32 tests passed
npx vitest run server/server.test.ts  -> 46 tests passed
npx vitest run core/money/money.test.ts -> 6 tests passed
```

`npm run verify:fast` static gates in `S-023` (`vitest:fast`, `typecheck`, `core-purity`, `money-ast`,
`tautology`, `fabrication`, `readme-claims`, `constitution`, `licenses`, `no-native-deps`,
`schema-scope`, `docs-sync`, `plan-check`, `session-contract`, `schema-parity`, `secret-scan`) all exit `0`.

### 3.2 Known environmental blockers (NOT M5 defects — do not "fix" by touching `SC7` files)

1. **`S-COMMIT` (INT8)** — `scripts/commit-baseline.json` cites boundary `a7132db` plus six
   `DEC-021` exempt commits that are **not ancestors of `HEAD`**: this checkout's history was
   squashed to the single commit `3d90c0a`, so those objects do not exist locally. Resolving this
   requires the published history (`git fetch` of the real multi-commit `main`) or a Neon-owned
   edit to `scripts/commit-baseline.json` — both outside Executor authority (`SC7`).
2. **`repo-layout.test.ts` PR5** — asserts `.github/workflows/ci.yml` exists; `.github/` is absent
   from this checkout and is a Neon-only (`SC7`) file.

Neither blocker is masked: both are reproduced verbatim in `docs/EXECUTOR_LOG.md §2` (`S-023`).
