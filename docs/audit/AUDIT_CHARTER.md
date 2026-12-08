# OneFP&A — Brutal Forensic Audit Charter & Surface Map (`docs/audit/AUDIT_CHARTER.md`)

> **Audience**: `arena.ai/agent` (or any Senior Security / Financial Systems / Full-Stack Auditor)
> **Objective**: Discover **every possible bug, security flaw, financial math inaccuracy, tenant leak, dead UI wire, silent error, contract violation, Windows 11 desktop defect, and latent production risk** across the entire OneFP&A codebase—fix every issue fixable inside this environment, prove every fix with failing-before/passing-after regression tests, and deliver a zero-fluff, evidence-backed audit report.

---

## 1. Companion Audit Playbooks (Read & Execute ALL 4 in Order)

1. **`docs/audit/AUDIT_CHARTER.md`** *(this file)* — Rules of engagement, full repo inventory, known active drift, severity rubric, and required output format.
2. **`docs/audit/CHECKLIST_CORE_AND_DB.md`** — Financial engine determinism (`/core`, `/shared`), golden oracles, `43` SQL migrations (`86` tables + `5` BI views), `46` repositories, multi-tenant isolation, audit chain, privacy registry, Cloud SQL/Drizzle & Firestore rules.
3. **`docs/audit/CHECKLIST_API_SECURITY_AND_AI.md`** — All `198` Express routes (`server/app.ts`, `server/api/aiSuite.ts`), Auth/JWT/SSO/RBAC/SOX SoD, SSRF/HMAC/CSV-injection/DoS, AI guardrails & prompt injection, `.xlsx`/`.pdf`/`.pptx` export parity, worker pool, and Vercel serverless `/api/index.ts`.
4. **`docs/audit/CHECKLIST_UI_SYNC_AND_DESKTOP.md`** — Locked 7-screen React SPA (`src/`), all `?tab=` views & `44` components, 3-layer Google Drive/Firestore/IndexedDB sync, Google Picker/Sheets, Wave 12 FP&A polish workflows, live Playwright browser testing, Windows 11 `.NET 9` hybrid (`desktop-win/`), and all `53` `EXISTS_UNVERIFIED` work items.

---

## 2. Exact Verified Attack Surface & Inventory

| Layer | Exact Paths | Current Scale / Facts |
|---|---|---|
| **Core Pure Kernel** | `core/{ai,archiving,audit,auth,benchmarks,budget,calendar,chart,close,compliance,consolidation,exceptions,import,integrations,lineage,mapping,marketplace,metrics,modules,money,montecarlo,onboarding,ops,packs,planning,plugins,statements,variance,workflow,workforce}` | **53** pure TS source files; zero I/O, zero `Date.now()`/`Math.random()` nondeterminism, `decimal.js` `ROUND_HALF_UP` only |
| **Shared Schemas** | `shared/*.ts` | **51** Zod/DTO/contract modules (incl. `shared/privacy.ts` 100% column map) |
| **Database & Rules** | `db/migrations/0001`–`0043`, `db/schema.snapshot.json`, `src/db/*`, `firestore.rules` | **43** SQL migrations -> **86** base tables + **5** BI star-schema views (`969` columns); **FROZEN** at 86 tables |
| **Backend Server** | `server/app.ts`, `server/index.ts`, `server/api/aiSuite.ts`, `server/auth/`, `server/billing/`, `server/compute/`, `server/export/`, `server/jobs/`, `server/security/`, `server/workers/`, `server/db/repositories/*.ts`, `api/index.ts` | **198** Express HTTP routes, **46** DB repositories, Vercel serverless adapter, bounded `worker_threads` pool |
| **Frontend SPA** | `src/App.tsx`, `src/pages/*.tsx` (`7` routes), `src/components/*.tsx` (`40` components), `src/services/*.ts` (`7` services), `src/state/*.ts`, `src/api/client.ts`, `public/{manifest.webmanifest,sw.js}` | Locked **7-screen spine** (`DEC-015`): `/sign-in`, `/setup`, `/import`, `/coa-mapper`, `/model-grid`, `/statements`, `/board-pack` |
| **Windows 11 Desktop** | `desktop-win/{OneFPA.Desktop.sln,OneFPA.Host,OneFPA.Compute,OneFPA.Compute.Tests,OneFPA.Host.Tests,OneFPA.ExcelBridge,packaging/*}` | `.NET 9` WebView2 host, DPAPI vault, 128-bit `System.Decimal` accelerator, HKCU Excel sideloader, 4 MSIX PNG assets, `test-windows11-agent.ps1` |
| **Oracles & Packs** | `fixtures/oracles/**`, `fixtures/packs/**`, `fixtures/connectors/**`, `fixtures/corpus/**` | **12** vertical industry packs (`85` SHA-256 checksums), golden oracles across M0–M6 + Wave 10–12 |
| **Governance & Gates** | `scripts/*.{mjs,ts}`, `SESSION_START.md`, `TASKBOARD.md`, `docs/EXECUTOR_LOG.md`, `docs/SESSION_LOG.md`, `docs/WORK_PLAN.{md,csv}`, `docs/reports/QWEN-PROJECT-MASTER-REPORT.md` | `191` WIs (`123` `VERIFIED`, `53` `EXISTS_UNVERIFIED`, `15` `UNMET` Owner/External), `17` verify gates (`<60s`) |

---

## 3. Known Active Watch-Items to Investigate Immediately

1. **Deleted CI Workflow**: `.github/workflows/ci.yml` was recently deleted from the workspace. Verify exact impact on `scripts/repo-layout.test.ts` (`PR5` assertions on lines 88 & 138) and `npm run verify`. Do NOT weaken `repo-layout.test.ts`; flag as a P1 build/CI gate failure and document or restore per authority rules.
2. **53 `EXISTS_UNVERIFIED` Work Items**: M5 (`WI-0079B`–`WI-0088`), M6 (`WI-0089A`–`WI-0094`), Wave 10 (`WI-0095A`–`WI-0098B`), Wave 11 (`WI-0099A`–`WI-0104B`), and Wave 12 (`WI-0105A`–`WI-0108`) have never received final promotion audit. Treat EVERY single one as **guilty until proven innocent by reading the code and running adversarial tests**.
3. **Prior Failure Patterns (`docs/m4-audit-report.md`, `docs/m5-audit-report.md`, `S-028`)**: Watch specifically for recurring defects previously caught in this repo:
   - Hardcoded fallback identities (`'system'`, `'current-user'`, `'test-api-key'`).
   - Silent/swallowed `catch` blocks (`void err;`, returning mock data on failure).
   - UI panels created on disk but never mounted into the 7 spine routes, or buttons wired to no-ops.
   - Missing negative HTTP tests (`401`/`403`/`404`/`409`/`422`) or missing `audit_log` actor UUID checks.
   - Route/path mismatches between TypeScript build output (`server/server/index.js`) and C#/PowerShell packaging scripts.
   - Unverified counts or hallucinated routes in markdown reports.

---

## 4. Non-Negotiable Constitutional Rules (Stop-The-Line)

- **Never weaken tests, gates, or oracles** (`scripts/*`, `fixtures/oracles/**`) to make a failing check pass.
- **Never self-mark WIs `VERIFIED`** (`SC8` Neon-only) or touch `SC7` protected files if operating under Executor role (`scripts/*`, `SESSION_START.md`, `docs/WORK_PLAN.*`, `docs/SCOPE_REGISTER.md`, `fixtures/oracles/**`, `package*.json`, `.github/workflows/*`, `AGENTS/GEMINI/CLAUDE.md`). If a bug exists in a protected file, log a **P0/P1 Escalation** with the exact minimal diff instead of silently breaking `SC7`.
- **Zero banned claim phrases** anywhere in docs or output: never write `"Feature Complete"`, `"Production-Ready"`, `"Coverage: 100%"`, `"v1.0.0-rc*"`, `"SOC 2 Type II Certified"`, or `"End-to-end encryption"`.
- **Zero client financial arithmetic** in `src/` (`money-ast`), **zero `.rounded-full` status pills**, **single `<h1>` per route**, **`tabular-nums`** on all numbers, **zero `any`**, **zero `console.*`** in production code, **zero secrets** in client bundle or logs.
- **Honest environment boundary**: In a Linux sandbox without `.NET 9` SDK or Windows 11, C# code can be statically audited line-by-line and Node-side bridges tested, but NEVER claim `dotnet build`, `dotnet test`, WebView2 rendering, Excel sideloading, or the 15 `OWNER`/`EXTERNAL` gates ran natively.

---

## 5. Brutal Severity Rubric & Evidence Standard

| Severity | Definition | Action Required |
|---|---|---|
| **P0 — Critical / Blocker** | Security/auth bypass, cross-tenant IDOR, financial math/rounding drift, float money leak, SQL injection, XSS/RCE/AST sandbox escape, data loss/audit-chain corruption, server crash, broken boot. | **MUST FIX immediately** + add automated adversarial regression test proving fail-before / pass-after. |
| **P1 — High** | Missing RBAC/SoD/`422`/`409` check, dead UI wire or unmounted panel, silent error swallowing, broken Wave 10–12 feature, failing `npm run verify` / `tsc` / Playwright check, Windows 11 runtime/bundle blocker. | **MUST FIX immediately** + add regression test (or escalate with exact patch if inside `SC7` locked file). |
| **P2 — Medium** | Edge-case bug (JPY scale 0, KWD scale 3, negative/zero totals, huge inputs, timezone/RTL/`375px` layout break, memory/pool leak, race condition, A11y violation, weak/tautological test, doc/receipt drift). | **FIX if clean and localized** + test; otherwise log with exact root cause & remediation patch. |
| **P3 — Low / Latent Risk** | Architectural scaling risk (Postgres vs PGlite, Vercel cold starts, connection saturation, unbounded payloads, dead helper code, minor UX friction). | Fix low-risk cleanups; document all architectural/operational risks in the **Latent Production Risks** section. |

**Mandatory Evidence for EVERY Finding**:
1. Unique ID (`AUD-001`, `AUD-002`, ...) + Severity + Domain (`A`–`G`).
2. Exact `file:line` (and symbol/route/table name).
3. Concrete failure scenario / adversarial input / repro steps.
4. Root cause explanation (why it breaks or can break in production).
5. Exact fix applied (or exact escalation patch if `SC7`-locked / external-only).
6. Regression test name + verbatim pass proof.

---

## 6. Final Verification Command Sequence (Must Run AFTER Final Edit)

```bash
npx tsc --noEmit
npx tsc -p tsconfig.server.json --noEmit
rm -f bun.lock && npm run verify
node scripts/session-contract.mjs
node scripts/generate-work-plan.mjs --check
node scripts/generate-docs.mjs --check
node scripts/secret-scan.mjs
```

Plus live browser verification against `http://127.0.0.1:3000` across all **7 routes** and key interactive tabs (`/sign-in`, `/setup`, `/import`, `/coa-mapper`, `/model-grid`, `/model-grid?tab=planning`, `/model-grid?tab=close`, `/statements`, `/statements?tab=dashboards`, `/statements?tab=ai`, `/board-pack`) confirming **0 console errors**, **0 uncaught page errors**, and **0 unexpected 4xx/5xx network responses**.
