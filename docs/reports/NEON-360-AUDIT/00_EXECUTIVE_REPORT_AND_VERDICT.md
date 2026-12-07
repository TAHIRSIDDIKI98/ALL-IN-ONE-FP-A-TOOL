# OneFP&A — Complete 360-Degree Independent Forensic Audit Report & Executive Verdict

- **Audit Lead**: Principal Systems Architect & Security/Financial Auditor (`ROLE=NEON`, Independent Audit from Scratch)
- **Workspace Snapshot**: `/app/applet` (`SESSION_START.md` `STATE-HASH=c8be3283b8445a8fc0a799e2f68c4914ec48a42a10b013a97ae6dedb180c7d56`; schema `0001`–`0038`, `83` tables / `944` columns; `172` scoped Work Items)
- **Prior Audit Cross-Checked**: `ARENA.AI/AGENT` (`docs/reports/ARENA-FULL-AUDIT/`, `AUD-001`–`AUD-040`) — every prior claim independently verified or refuted alongside deep live dynamic & static audits across domains Arena never executed.
- **Strictly Read-Only Audit Scope**: Zero edits made to `core/`, `server/`, `src/`, `shared/`, `db/`, `desktop-win/`, `e2e/`, or `SC7`-locked governance files (`scripts/*`, `SESSION_START.md`, `docs/WORK_PLAN.*`, `docs/SCOPE_REGISTER.md`, `fixtures/oracles/**`, `package*.json`, `.github/workflows/*`, `AGENTS/GEMINI/CLAUDE.md`).

---

## 1. Executive Release Verdict

> ### **VERDICT: `NOT PRODUCTION-READY` / `RELEASE BLOCKED (NO-GO)`**
> Both the Web SaaS platform (`M0`–`M6`) and the Windows 11 Offline-First Desktop Edition (`Wave 10` `.NET 9`) are **blocked from production deployment, customer financial data ingestion, and automated package distribution**.

Passing `core-purity`, `money-ast`, `tautology`, `fabrication`, `schema-parity` (PGlite), and the `144.63 KB` gzip initial bundle budget masks **severe, live-exploitable defects** in database transaction isolation, write-path RBAC, privacy/GDPR erasure, SSRF/webhook authentication, React hook execution order, Windows MSIX bundle assembly, and native C# OpenXML streaming.

### Independent Headline Scorecard (Net-New vs Prior Audit)

| Dimension | Live / Static Evidence | Finding / Metric Count |
|---|---|---|
| **Full Vitest Run (`npx vitest run`)** | Executed live (`72` files / `527` tests) | **524 passed / 3 failed** (`LIC2` license sync, root `bun.lock`, missing `.github/workflows/ci.yml`) |
| **TypeScript & Vite Production Build** | Executed live (`npm run typecheck && npm run build`) | **PASS** — initial JS gzip **144.63 KB / 250.00 KB** (`gate:bundle-size` PASS) |
| **Repo Governance & Parity Gates** | Executed live (`npm run verify:full` + `plan:check`) | **14/15 PASS**, **1 FAIL** (`gate:licenses` `LIC2`: `THIRD_PARTY_LICENSES.md` drifted); PGlite `83` tables / `944` cols (`Neon` remote leg skipped) |
| **Production Dependency Audit (`--omit=dev`)** | Executed live (`npm audit --omit=dev --json`) | **21 advisories** (`7` high, `14` moderate, `0` critical) incl. direct `zod <4.6.6`, `pptxgenjs`, `firebase`, `exceljs`, `firebase-admin` |
| **Total Verified Audit Findings (`NEON-001`–`NEON-056`)** | `22` Live Dynamic PoCs/Tests + `34` Static Proofs | **56 findings**: **6 Critical**, **17 High**, **28 Moderate**, **5 Low** (plus 1 Refuted Arena sub-claim & 1 Scope Qualification) |
| **Arena `AUD-001`–`AUD-040` Independent Verdict** | Verified 100% from disk & live HTTP/DB runs | **28 Confirmed**, **8 Confirmed & Upgraded** (including 1 HTTP 500 crash & live PoCs), **4 Partially Confirmed / Contextualized** |
| **Net-New Blind Spots Missed by Arena** | Discovered via live HTTP, DB race, React, & `.NET 9` review | **16 Net-New Findings** (`5 Critical`, `6 High`, `4 Moderate`, `1 Low`) — see `02_ARENA_RECONCILIATION_MATRIX.md` |

---

## 2. Critical P0 Release Blockers (Summary)

1. **`NEON-001` [Critical — Live DB PoC Proven] Single-Connection Transaction Hijacking (`server/db/client.ts:49-85, 153`)**:
   `withTransactions` issues raw `BEGIN`/`COMMIT`/`ROLLBACK` on the single-connection pool (`max: 1`) without an async mutex/queue. Two concurrent `db.transaction()` calls interleave SQL statements on the same PostgreSQL session; TX2's `ROLLBACK` aborts TX1's SQL transaction mid-flight, causing TX1's subsequent writes (`appendAuditLog`, ledger rows) to **auto-commit outside atomicity** while TX1 resolves `"committed"`.
2. **`NEON-002` [Critical — Live HTTP PoC Proven] Missing Role Checks on Core Write Endpoints (`server/app.ts`)**:
   A `viewer` membership only triggers `requireCompanyActor` (membership check, zero role gate) on core ledger/COA/planning/consolidation writes. Live HTTP testing proved a **`viewer` receives `201 Created`** committing real GL journal lines via `POST /api/companies/:id/import/commit` and creating entities via `POST /api/companies/:id/consolidation/entities`, and reaches domain validation (`422`) on `chart/import`, `budget/import`, and `planning/drivers/commit`.
3. **`NEON-003` [Critical — Live HTTP PoC Proven] Every GDPR `erase` DSR Request Crashes `500 INTERNAL_ERROR` (`server/db/repositories/dsr.ts:133`)**:
   `executeDsrRequest` executes `digest(lower(u.email), 'sha256')` requiring Postgres `pgcrypto`, which is not installed in PGlite or any migration (`0001`–`0038`). Combined with `AUD-016` (plaintext `subjectEmail` leaked in `resultSummaryJson` + `audit_log`), `AUD-017` (`recordsExported: 12` hardcoded mock fulfillment), and `AUD-040` (`userRes.rows[0]` single-user truncation), the DSR privacy subsystem is both broken at runtime and non-compliant.
4. **`NEON-004` [Critical — Static Trace] Conditional React Hooks Order Violation Crashes `/board-pack` (`src/pages/BoardPackPage.tsx:99-170`)**:
   `const [showDistributionsDrawer, setShowDistributionsDrawer] = useState(false)` executes at line 169 **after 5 conditional `return` statements** (lines 99–159). Transitioning from `loading` or `empty` to `populated` crashes React with a Rules-of-Hooks count mismatch.
5. **`NEON-005` [Critical — Static Trace] Windows Packager Deletes Compiled Binaries Before Copying Them (`desktop-win/packaging/build-windows-bundle.ps1:48-80`)**:
   Lines 48–51 publish `OneFPA.Host` and `OneFPA.Compute` into `$staging\bin-host` and `$staging\bin-compute`; **line 60 deletes `$staging` (`Remove-Item $staging -Recurse -Force`)**; line 62 then fails attempting to copy `$staging\bin-host\*`. The bundle also omits `node_modules/`, `db/migrations/`, `Assets\*.png` required by `Package.appxmanifest`, `SHASUMS256` verification of Node.js, and `ONEFPA_DOTNET_BRIDGE` env wiring.
6. **`NEON-006` [Critical / High — Static Trace] C# `GlStreamReader.cs` Fails Its Own `GlStreamingTests.cs` & Materializes Full DOM (`desktop-win/OneFPA.Compute/GlStreamReader.cs:72, 140-203`)**:
   Instead of `OpenXmlReader.Create` SAX streaming, `GlStreamReader` materializes `Descendants<Row>()` into RAM. Worse, `WriteSummaryWorkbook` writes strings using `CellValues.InlineString` with 6 summary rows above the GL table, whereas `ReadCellValue` **only handles `CellValues.SharedString` and `cell.CellValue?.Text` (`InlineString` is ignored -> returns `""`)**, causing `GlStreamingTests.StreamedGl_KeepsLeadingZeros_AndBalances()` to fail immediately when compiled under `.NET 9`.

---

## 3. Domain Readiness & Governance Honesty Matrix

| Domain / Track | Sandbox Status | Honest Readiness Verdict | Key Blockers |
|---|---|---|---|
| **Financial Engine (`core/` SPINE–LRP)** | Verified live (except `ma.ts` & 3dp import) | **CONDITIONAL (Fixes Needed)** | KWD 3dp `locale: 'unknown'` quarantine + cents collision (`NEON-007`), CSV `entryRef` cross-date grouping (`AUD-007`), consolidation multi-parent / history overwrite / equity revenue inflation (`AUD-034..036`), M&A `safePrincipal="0"` div-by-zero & cap math (`NEON-008`) |
| **PostgreSQL Persistence & Concurrency (`server/db/`)** | Live PGlite races proven | **BLOCKED** | Single-connection `withTransactions` mutex missing (`NEON-001`), audit chain fork (`AUD-010`), missing DB hard-close GL trigger (`AUD-011`), unbounded SQL `ORDER BY` queries (`AUD-033` + 25 repo methods) |
| **AuthN / AuthZ / Privacy / Integrations (`server/`)** | Live HTTP PoCs proven | **BLOCKED** | Viewer write bypass (`NEON-002`), dead `dimension_access_policy` CRUD (`NEON-009`), GDPR `erase` 500 + fake export (`NEON-003`), webhook SSRF & spoofed ping (`NEON-010`, `AUD-014`), Slack replay & hardcoded secrets (`AUD-013`, `NEON-011`), Stripe `500` UUID FK + fail-open (`AUD-023`, `AUD-024`), unauthenticated sandbox token (`AUD-025`), API scope bypass (`AUD-018`), Plugin VM `toString` `500` & unguarded routes (`NEON-012`), `k<5` benchmark bypass (`AUD-026`) |
| **M5 & M6 Parity (`WI-0079A`–`WI-0094`)** | Code present, `EXISTS_UNVERIFIED` | **BLOCKED FOR `VERIFIED`** | Unkeyed Marketplace SHA-256 impersonating Ed25519 (`NEON-013`), M&A div-by-zero (`NEON-008`), Plugin VM prototype crash (`NEON-012`), `BI` star-schema oracle unused in tests (`AUD-008`), metadata-only `/desktop/sync/{push,pull}` checkpointing |
| **Windows 11 Desktop `.NET 9` (`desktop-win/`)** | Uncompiled (`no dotnet SDK` in Linux container) | **BLOCKED** | Packager deletes binaries (`NEON-005`), `GlStreamReader` breaks its own test (`NEON-006`), `ExcelSideloader` `&&` http/https URL bypass (`NEON-014`), `WI-0098B` native `roundHalfUp`/`summarizeGlRows` missing, backup `auditEntryCount` bug (`AUD-029`) |
| **UI, Accessibility & Governance (`src/`, `docs/`)** | Verified via static TSX, Vitest, Vite build | **BLOCKED** | `/board-pack` hook crash (`NEON-004`), hardcoded `isOwner={true}` & `currentUserId={company.id}` (`NEON-015`), non-modal `DistributionsDrawer` (`AUD-031`), unassociated labels across 7 forms (`AUD-027+`), custom tabs missing arrow/controls (`AUD-032`), mobile companion theater on web (`NEON-016`), CSV/XLSX formula injection (`NEON-017`), 34-WI ledger drift (`AUD-004`) |

---

## 4. Environment Constraints & `OWNER`/`EXTERNAL` Gates Status

1. **Unavailable External Runtimes in This Sandbox**:
   - `.NET 9` SDK & Windows 11 / WinUI / WebView2 / Excel COM: Not installed in Linux container. All C# defects (`NEON-005`, `NEON-006`, `NEON-014`, `NEON-046..049`) are statically proven at exact `file:line`; runtime execution remains gated on `WI-0098-OWN` (`windows-latest` runner).
   - Remote Neon PostgreSQL (`DATABASE_URL`): Not configured (`gate:schema-parity` validates PGlite only; Neon parity leg skipped).
   - Headless Chromium / Playwright E2E: No browser binary installed in container (`which chromium` empty).
   - No `.git` metadata directory in container checkout: Git commit-trail checks inside `scripts/work-integrity.mjs` skipped automatically; root `bun.lock` and absent `.github/workflows/ci.yml` trigger 2 `repo-layout.test.ts` failures.
2. **All `15` `OWNER`/`EXTERNAL` Gates Remain Honestly `UNMET`**:
   `WI-0057-EXT`, `WI-0058-EXT`, `WI-0059-OWN`, `WI-0065-EXT`, `WI-0069-OWN`, `WI-0075-EXT`, `WI-0076-EXT`, `WI-0077-OWN`, `WI-0078-OWN`, `WI-0080-EXT`, `WI-0087-EXT`, `WI-0088-OWN`, `WI-0093-OWN`, `WI-0094-OWN`, `WI-0098-OWN`.

---

## 5. Companion Audit Artifacts (`docs/reports/NEON-360-AUDIT/`)

- [`01_VERIFIED_FINDINGS_REGISTER.md`](./01_VERIFIED_FINDINGS_REGISTER.md) — Complete register (`NEON-001`–`NEON-056`) with verification mode, exact `file:line`, reproduction proof, root cause, and acceptance test criteria.
- [`02_ARENA_RECONCILIATION_MATRIX.md`](./02_ARENA_RECONCILIATION_MATRIX.md) — Line-by-line adjudication of all 40 `AUD-001`–`AUD-040` claims + full inventory of net-new blind spots missed by `ARENA.AI/AGENT`.
- [`03_SECURITY_THREAT_MODEL_AND_POCS.md`](./03_SECURITY_THREAT_MODEL_AND_POCS.md) — Full-stack STRIDE security & privacy threat model, live HTTP/DB exploit transcripts, working controls, and `npm audit` 21-advisory remediation disposition.
- [`04_REMEDIATION_ROADMAP_AND_FIX_PACKETS.md`](./04_REMEDIATION_ROADMAP_AND_FIX_PACKETS.md) — Sequenced, zero-ambiguity **Fix Packets (`FIX-01`–`FIX-12`)** + `SC7` Owner-Gate Handoff crafted directly for deterministic execution by **Gemini 3.5 Flash Lite**.
