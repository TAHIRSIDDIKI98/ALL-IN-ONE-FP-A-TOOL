# OneFP&A — Phase C Audit Package & Evidence Index

> Authority: `MASTER_PROMPT.md` v1.4 (`Parts 1–14`) · `ADR-0005` (`DEC-026`, `DEC-027`) · `docs/SCOPE_REGISTER.md`.
> Purpose: Self-contained evidence dossier preparing Phase C deep review, M3 exit attestation (`docs/m3-gate-review.md`), and external security/certification assessments.

---

## §0 · M6 `BUILD-COMPLETE` Posture (added `S-023`, `WI-0094`)

- **`BUILD-COMPLETE` (sandbox, `EXISTS_UNVERIFIED`):** all `AGENT`-executable deliverables `WI-0001`–`WI-0094` now exist on disk with real passing tests. Schema: **`82` base tables + `5` BI views** across migrations `0001`–`0037` (`82` tables / `933` columns in `db/schema.snapshot.json`).
- **`PRODUCT-COMPLETE`: NOT claimed.** All `14` `OWNER`/`EXTERNAL` gates in `docs/m6-gate-review.md §1` are honestly **`UNMET`** (plus sealed `WI-0098-OWN`).
- **`17/17 <60s` verify is NOT claimed in this checkout.** Real result: `npm run verify` = `8/9` gates PASS in `10.42s`; the single failure is `work-integrity` `S-COMMIT` (7 violations) because this clone's history is the single squashed commit `3d90c0a`, so the published boundary/exempt commits are not ancestors of `HEAD`. `scripts/*` and `.github/workflows/*` are `SC7`-forbidden to the executor.
- **Full Vitest:** `484/486` tests pass across `64/65` files (`44.34s`); the `2` failures are the same environmental `.github/` assertions in `scripts/repo-layout.test.ts` (PR1/PR5).
- Authoritative detail: **`docs/m6-gate-review.md`** (deliverable matrix for `WI-0089A`–`WI-0094`, all `EXISTS_UNVERIFIED`).

---

## §0.1 · Wave 10 Desktop Delta (added `S-024`, `WI-0095A`–`WI-0096B`)

- **New on disk (`EXISTS_UNVERIFIED`, `PENDING_NEON_AUDIT`)**: `WI-0095A` (persistent disk PGLite + loopback auth + backup/restore), `WI-0095B` (bounded `worker_threads` pool), `WI-0096A` (native formula `.xlsx` board pack), `WI-0096B` (`desktop-win/` C# `.NET 9` compute PoC + `server/compute/desktopOracle.test.ts`).
- **Schema unchanged**: still **`82` tables / `933` columns** (`0001`–`0037`); `0038` (`desktop_sync_checkpoint`) belongs to `WI-0097A`.
- **Real run (`S-024`)**: `npx vitest run` → **`501` passed / `2` failed** across `68/69` files; both failures are the same environmental `scripts/repo-layout.test.ts` PR5 assertions. `npm run verify` → `8/9` gates PASS, `work-integrity` `S-COMMIT` only (squashed history at `3d90c0a`). Ratchet: `71` files / `507` cases / `5035` assertions.
- **Honest gap**: no .NET SDK in this checkout, so `desktop-win/` is **not compiled and its xUnit suite never ran**. What *is* proven from Node: every `allocationParityVectors` case and the `openXmlGlStreamingCase` totals/leading-zero codes reproduce, and the C# sources are statically pinned (`decimal` totals, `MidpointRounding.AwayFromZero`, string account codes, no `double`/`float` money). `dotnet test` on a Windows runner remains `WI-0098-OWN`.
- **Deviations recorded**: the loopback 403 probe uses `node:http` (`fetch` rewrites `Host`); `server/desktop.test.ts` hosts the Wave 10 HTTP cases instead of `server/server.test.ts`.

---

## §0.2 · Wave 10 Desktop Delta 2 (added `S-024`, `WI-0097A`–`WI-0097B`)

- **New on disk (`EXISTS_UNVERIFIED`)**: `WI-0097A` (`desktop-win/OneFPA.Host` WebView2 shell, DPAPI vault, single-instance guard, sidecar supervisor, loopback token → session exchange) and `WI-0097B` (loopback-only Excel manifest builder, `desktop-manifest` route, `HKCU` catalog sideloader, panel section).
- **Schema unchanged**: still `82` tables / `933` columns; `0038` remains reserved for `WI-0098A`.
- **Real run**: `vitest` → `511` passed / `3` failed (all environmental: 2 × `repo-layout` PR5, 1 × `gates.test.ts` SC6/SC7 on squashed history). Ratchet `72` / `518` / `5124`.
- **Honest gap**: the C# host, the C# sideloader and the `.ps1` script are **not compiled or executed** here (no .NET SDK, no Windows). What is proven: the TypeScript/HTTP contract around them (token→session exchange, loopback-only manifest, 422/401/403 negatives) plus static invariant pinning of the C# sources. `dotnet build`/`dotnet test`, Excel sideload and MSIX signing stay with `WI-0098-OWN`.

---

## §0.3 · Wave 10 Desktop Delta 3 (added `S-024`, `WI-0098A`)

- **New on disk (`EXISTS_UNVERIFIED`)**: `WI-0098A` — optional local↔cloud desktop sync. `db/migrations/0038_desktop_sync.sql` brings the schema to **`83` base tables / `944` columns**, `core/ops/desktopSync.ts` evaluates checkpoints by hash only, and `status`/`push`/`pull` routes plus the `/setup` `DesktopSyncPanel` expose it.
- **Policy**: divergence is `409 SYNC_CONFLICT_MANUAL_REVIEW` unless an operator supplies an explicit `resolution`; a broken audit chain is `409 AUDIT_CHAIN_BROKEN`. There is no last-write-wins path anywhere (DB `conflict_policy` CHECK even rejects `last_write_wins`).
- **Real run**: `core/ops/desktopSync` 4/4 (all 5 oracle vectors), `server/db/schema.test.ts` 38/38, `server/desktop.test.ts` 5/5, full `vitest` `519 passed / 3 failed` (2 environmental `repo-layout` PR5 + 1 error-catalog count, since fixed). Ratchet `73` / `526` / `5190`.
- **Still open**: `WI-0098B` (dotnet bridge, MSIX packaging, `docs/desktop-gate-review.md`) and every `OWNER`/`EXTERNAL` gate, including `WI-0098-OWN`.

---

## §0.4 · Wave 10 Desktop Delta 4 — final (`S-024`, `WI-0098B`)

- **New on disk**: `server/compute/dotnetBridge.ts` + `dotnetBridge.test.ts` (NDJSON bridge with a transparent TypeScript fallback), `desktop-win/packaging/{Package.appxmanifest,build-windows-bundle.ps1}`, and **`docs/desktop-gate-review.md`** (the Wave 10 exit review).
- **`WI-0098B` is `IN_PROGRESS_PARTIAL`, not done.** Deferred honestly: native `roundHalfUp`/`summarizeGlRows` (only the TS paths exist; only `allocateLargestRemainder` has oracle parity) and every signing/packaging/compile step (`dotnet publish`, `MakeAppx`, `signtool` → `WI-0098-OWN`).
- **Real run**: `dotnetBridge` 5/5 (all allocation vectors via fallback + mock native + float rejection); full `vitest` **`525 passed / 2 failed`**, both environmental `repo-layout` PR5; `npm run verify` `8/9` (`work-integrity` `S-COMMIT`, 7 pre-existing squash violations). Ratchet `74` / `531` / `5223`.
- **Wave 10 totals**: schema `83` base tables / `944` columns / `5` BI views (`0001`–`0038`); `15` `OWNER`/`EXTERNAL` gates `UNMET`, `WI-0098-OWN` sealed.

---

## §1 · Honest Release Posture & Sandbox Boundary Disclosure

- **Current Milestone**: `M4 Launch Scale (SANDBOX UNLOCKED VIA OWNER-DELEGATED DEC-039..044 · 25 WIs DISPATCHED ACROSS 6 BATCHES)` — `M3 xP&A + Intelligence` (`Waves 0–3`, `WI-0059`), Continuity Repair Wave (`WI-D1`–`WI-D8`), and M4 `WI-0060A`–`WI-0061B` are `VERIFIED` in sandbox (`S-006`/`S-007` Neon audits; `DEC-039`–`DEC-044` ratified); all `25` remaining M4 Agent WIs (`WI-0062A`..`WI-0074`, Batches 1–6) are dispatched under Multi-WI Batch Execution (`DEC-043`) with live executor tracking in `docs/EXECUTOR_LOG.md`. Live design-partner `FX1–5` sign-off, external store certs (`WI-0057-EXT`, `WI-0058-EXT`), and remote Neon `Q-004` remain honestly `UNMET` / `CI-gated`.
- **Verified Code Baseline**: `93 / 163` portfolio work items `VERIFIED` (`WI-0001`–`WI-0061B`) + `8 / 8` Repair Wave continuity WIs (`WI-D1`–`WI-D8` `VERIFIED`), `0 / 163` `EXISTS_UNVERIFIED`, `25 / 163` `NOT_STARTED` (`WI-0062A`..`WI-0074` dispatched across M4 Batches 1–6).
- **Schema & Code Debt Posture**: `53` tables across migrations `0001`–`0018` pass PGLite parity (`53 tables, 632 columns, 185 indexes, 10 triggers`; all `13` remaining M4 tables `#54`–`#66` pre-unlocked in `schema-scope.mjs` under `DEC-044`); `0` open product code or governance debt items (`FD-001`–`FD-005`, `FD-008`–`FD-010` `CLOSED`), `2` env disclosures (`FD-006` no `.git`/Neon DB locally, `FD-007` CI Chromium matrix).
- **Local Sandbox Environment Caveats (Explicit, Never Masked)**:
  1. **`.git` absent locally**: Local AI Studio workspace does not carry `.git/`. `git pull` / `git log` / `S-COMMIT` and git-history legs of `scripts/session-contract.mjs` run in CI against `github.com/TAHIRSIDDIKI98/ALL-IN-ONE-FP-A-TOOL` (enforced locally via temp git repos in `scripts/gates.test.ts`).
  2. **Remote Neon Postgres absent locally**: Schema and trigger constraints are executed via real PGLite migrations (`0001`..`0018`, `53` tables / `632` columns), while Neon Postgres parity (`scripts/schema-parity.ts` against `db/schema.snapshot.json`) executes in GitHub Actions with `DATABASE_URL` secret (`Q-004`).
  3. **CI Playwright Matrix (`Q-006`)**: `e2e/spine-harness.spec.ts` (`6` tests) runs interactively against Chromium in GitHub Actions CI, supplemented locally by live Chromium verification via `playwright-cli`.

---

## §2 · Claim → Evidence Verification Matrix

| Claim / Capability | Authoritative Mechanism / Code Path | Paired Test / Gate Script | Oracle / Fixture Proof | Status |
|---|---|---|---|---|
| **Zero-Float Decimal & Allocation (`E1–E4`, `E11`)** | `core/money/index.ts` (Decimal.js + BigInt largest-remainder allocator) | `core/money/money.test.ts` + `scripts/money-ast.mjs` | `fixtures/oracles/allocation/allocation_oracles.json` (10k cases exact) | `VERIFIED` |
| **Fiscal Calendars & NRF 2024–2028 (`E9`)** | `core/calendar/index.ts` | `core/calendar/calendar.test.ts` | `fixtures/oracles/calendar/nrf-*.json` (incl. 2028 W53) | `VERIFIED` |
| **A1–A5 Statement Articulation & EBITDA (`E5–E7`)** | `core/statements/index.ts`, `core/invariants/index.ts`, `core/variance/index.ts` | `core/statements/statements.test.ts`, `core/variance/variance.test.ts` | `fixtures/oracles/expected/corpus_expected.json` (`0.00` tie-out) | `VERIFIED` |
| **Tamper-Evident Audit Chain (`D7`, `P11`)** | `core/audit/index.ts` (pure FIPS 180-4 SHA-256 canonical JSON) + immutability triggers | `core/audit/audit.test.ts`, `server/db/schema.test.ts` | Hand-computed SHA-256 vectors + negative mutation triggers | `VERIFIED` |
| **Tenant Isolation & DB Constraints (`D1–D9`, `SEC2`)** | Composite `(company_id, ...)` FKs + `requireCompanyActor` | `server/db/schema.test.ts`, `server/server.test.ts` | Tenant A vs Tenant B isolation suite (`WI-0041`) | `VERIFIED` |
| **Close Locks & 28 Exceptions (`CLS1–4`, `EXC-001..028`)** | `db/migrations/0005`..`0006`, `core/close/index.ts`, `core/exceptions/index.ts` | `core/close/close.test.ts`, `core/exceptions/exceptions.test.ts`, `server/server.test.ts` | `fixtures/oracles/exceptions/exceptions_oracle.json` (100% recall, 0 FP) | `VERIFIED` |
| **ASC 830 FX Consolidation (`FX1–FX5`)** | `db/migrations/0007_m3_consolidation.sql`, `core/consolidation/index.ts` | `core/consolidation/consolidation.test.ts`, `server/server.test.ts` | `fixtures/oracles/consolidation/consolidation_oracle.json` (`97560.00`, CTA `1400.75`, NCI `4000.00`) | `VERIFIED` |
| **Cited AI Commentary, NLQ & Formula Guard (`WI-0048A–C`)** | `core/ai/index.ts`, `server/ai/chokepoint.ts`, `server/db/repositories/ai.ts`, `AiIntelligencePanel.tsx` | `core/ai/ai.test.ts`, `server/server.test.ts`, `server/export/boardPack.test.ts`, `src/planning.test.tsx` | `fixtures/oracles/ai/ai_eval_oracle.json` (`100%` injection block, `429` SQL rate limit, `NAR2` export filter) | `VERIFIED` |
| **CapEx & 13-Week Treasury (`WI-0049`–`WI-0050`)** | `db/migrations/0009`..`0010`, `core/modules/{capex,treasury}.ts`, `CapexPanel`, `TreasuryPanel` | `core/modules/{capex,treasury}.test.ts`, `server/server.test.ts`, `src/planning.test.tsx` | `capex_oracle.json` & `treasury_oracle.json` (`bs.asset.cash` Week 1 tie-out, `'n/m'` runway) | `VERIFIED` |
| **Sales, SaaS Metrics, Profitability & 3–5Yr LRP (`WI-0051`–`WI-0054`)** | `db/migrations/0011`..`0014`, `/core/modules/{sales,profitability}.ts`, `/core/metrics`, `/core/planning/lrp.ts` | `sales.test.ts`, `metrics.test.ts`, `profitability.test.ts`, `core/planning/planning.test.ts`, `boardPack.test.ts` | `sales_oracle.json`, `saas_oracle.json`, `profitability_oracle.json` (`10k` allocate cases), `lrp_oracle.json` | `VERIFIED` |
| **NetSuite & Dynamics 365 ERPs (`WI-0055A–C`)** | `db/migrations/0015_m3_erps.sql`, `core/integrations/index.ts`, `ConnectorsPanel.tsx` | `core/integrations/integrations.test.ts`, `server/db/schema.test.ts`, `server/server.test.ts` | `fixtures/oracles/connectors/erp_m3_expected.json` (8-entry `CHECKSUMS.json`, SAP/Oracle blocked until M5) | `VERIFIED` |
| **Stored Lineage & Pre-Commit DQ (`WI-0056A–C`)** | `db/migrations/0016_m3_lineage.sql`, `core/lineage/index.ts`, `server/db/repositories/lineage.ts`, `LineageBreadcrumbs.tsx` | `core/lineage/lineage.test.ts`, `server/db/schema.test.ts`, `server/server.test.ts`, `src/planning.test.tsx` | `fixtures/oracles/lineage/lineage_oracle.json` (`EXC-*` pre-commit audit + `#DRILL` Σ invariant; `WI-D3` single path verified) | `VERIFIED` |
| **Excel & Google Sheets Two-Way Bridges (`WI-0057`–`WI-0058`)** | `shared/spreadsheets.ts`, `server/db/repositories/spreadsheets.ts`, `SpreadsheetAddinPanel.tsx` | `server/server.test.ts`, `src/api/client.test.ts`, `src/planning.test.tsx` | `excel_sync_oracle.json` & `sheets_sync_oracle.json` (`409` locks, `Idempotency-Key` replay; `WI-D4` `K3` dedup verified) | `VERIFIED` |
| **Monte Carlo & Tornado (`WI-0060A–C`)** | `db/migrations/0017_m4_simulations.sql`, `core/montecarlo/index.ts`, `simulations.ts`, `MonteCarloPanel.tsx` | `core/montecarlo/montecarlo.test.ts`, `server/server.test.ts`, `src/planning.test.tsx` | `fixtures/oracles/montecarlo/mc_oracle.json` (ratified `DEC-039`) | `VERIFIED` |
| **10M Scale & Cold Archive (`WI-0061A–B`)** | `db/migrations/0018_m4_archiving.sql`, `core/archiving/index.ts`, `archiving.ts`, `ColdArchivePanel.tsx` | `core/archiving/archiving.test.ts`, `fixtures/corpus/corpus.test.ts`, `server/db/schema.test.ts`, `server/db/repositories/reports.test.ts`, `server/server.test.ts`, `src/api/client.test.ts`, `src/spine.test.tsx` | Neon `S-007` live audit (`98/98` tests incl. `<300ms` p95 paging & `409` archive write lock); ratified `DEC-040` (remote Neon `Q-004` CI-gated) | `VERIFIED` |
| **Deterministic Plan of Record & Continuity Contract (`DEC-027`, `DEC-041`, `DEC-043`)** | `SESSION_START.md`, `docs/SESSION_LOG.md`, `docs/handover/H-*.md`, `docs/CLAIMS.json`, `docs/DECISIONS.md`, `scripts/session-contract.mjs`, `scripts/generate-work-plan.mjs` | `node scripts/session-contract.mjs`, `node scripts/generate-work-plan.mjs --check`, `scripts/gates.test.ts`, `npm run verify` | All 8 `session-contract` checks proven fail-capable on planted violations; byte-identical `WORK_PLAN.{md,csv}` (`59` gates / `163` items); `WI-D1`–`WI-D8` `VERIFIED` (`S-006`) | `VERIFIED` |

---

## §3 · Master 59-Gate Registry Status Snapshot

- **52 Constitutional Gate Families** (`S`, `D`, `E`, `C`, `P`, `P0`, `PR`, `G`, `U`, `Q`, `SEC`, `AI`, `L`, `CON`, `JOB`, `CC`, `FC`, `RPT`, `FX`, `AIF`, `OBS`, `COL`, `API`, `PRV`, `ONB`, `RES`, `TST`, `BIL`, `DOC`, `GOV`, `TMP`, `LOC`, `PINJ`, `MG`, `AID`, `CLS`, `NAR`, `LIN`, `RETN`, `WH`, `SOX`, `DSR`, `GEO`, `SECP`, `VER`, `LIC`, `REL`, `STATE`, `MOB`, `OPS`, `INT`, `PE`) + **7 Extended Enterprise Gate Families** (`VERT`, `BI`, `EXT`, `UX`, `AI_EXT`, `TASTE`, `OMNI`) = **59 / 59 Families Registered**.
- **Verified Through M4 Wave 4 (`WI-0061B`)**: `S1–6, S8`, `D1–9`, `E1–11`, `C1–10`, `P1–8`, `P01–04`, `PR1–8`, `G1–8, G10`, `U1–6, U8–10`, `SEC1–7, SEC9–10`, `AI1–8`, `AIF1–4`, `PINJ1–3`, `MG1–4`, `AID1–4`, `NAR1–4`, `LIN1–3`, `CON1–5`, `JOB1–4`, `CC1–2`, `FC1–4`, `RETN1–3`, `RPT1–4`, `FX1–5`, `COL1–3`, `ONB1–3`, `DOC1–3`, `GOV1–3`, `TMP1–4`, `LOC1–4`, `CLS1–4`, `TASTE1–4`, `VER1–3`, `LIC1–3`, `INT1–13`, `PE1–5`.
- **In Flight / Scheduled Across M4–M6 (`Waves 4–9`)**: `VERT1–3`, `OMNI1–3`, `CC3`, `WH1–3`, `SOX1–4`, `DSR1–3`, `GEO1–3`, `SECP1–3`, `API1–4`, `PRV1–4`, `RES1–3`, `TST2, TST4`, `BIL1–3`, `OBS1–4`, `REL1–3`, `STATE1–4`, `MOB1–3`, `OPS1–4`, `L1–8`, `BI1–3`, `EXT1–4`, `UX1–3`, `AI_EXT1–3`.

---

## §4 · Unmet `OWNER` & `EXTERNAL` Gates (Accountability Ledger)

> Agents NEVER mark `OWNER` or `EXTERNAL` items complete (`ORCHESTRATOR PROMPT v2 §A6`).

| ID | Wave | Class | Gate(s) | Action Required | External / Owner Lead Time | Blocking Condition |
|---|---|---|---|---|---|---|
| `WI-0057-EXT` | `WAVE-3` | `EXTERNAL` | `EXT3` | Submit Office.js Excel add-in to Microsoft AppSource validation | 2–4 weeks | Owner MS Partner Center account + signed manifest (`WI-0057B`) |
| `WI-0058-EXT` | `WAVE-3` | `EXTERNAL` | `EXT3` | Google Workspace Marketplace OAuth scope verification & CASA assessment | 2–6 weeks | GCP OAuth verification + verified domain (`WI-0058B`) |
| `WI-0059-OWN` | `WAVE-3` | `OWNER` | `Q1, Q3, GOV3` | Live design-partner beta & multi-entity `FX1–5` sign-off *(sandbox M4 unlock delegated via `DEC-039`)* | External partner schedule | Live design-partner validation sign-off |
| `WI-0065-EXT` | `WAVE-5` | `OWNER` | `SEC1, L2` | Live Okta/Azure AD/Google IdP SSO tenant setup & test handshake | 1–2 weeks | Identity Platform config + `WI-0065B` |
| `WI-0069-OWN` | `WAVE-6` | `OWNER` | `BIL1, L5` | Live Stripe merchant account, pricing SKUs, tax & webhook secret | 1–2 weeks | Legal entity + Stripe onboarding + `WI-0069C` |
| `WI-0075-EXT` | `WAVE-6` | `EXTERNAL` | `SECP3, SEC7` | Independent CPA SOC 2 Type II audit report | 3–6 months observation | CPA firm engagement + observation window |
| `WI-0076-EXT` | `WAVE-6` | `EXTERNAL` | `L2, SECP1–2` | Third-party gray-box penetration test & clean re-test letter | 2–4 weeks | Security firm contract post-`WI-0074` |
| `WI-0077-OWN` | `WAVE-6` | `OWNER` | `L3, L7–8, RES1, SEC8` | Live Neon PITR restore drill + Cloud Run rollback + prod synthetic smoke | 1–3 days | Production Cloud Run & Neon credentials |
| `WI-0078-OWN` | `WAVE-6` | `OWNER` | `L1, L5–6, AID4` | Publish Terms/Privacy/DPA/AI Advisory Terms + first paying customers | 2–4 weeks | Legal review + `WI-0075-EXT`..`WI-0077-OWN` |
| `WI-0080-EXT` | `WAVE-7` | `EXTERNAL` | `EXT3` | SAP ICC OData Certification & Oracle/NetSuite BFN partner review | 6–12 weeks | Partner program fees & test harness (`WI-0080B`) |
| `WI-0087-EXT` | `WAVE-8` | `EXTERNAL` | `MOB2, EXT3` | Apple App Store & Google Play Console developer binary review | 2–4 weeks | Owner Apple/Google developer accounts (`WI-0087B`) |
| `WI-0088-OWN` | `WAVE-8` | `OWNER` | `Q1, GOV3` | Owner sign-off on `docs/m5-gate-review.md` unlocking M6 | Immediate post-`WI-0088` | Completion of M5 Waves 7–8 |
| `WI-0093-OWN` | `WAVE-9` | `OWNER` | `VERT3, LIC3` | Commercial benchmark partner data licensing contracts | 4–8 weeks | Owner business development agreements (`WI-0093B`) |
| `WI-0094-OWN` | `WAVE-9` | `OWNER` | `L1–8, SECP1–3, EXT3` | Final owner `PRODUCT-COMPLETE` GA sign-off | After all external certs | `WI-0094` + every `OWNER` & `EXTERNAL` item |

---

## §5 · Ranked Architectural & Security Risk Hotspots (Phase C Focus Areas)

1. **AI Chokepoint, Rate-Limit & Citation Integrity (`server/ai/chokepoint.ts`, `server/db/repositories/ai.ts`)** — Verified closed across `WI-R2`/`WI-R6`; probe SQL hourly `ai_egress_audit` counting (`429 RATE_LIMITED`), PII redaction, prompt delimiter isolation, uncited numeral rejection, and `NAR2` approved-only Board Pack export filtering.
2. **Pre-Commit Data Quality & Stored Lineage (`core/lineage/index.ts`, `server/db/repositories/lineage.ts`, `db/migrations/0016_m3_lineage.sql`)** — Probe `DQ-BAL/COMP/RNG/REF` blocking emission of audited `EXC-*` findings into `exception_finding` prior to `422` commit rejection, plus tenant-scoped multi-hop `lineage/:statementLineKey` reads and synchronous `#DRILL` sum tie-out checks.
3. **One-Engine Law Across All M2/M3 Modules (`core/modules/*` -> `core/planning`)** — Probe Workforce, CapEx, 13-Week Treasury, Sales Quotas/Commissions, SaaS Metrics (`RPT1`), Dimensional Profitability (`allocate` zero penny drift), and 3–5Yr LRP (`A = L + E` without plugs) compiling cleanly through one ledger and Board Pack tie-out.
4. **Multi-Tenant Composite Isolation (`requireCompanyActor` + SQL composite FKs)** — Verify every read/write/export/lineage endpoint across all `50` tables enforces `(company_id, ...)` composite FKs and fails closed with `403 TENANT_FORBIDDEN`.
5. **Two-Way Spreadsheet & Workflow Concurrency (`expectedVersion`, `Idempotency-Key`, Period Locks)** — Probe `/spreadsheets/{excel,sheets}/{pull,push}` and `/close/*` enforcing `409 MODEL_VERSION_LOCKED`, `409 PERIOD_LOCKED`, durable `job` `Idempotency-Key` replay/conflict `422`, and chained `audit_log`.

---

## §6 · Adversarial Phase C Audit Test Checklist (32 Verification Vectors)

Phase C reviewers can probe each vector directly against `HEAD` + Postgres/PGLite + Chromium:

| # | Attack / Verification Vector | Expected Proof / Behavior |
|---|---|---|
| 1 | Money float leakage across `/core`, `/shared`, `/server`, `/src` | `scripts/money-ast.mjs` exits 0; zero `Math.abs`, `parseFloat`, `.toFixed` on money |
| 2 | Negative GL Trial Balance unbalanced posting | DB `CONSTRAINT TRIGGER` rejects multi-line entry with non-zero sum (`D3`) |
| 3 | Mutation of committed `gl_line` or `audit_log` row | PostgreSQL trigger aborts `UPDATE`/`DELETE` (`D7`, `P11`) |
| 4 | Budget CSV submitted to `/imports` (`kind: 'budget'`) | Server returns `422 VALIDATION_FAILED`; `gl_line` row count unchanged (`WI-0024`) |
| 5 | Cross-tenant ID tampering (Tenant A actor reads/writes Tenant B IDs) | Every route returns `403 TENANT_FORBIDDEN` (`SEC2`, `WI-0041`) |
| 6 | Forged / expired bearer JWT or cookie | Returns `401 TOKEN_INVALID` / `SESSION_REQUIRED`; prod refuses missing verifier (`SEC1`) |
| 7 | Largest-remainder cent split across 10,000 random prime denominators | `sum(allocated) === pool` exact; zero `0.01` drift (`E4`, `WI-0053A`) |
| 8 | NRF 52/53 fiscal calendar year `2028` Week 53 lookup | Exact alignment to `fixtures/oracles/calendar/` (`E9`) |
| 9 | Re-importing identical vs modified `source_hash` GL batch | Identical re-import idempotent; modified hash flips old batch `replaced` atomically (`D5`) |
| 10 | Negative revenue/EBITDA variance & `0/0` / `x/0` BvA matrix | `0/0 -> "0"`, `x/0 -> "n/m"`, favorability matches account normal balance (`E7`) |
| 11 | Trial balance Drill-to-Source mismatch simulation & stored lineage hops | Drawer catches sum divergence with `#DRILL` error (`U4`) and renders upstream batch SHA-256 breadcrumbs (`LIN1`) |
| 12 | Export tie-out audit (`JSON` == `.xlsx` == `.pdf` == `.pptx`) | Automated OpenXML `<a:t>`, `xlsx` parser, PDF stream check & `'lrp'` multi-year tie-out match exact (`E10`, `U5`) |
| 13 | Cyclic planning driver graph (`A -> B -> A`) | `core/planning` rejects deterministically before persistence (`FC1`) |
| 14 | Workforce / CapEx / Sales plan commit into Rolling Forecast & BvA | Modules compile into `plan_line` via `/core/planning` without separate ledger (`§2.4`) |
| 15 | Stale `expectedVersion` approval or Excel/Sheets push | Returns `409 MODEL_VERSION_LOCKED` without mutating version (`CC1`, `WI-0057A`/`WI-0058A`) |
| 16 | Approval transition or Sheets push on locked period (`hard_closed`) | GL / connector / rectification / Sheets writes rejected `409 PERIOD_LOCKED` unless owner unlock (`CLS3`) |
| 17 | Planted 28-rule control errors (`EXC-001`..`EXC-028`) & pre-commit DQ checks | 100% recall on planted batch, 0 false positives on clean corpus (`WI-0046`), blocking DQ audited (`WI-0056B`) |
| 18 | Multi-entity ASC 830 CTA & Intercompany Elimination | Consolidated BS `A = L + E` imbalance `0.00`, CTA `1400.75`, NCI `4000.00` (`FX1–FX4`) |
| 19 | Prompt injection payload embedded in GL memo / CoA description | Delimiters stripped/neutralized; golden injection suite 100% blocked (`PINJ1–PINJ3`) |
| 20 | Gemini egress attempted when `aiEnabled = false` OR blocked host | `LLM_EGRESS_BLOCKED` before network call; deterministic fallback runs cleanly (`AI1`, `AI6`) |
| 21 | AI response containing fabricated number not in whitelisted facts | `validateCitedOutput` rejects with `AI_UNCITED_NUMERAL` (`AI7`) |
| 22 | Per-company AI hourly rate limit exhaustion (`ai_egress_audit`) | `(limit + 1)` request returns `429 RATE_LIMITED` (`AI8`) |
| 23 | AI `ai_draft` commentary or draft LRP exported to Board Pack | Unapproved drafts excluded; only `approved`/`locked` commentary & LRP appear (`NAR2`) |
| 24 | Raw PII / email / SSN / key inside AI prompt payload | Redacted byte-for-byte before egress with reversible token map verified (`AI2`) |
| 25 | Client bundle size & zero `@google/genai` or API keys in `/src` | Production build <250KB gzip (`140.23 KB` gzip, `Q5`); `secret-scan.mjs` exits 0 (`SEC3`) |
| 26 | Single-`h1`, 7-route invariant (`DEC-015`) & zero pills | Only 7 routes exist; tabs use `?tab=` query strings; 1 `<h1>` per route (`U1`); zero `.rounded-full` (`TASTE1`) |
| 27 | `ar-SA` RTL + `pseudo` locale + `JPY`/`KWD`/`USD` precision | Zero hardcoded UI strings (`LOC1`), `dir="rtl"` clean (`LOC3`), `0/3/2` decimal match (`LOC2`) |
| 28 | Data-only vertical packs (`seed_sql` rejection check) | Executable SQL inside pack manifest rejected with `422` (`P23`, `VERT1`) |
| 29 | `SPEC.md` -> `/docs/user-guide/` & `SCOPE_REGISTER` -> `WORK_PLAN` parity | Both `--check` scripts exit 0; deterministic generation across `58` sections & `163` items (`DOC2`, `DEC-027`) |
| 30 | Banned unverified claim phrases in `README.md` / `SPEC.md` | `readme-claims.mjs` and `generate-docs.mjs` fail on planted claims, exit 0 cleanly (`INT12`) |
| 31 | Work-integrity scanner on planted `TODO` / dead `<button>` / empty `catch` / skip / `console.error` | `work-integrity.mjs` fails non-zero on each violation and exits 0 on repo (`INT2–INT7`) |
| 32 | GitHub Actions CI run logs parity (`npm run verify` + Playwright + Neon parity) | Inspect actual CI logs (not badge) verifying zero skipped gates & `< 60s` runtime (`S2`, `Q1`) |
