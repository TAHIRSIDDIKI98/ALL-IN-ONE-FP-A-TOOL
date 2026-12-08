# OneFP&A — Master Engineering Status Report for Qwen 4 Max

> **Prepared by**: Gemini 4 (`ROLE=NEON`, Lead Auditor & Architect) · **Session**: `S-028` · **Date**: `2026-12-07`
> **Purpose**: Single 100% factual, unembellished source of truth so **Qwen 4 Max** and the **Project Owner** can audit what is actually built and verified, what failed audit and is currently being fixed, what remains pending for AI Studio vs Windows 11 PC verification, and how closely OneFP&A covers end-to-end multi-industry FP&A workflows.
> **Normative Status Vocabulary**: `VERIFIED` (Neon-audited & test-proven) · `EXISTS_UNVERIFIED` (implemented on disk, awaits Neon audit) · `IN_PROGRESS_PARTIAL` (defective/incomplete, remediation queued) · `NOT_STARTED` (staged with specs/oracles/packets) · `DEFERRED(OWNER/EXTERNAL)` (cannot be completed inside AI sandbox).

---

## 1. Executive Summary & Honest Truth Check

- **What OneFP&A Actually Is Today**: A full-stack TypeScript web + cloud workspace + `.NET 9` Windows 11 hybrid FP&A platform built around a **deterministic integer-backed Decimal accounting engine (`/core`)**, **86 relational PostgreSQL/PGlite tables + 5 BI star-schema views (`db/migrations/0001`–`0043`)**, a **locked 7-screen React SPA spine (`DEC-015`)**, an **Express API + Vercel `/api/index.ts` adapter**, **Cloud SQL + Firestore + Google Drive/Sheets Workspace sync**, and a **C# `.NET 9` Edge WebView2 + OpenXML desktop shell (`desktop-win/`)**.
- **What Happened Prior to `S-028`**: A prior Executor session claimed *"all Wave 11 / Win11 / Polish work is complete and verified green"* and left an inaccurate draft of this report claiming 7 non-existent UI routes and non-existent features (What-If Sliders, Custom KPI Builder). **Gemini 4 Neon (`S-028`) audited the codebase line-by-line, rejected those claims**, demoted `6` defective Wave 11 WIs to `IN_PROGRESS_PARTIAL`, fixed CI/server-build/`npm run verify < 60s` infrastructure, staged **Wave 12 (`DEC-049`: `WI-0105A`–`WI-0108`)** via 4 self-contained `FLASH-*.md` packets, and replaced this report with verified facts only.

---

## 2. Portfolio Status Snapshot (`191` Total WIs across `14` Waves)

> Source of truth: `docs/SCOPE_REGISTER.md` + `docs/EXECUTOR_LOG.md` + `TASKBOARD.md`.

| Cohort | WIs | `VERIFIED` | `EXISTS_UNVERIFIED` | `IN_PROGRESS_PARTIAL` | `NOT_STARTED` | `DEFERRED (OWNER/EXT)` | Truth Notes |
|---|---:|---:|---:|---:|---:|---:|---|
| **M0–M4 (`BASELINE` + `WAVE-0`–`WAVE-6` + Repair `D1–D8`)** | 124 | **118** | 0 | 0 | 0 | 6 | 100% of Agent M0–M4 WIs promoted `VERIFIED` (`S-006`, `S-007`, `S-016`). `6` M3/M4 Owner/External gates remain `UNMET`. |
| **M5 Core & Integrations (`WI-0079A`–`WI-0088`)** | 21 | **5** | 13 | 0 | 0 | 3 | `WI-0079A/80A/81A/85A/87A` verified (`S-022`). Remaining 13 Agent WIs fixed by `S-023` (`M5-A01..A09`), await Neon promotion. |
| **M6 Category Leader (`WI-0089A`–`WI-0094`)** | 15 | 0 | 13 | 0 | 0 | 2 | Migrations `0033`–`0037` + `/core` + routes/UI exist on disk (`S-023`), await Neon audit. `WI-0093-OWN`, `WI-0094-OWN` `UNMET`. |
| **Wave 10 Desktop (`WI-0095A`–`WI-0098B`, `WI-0098-OWN`)** | 9 | 0 | **8** | 0 | 0 | 1 | C# Host/Compute/ExcelBridge on disk (`S-024`); `WI-0098B` entrypoint/CWD/PNG sandbox defects closed by `WI-0106` (`S-029`). `.NET 9` compile/GUI tests await Win11 PC. |
| **Wave 11 Cloud & Workspace (`WI-0099A`–`WI-0104B`)** | 12 | 0 | **12** | 0 | 0 | 0 | Auth/Sync/IDB/Picker/Vercel + `WI-0105A/B` & `WI-0108` remediation/audit on disk (`S-029`), awaiting Neon `S-030` audit promotion. |
| **Wave 12 Remediation, Win11 Kit & Polish (`WI-0105A`–`WI-0108`)** | 7 | 0 | **7** | 0 | 0 | 0 | Executed in `S-029` (`FLASH-W11-FIX`, `FLASH-WIN11-READY`, `FLASH-FPA-POLISH`, `FLASH-AUDIT-CLOSE`): all 7 WIs **`EXISTS_UNVERIFIED`**, awaiting Neon `S-030` audit + Win11 PC agent run. |
| **All-Non-Agent Gates Across Waves** | *(included)* | 0 | 0 | 0 | 0 | **15** | `WI-0057-EXT`, `0058-EXT`, `0059-OWN`, `0065-EXT`, `0069-OWN`, `0075-EXT`, `0076-EXT`, `0077-OWN`, `0078-OWN`, `0080-EXT`, `0087-EXT`, `0088-OWN`, `0093-OWN`, `0094-OWN`, `0098-OWN` + CI `Q-004` Postgres soak. |
| **TOTAL** | **191** | **123** | **53** | **0** | **0** | **15** | *All `176` Agent WIs are either `VERIFIED` (`123`) or `EXISTS_UNVERIFIED` (`53`), awaiting Gemini 4 Neon `S-030` audit; `15` `OWNER`/`EXTERNAL` gates remain `UNMET`.* |

---

## 3. Exact Verified Architecture (No Route or Schema Drift)

### 3.1 Locked 7-Screen UI Spine (`src/App.tsx`, `DEC-015`)
All workflows mount inside these exact **7 routes** (via `?tab=` views & contextual drawers — an 8th top-level route is mechanically banned):
1. **`/sign-in`** (`SignInPage.tsx`) — Firebase Google Auth + incremental Workspace scopes + SSO SAML/OIDC sign-in + sandbox dev verifier.
2. **`/setup`** (`SetupWizardPage.tsx`) — Company/currency/NRF fiscal calendar setup, Dimension RBAC, SSO config, Privacy/DSR erasure portal, Billing/entitlements, API Keys/Webhooks/Flags, BI exports, Residency lock (`EU`/`US`), Desktop Local↔Cloud Sync (`DesktopSyncPanel`), and 3-Layer Google Drive/Firestore/IDB Sync (`CloudDriveSyncPanel`).
3. **`/import`** (`ImportWizardPage.tsx`) — Single `commitImport` GL/Trial Balance ingestion with pre-commit Data Quality (`EXC-*`) & quarantine accounting, Budget CSV import (`BudgetImportPanel` -> AI Document-to-Budget extraction planned in `WI-0107A`), and M2–M5 ERP/Warehouse/HRIS/CRM/Billing connectors (`QBO`, `Xero`, `NetSuite`, `D365`, `SAP S/4HANA`, `Oracle Fusion`, `Snowflake`, `BigQuery`, `Redshift`, `Databricks`, etc.).
4. **`/coa-mapper`** (`CoaMapperPage.tsx`) — Chart of Accounts mapping, merge/remap without losing leading zeros (`'01000'`), 12 Vertical Industry Packs (`CHECKSUMS.json` SHA-256 verified), and Marketplace Add-on/Plugin Registry & Publisher Admin drawers.
5. **`/model-grid`** (`ModelGridPage.tsx`) — Multi-tab operational & close workspace: Live Trial Balance with cold FY paging & Drill-to-Source Lineage Breadcrumbs, Driver Planning + Rolling Forecast + Scenario Comparison (`+ What-If Sensitivity Sliders` queued in `WI-0107B`), Monte Carlo + Tornado (`fc_oracle`), Workforce, Sales Quotas/Commissions, Long-Range Plan (`3–5Yr`), Excel/Google Sheets Add-in + Picker sync (`SpreadsheetAddinPanel`), Plugin VM Runner, Period Close DAG + Exceptions Inbox (`EXC-001..028`), SOX SoD controls, and Collaboration Approvals/Comments.
6. **`/statements`** (`StatementsPage.tsx`) — Multi-tab reporting workspace: P&L (EBITDA +300, natural signs, zero `Math.abs`), Balance Sheet (`A = L + E` plug-free), Indirect Cash Flow, Budget vs Actual (`BvA`) + Dimensional Profitability, Multi-Entity ASC 830 Consolidation & Eliminations (`FX1–5`), CapEx/Depreciation schedules, 13-Week Cash/Treasury (`n/m` inflow guard), M&A Purchase Accounting & Dilution, Dashboards + SaaS Cohort KPIs + Cohort/Partner Benchmarks (`+ Custom KPI Formula Builder` queued in `WI-0107C`), AI Copilot + Document Analysis + Commentary (`AiIntelligencePanel`), and `375px` Mobile Companion Bar.
7. **`/board-pack`** (`BoardPackPage.tsx`) — Executive narrative & deterministic `.xlsx` (live Excel formulas + cached engine values), `.pdf`, and `.pptx` Board Pack exports (UI == XLSX == PDF == PPTX tie-out) + Scheduled Threshold Distributions Drawer.

### 3.2 Core Financial Determinism, Database & Security Guarantees
- **Core Accounting Law**: Pure TypeScript in `/core` (`decimal.js`, `HALF_UP` rounding, largest-remainder `allocate` summing 100% cent-for-cent, zero `double`/`float` arithmetic, AST-gated by `scripts/money-ast.mjs`).
- **Database Parity (`86` Base Tables + `5` BI Star Views)**: PGlite in-sandbox & PostgreSQL/Cloud SQL (`ai-studio-1e22cd72`) parity enforced via `db/migrations/0001`–`0043` and `db/schema.snapshot.json`, with deferred balanced-entry SQL triggers, immutable append-only SHA-256 `audit_log`, composite `(company_id, id)` tenant FKs, and full PII/system data classification in `shared/privacy.ts`.
- **Auth & Secret Hygiene**: Zero secrets in `src/` (`scripts/secret-scan.mjs`), Google OAuth access tokens in JS heap memory only, server-side `GEMINI_API_KEY` only, and Windows desktop `127.0.0.1` loopback + timing-safe 256-bit `X-OneFPA-Desktop-Token` + DPAPI secret encryption.

---

## 4. Known Defects Found in `S-028` Audit & How Wave 12 Fixes Them

1. **Infrastructure Repaired Directly by Neon (`S-028`)**:
   - Added missing `/tsconfig.server.json` (required by `desktop-win/packaging/build-windows-bundle.ps1` and standalone Node builds).
   - Restored `.github/workflows/ci.yml` (`sandbox-gates` + `windows-desktop` jobs) -> unblocked `scripts/repo-layout.test.ts`.
   - Accelerated PGlite bootstrap & `vite.config.ts` / `verify.mjs` so full `npm run verify` runs **`17/17` gates in `55.5s < 60s`**.
2. **Wave 11 Defects Queued for Flash Lite (`docs/packets/FLASH-W11-FIX.md`, `WI-0105A`/`B`)**:
   - `server/api/aiSuite.ts`: Remove `'test-api-key'` and `'Mock AI response'` production fallbacks (`AI6`), wire real `app_user.id` UUID via `server/app.ts` `actorUserId`, enforce tenant checks on `/analyze-document` & `/decisions`, replace flat `0.9` `/search` scoring, and hide `'__sys:%'` rows inside `listAiChatThreads()`.
   - `src/services/cloudSyncService.ts` + `googleDriveSync.ts` + `CloudDriveSyncPanel.tsx`: Remove hardcoded `'users/current-user'`, implement WebCrypto SHA-256 envelope digest fallback, remove silent `void err;` catches, add Drive Pull action, and wire Wave 11 Picker/Sheets & Copilot thread/upload UIs into `SpreadsheetAddinPanel.tsx` & `AiIntelligencePanel.tsx`.
3. **Windows 11 Desktop Defects Closing `WI-0098B` (`docs/packets/FLASH-WIN11-READY.md`, `WI-0106`)**:
   - `OneFPA.Host/Program.cs` & `NodeSidecarSupervisor.cs`: Fix path mismatch (`tsconfig.server.json` emits `server/server/index.js`, whereas host looked for `server/index.js`) and set `WorkingDirectory = AppContext.BaseDirectory`.
   - `build-windows-bundle.ps1`: Copy root `package.json` (`"type": "module"`) into `$portable`.
   - `desktop-win/packaging/Assets/`: Commit the 4 PNG logo assets required by `Package.appxmanifest` (`StoreLogo.png`, `Square150x150Logo.png`, `Square44x44Logo.png`, `Wide310x150Logo.png`).
   - `AllocationParityTests.cs`: Add end-to-end `Program.Handle` tests for `round_half_up` and `summarize_gl_rows`.
   - Ship automated `desktop-win/packaging/test-windows11-agent.ps1` + `desktop-win/WINDOWS11-TEST-PLAYBOOK.md`.
4. **All-in-One FP&A Polish Workflows (`docs/packets/FLASH-FPA-POLISH.md`, `WI-0107A`–`C`)**:
   - `WI-0107A`: AI Document-to-Budget Extract & Review (`POST /api/ai/extract-budget` + `BudgetImportPanel.tsx`), keeping `"AI-drafted — verify before use"` human confirmation gate.
   - `WI-0107B`: Interactive What-If Sensitivity Sliders inside `ModelGridPage.tsx` (`?tab=planning`), computed strictly server-side via `/core/planning#applySensitivityShocks` + `/planning/drivers/preview`.
   - `WI-0107C`: Safe Decimal AST Custom KPI Formula Builder inside `core/metrics/index.ts` & `DashboardsPanel.tsx` (`?tab=dashboards`), persisted in `#86 ai_chat_thread` (`__sys:custom_kpis`, keeping `86` SQL tables fixed).
   - Golden parity vectors locked in `fixtures/oracles/wave12/fpa_polish_oracle.json`.

---

## 5. Honest Assessment: "All-in-One FP&A for All Industries"

| Capability Area | Current Coverage | Limitations / Real-World Dependencies |
|---|---|---|
| **Core GL, Multi-Period Close, Reversals & Audit Trail** | Strong (`/core/statements`, `0001`–`0016` triggers, NRF 4-5-4/13x4/fiscal calendars, SOX SoD, `EXC-*` inbox) | Live ERP OAuth production credentials & customer onboarding (`WI-0059-OWN`). |
| **3-Statement Articulation, Consolidation & FX (ASC 830)** | Strong (P&L, BS `A=L+E`, Indirect Cash Flow, CTA/NCI, IC eliminations, LRP 3–5Yr) | Multi-entity live beta sign-off (`FX1–5`, `WI-0059-OWN`). |
| **Operating Models (Workforce, CapEx, 13-Wk Cash, Sales, SaaS, Profitability, M&A)** | Strong (`core/modules/*` all compile onto single `computeDriverPlan` / GL engine) | Requires industry-specific setup mapping; Polish workflows (`WI-0107A`–`C`) queued in Wave 12. |
| **Vertical Industry Coverage (12 Packs)** | SaaS, Manufacturing, Retail, Healthcare, Fintech, E-Commerce, Logistics, Hospitality, Construction, Prof Services, Energy, Nonprofit (`CHECKSUMS.json`) | Commercial licensed benchmark feeds require partner contracts (`WI-0093-OWN`). |
| **Spreadsheet Native Workflow (Excel & Google Sheets)** | Two-way sync API + Office.js manifest + live `.xlsx` formulas (`Model Formulas`) + Google Picker/Sheets client | Commercial AppSource/Workspace marketplace listings (`WI-0057-EXT`, `WI-0058-EXT`) remain `UNMET`. |
| **AI Intelligence & Guardrails** | Grounded Copilot, anomaly/variance framing, NLQ, prompt-injection tests (`PINJ1–3`), AI doc-to-budget planned (`WI-0107A`) | Live `GEMINI_API_KEY` quality benchmarked only with key present; `WI-0105A` removes test fallbacks. |
| **Windows 11 Offline Desktop (`desktop-win/`)** | Full `.NET 9` Host, OpenXML streaming & decimal accelerator sources | `.NET 9` compile & WebView2 E2E only executable on Windows runner (`WI-0106` harness) + EV signing (`WI-0098-OWN`). |

---

## 6. Execution Environment Split: AI Studio Linux vs Windows 11 PC

1. **What CAN Be 100% Completed & Proven Inside AI Studio (Linux Sandbox)**:
   - All Wave 12 code, TypeScript typechecking (`tsc --noEmit` & `tsc -p tsconfig.server.json`), all PGlite + React + `/core` Vitest suites, bundle `< 250 KB`, secret/license/AST/work-integrity scans (`17/17` `< 60s`), `session-contract`, C# source files, MSIX PNG assets, and `test-windows11-agent.ps1` script creation.
2. **What Requires Windows 11 PC Verification Agent (`desktop-win/WINDOWS11-TEST-PLAYBOOK.md`)**:
   - Compiling `OneFPA.Desktop.sln` with `.NET 9 SDK`, running xUnit `dotnet test`, running live `OneFPA.Compute.exe` against `dotnetBridge.test.ts`, spawning bundled `server/server/index.js` + `OneFPA.Host.exe` WebView2 on Windows 11, HKCU Excel add-in sideload smoke, and `MakeAppx.exe` MSIX creation.
   - **Action after Wave 12**: Run `powershell -ExecutionPolicy Bypass -File desktop-win\packaging\test-windows11-agent.ps1` on the Windows 11 PC and bring back the generated `$env:TEMP\win11-verification-report.md` for Neon audit!
3. **What Requires Owner / Third-Party Commercial Action (`15` Unmet Gates + CI Neon Soak `Q-004`)**:
   - Microsoft AppSource (`WI-0057-EXT`), Google Workspace Marketplace (`WI-0058-EXT`), SAP/Oracle partner certs (`WI-0080-EXT`), SSO IdP live cert (`WI-0065-EXT`), SOC 2 (`WI-0075-EXT`), Pen-Test (`WI-0076-EXT`), App Stores (`WI-0087-EXT`), Authenticode EV cert (`WI-0098-OWN`), PITR drill (`WI-0077-OWN`), live Stripe/Legal/M3–M6 sign-offs (`WI-0059-OWN`, `0069-OWN`, `0078-OWN`, `0088-OWN`, `0093-OWN`, `0094-OWN`), and CI Postgres `DATABASE_URL` run.

---

## 7. Latest Verified Sandbox Receipts (`S-029`, Post-Wave 12 Execution)

- `npx tsc --noEmit && npx tsc -p tsconfig.server.json --noEmit`: **PASS (`0` errors across client, shared, core, and strict server ESM build)**
- `rm -f bun.lock && npm run verify:fast`: **PASS (`15/15` fast checks green in `14506ms`)**
- `rm -f bun.lock && npm run verify`: **PASS (`17/17` gates green in `53973ms < 60000ms`, `86` base tables + `5` BI views, `0` secrets)**
- `node scripts/session-contract.mjs`: **PASS (`SC1–SC8` green)**
- `node scripts/generate-work-plan.mjs --check`: **PASS (`191` items, `60` gates, `14` waves)**
- `node scripts/generate-docs.mjs --check`: **PASS (`112` SPEC sections synced)**
- **Wave 10–12 Targeted Suites (`S-029`)**: `core/ops/workspaceSync.test.ts` (`3/3`), `core/metrics/metrics.test.ts` (`6/6`), `core/planning/planning.test.ts` (`9/9`), `server/wave11.test.ts` (`9/9`), `src/wave11.test.tsx` (`10/10`), `src/planning.test.tsx` (`36/36`), `server/compute/dotnetBridge.test.ts` (`6/6`), `server/compute/desktopOracle.test.ts` (`5/5`), `server/desktop.test.ts` (`5/5`) -> **`89/89` passed across `9` files**.
- **Audit Status**: Wave 12 (`WI-0105A`–`WI-0108`) completed on disk in `S-029` and marked **`EXISTS_UNVERIFIED`**, awaiting **Gemini 4 Neon `S-030` audit** to promote M5/M6/Wave 10/Wave 11/Wave 12 `EXISTS_UNVERIFIED` WIs to `VERIFIED`, plus the external **Windows 11 PC agent run** (`desktop-win/packaging/test-windows11-agent.ps1`).

