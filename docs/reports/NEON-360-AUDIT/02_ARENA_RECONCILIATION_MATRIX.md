# OneFP&A — Arena.ai Reconciliation Matrix (`AUD-001`–`AUD-040`) & Blind-Spot Inventory

This document independently adjudicates every single claim in `docs/reports/ARENA-FULL-AUDIT/FINDINGS_REGISTER.md` (`AUD-001`–`AUD-040`), distinguishing **static source assertions made by Arena** from **live execution & adversarial testing conducted in this audit**, and catalogs all **16 Net-New Blind Spots** that Arena missed.

---

## 1. Summary of Reconciliation

- **Total Arena Findings Examined**: **40** (`AUD-001`–`AUD-040`)
- **Confirmed (100% Validated)**: **28**
- **Confirmed & Upgraded (More Severe or Live Runtime Failure/Exploit Proven)**: **8** (`AUD-006`, `AUD-013`, `AUD-014`, `AUD-016`, `AUD-017`, `AUD-018`, `AUD-029`, `AUD-040`)
- **Partially Confirmed / Contextualized**: **4** (`AUD-002`, `AUD-003`, `AUD-009`, `AUD-025`)
- **Completely Refuted / False Positives**: **0** (Arena's static reads were conservative and accurate; its blind spots were failing to execute the live runtime, Windows `.NET 9` code, React hook execution, and write-path RBAC).
- **Net-New Findings Uncovered Beyond Arena**: **16** (`5 Critical`, `6 High`, `4 Moderate`, `1 Low`).

---

## 2. Complete Adjudication Table (`AUD-001`–`AUD-040`)

| Arena ID | Arena Verdict / Severity | Independent Verification Mode | Independent Verdict | Mapped ID(s) & Key Evidence / Delta |
|---|---|---|---|---|
| `AUD-001` | High (SSO blank secret) | `STATIC_EXACT` | **Confirmed** (Downgraded to **Moderate** operationally since verifier is synthetic) | `NEON-027` — `SsoConfigPanel.tsx:79` sends `'placeholder-secret'`; `sso.ts:77` overwrites `secret_hash`. |
| `AUD-002` | Moderate (missing `ci.yml`) | `LIVE_TOOL` (`vitest`) | **Partially Confirmed** | `NEON-044` — Live Vitest confirms `scripts/repo-layout.test.ts:117` fails on missing `.github/workflows/ci.yml`, PLUS line `63` fails on stray root `bun.lock` missed by Arena. |
| `AUD-003` | High (npm audit: 22) | `LIVE_TOOL` (`npm audit --omit=dev`) | **Partially Confirmed** | `NEON-023` — Current `HEAD` has **21** prod advisories (`7` high, `14` mod, `0` critical) vs Arena's `22` (`8` high); exact direct offenders confirmed (`zod`, `pptxgenjs`, `firebase`, `exceljs`, `firebase-admin`). |
| `AUD-004` | Moderate (34 WI status drift) | `LIVE_TOOL` (`plan:check` + file inspect) | **Confirmed** | `NEON-041` — `WORK_PLAN.csv` & `SCOPE_REGISTER.md` still lag `TASKBOARD.md`/`EXECUTOR_LOG.md` by `34` M5/M6/Desktop rows while `plan:check` stays green (`172` items). |
| `AUD-005` | Moderate (absent `ParityOracleTests.cs`) | `STATIC_EXACT` (`list_dir` + `grep`) | **Confirmed** | `NEON-045` — `AllocationParityTests.cs` & `GlStreamingTests.cs` exist; `ParityOracleTests.cs` does not; `decimalRoundingVectors` missing from C# suite. |
| `AUD-006` | High (import dup `serialize(..., 2)`) | **`LIVE_DB_POC`** | **Confirmed & Upgraded** (`NEON-007` **High**) | `NEON-007` — Live PoC uncovered an additional linked failure: `import.ts:346` hardcodes `locale: 'unknown'`, rejecting unformatted KWD 3dp (`10.001`) upfront with `AMBIGUOUS_SINGLE_SEPARATOR_3DP`, while formatted (`1,000.001` vs `1,000.002`) collides as Arena warned. |
| `AUD-007` | High (balance groups by `entryRef` only) | **`LIVE_DB_POC`** | **Confirmed** | `NEON-016` — Live PoC confirmed cross-date `Dr`/`Cr` rows sharing `entryRef` offset and post cleanly across separate fiscal months. |
| `AUD-008` | Moderate (BI oracle unused in tests) | `STATIC_EXACT` (`grep`) | **Confirmed** | `NEON-039` — Zero hits for `star_schema_expected` across all test files. |
| `AUD-009` | Moderate (18 oracle provenance gaps) | `STATIC_EXACT` | **Partially Confirmed** | `NEON-040` — Confirmed 18 candidates lack both manifest hash & complete embedded derivation/approval; checksums of the 4 existing manifests remain valid. |
| `AUD-010` | High (audit hash-chain fork race) | `STATIC_EXACT` | **Confirmed** | `NEON-017` — Confirmed no `pg_advisory_xact_lock` in `server/audit/index.ts:39-75` & no `UNIQUE (company_id, prev_hash)` in `0001`. Masked locally by `max: 1` serialization bugs (`NEON-001`), dangerous in multi-connection Neon Postgres. |
| `AUD-011` | High (import vs hard-close TOCTOU) | `STATIC_EXACT` | **Confirmed** | `NEON-018` — Confirmed no `FOR UPDATE` row lock coordination and zero DB trigger preventing GL writes into `hard_closed` periods. |
| `AUD-012` | Low (stale oracle README paths) | `STATIC_EXACT` | **Confirmed** | `NEON-052` — Confirmed stale Rust/Tauri paths in `calendar`, `coa`, `statements` oracle READMEs. |
| `AUD-013` | High (Slack/Teams fallback secrets) | **`LIVE_HTTP_POC`** | **Confirmed & Upgraded** (`NEON-011` **High**) | `NEON-011` — Live HTTP PoC proved default secret allows unauthenticated request forging PLUS **Slack accepts year-2001 replay timestamps (`1000000000`)** (timestamp freshness bypass Arena suspected but never proved). |
| `AUD-014` | Moderate (fake `delivered` webhook ping) | **`LIVE_HTTP_POC`** | **Confirmed & Upgraded** (`NEON-010` **High**) | `NEON-010` — Live HTTP proved `/ping` spoofs `delivered` using `secretHash`, AND **`POST /developer/webhooks` accepts `http://169.254.169.254/latest/meta-data/` (`201 Created`)** (SSRF surface Arena missed). |
| `AUD-015` | Moderate (reserialized JSON HMAC) | `STATIC_EXACT` | **Confirmed** | `NEON-011` — Both Slack & Stripe re-serialize `JSON.stringify(req.body)` instead of verifying raw request bytes. |
| `AUD-016` | Moderate (DSR plaintext email) | **`LIVE_HTTP_POC`** | **Confirmed & Upgraded** (`NEON-003` **Critical**) | Live HTTP confirmed plaintext `subjectEmail` persisted & returned in `resultSummaryJson` + `audit_log`. |
| `AUD-017` | High (`recordsExported: 12` mock DSR) | **`LIVE_HTTP_POC`** | **Confirmed & Upgraded** (`NEON-003` **Critical**) | Live HTTP confirmed `access` / `portability` / `rectification` return fake `recordsExported: 12` immediately as `completed`. |
| `AUD-018` | Moderate (`/v1` API scope bypass) | **`LIVE_HTTP_POC`** | **Confirmed & Upgraded** (**High** `NEON-020`) | Live HTTP proved a **`read:flags`-only key gets `200 OK`** on `/v1/trial-balance`, `/v1/statements`, and `/v1/webhooks` (upgraded from Moderate -> High). |
| `AUD-019` | Moderate (AI hourly quota TOCTOU) | `STATIC_EXACT` | **Confirmed** | `NEON-026` — Confirmed count-before-insert without lock/reservation in `ai.ts`. |
| `AUD-020` | Moderate (Stripe default `whsec_test_secret`) | **`LIVE_HTTP_POC`** | **Confirmed** | `NEON-021` — Live HTTP reached Stripe handler with `whsec_test_secret`, confirming secret fallback before hitting `AUD-023` crash. |
| `AUD-021` | Moderate (AI misses `ofpa_live_` keys) | **`LIVE_DB_POC`** | **Confirmed** | `NEON-025` — Confirmed `redactSecrets` regex leaves `ofpa_live_<64 hex>` unredacted. |
| `AUD-022` | Moderate (Stripe no event dedup/order) | `STATIC_EXACT` | **Confirmed** | `NEON-021` — No `event.id` persistence or `event.created` monotonic check. |
| `AUD-023` | High (Stripe invalid UUID actor) | **`LIVE_HTTP_POC`** | **Confirmed** | `NEON-021` — **Live HTTP confirmed `500 INTERNAL_ERROR`** on valid signed Stripe webhook due to `'system-stripe-webhook'` violating `audit_log.actor_id` UUID FK. |
| `AUD-024` | Moderate (Stripe fail-open status) | `STATIC_EXACT` | **Confirmed** | `NEON-021` — `server/app.ts:4311` defaults `unpaid`/`incomplete`/unknown to `'active'` and tier `'growth'`. |
| `AUD-025` | High (public non-prod sandbox auth) | `STATIC_EXACT` | **Partially Confirmed** | `NEON-022` — Confirmed route & `0.0.0.0` bind; note local AI Studio/desktop dev depends on sandbox token when Firebase absent, so must gate behind `ALLOW_SANDBOX_AUTH` / loopback bind rather than removing local dev flow. |
| `AUD-026` | Moderate (`minCohortSize` k<5 bypass) | **`LIVE_HTTP_POC`** | **Confirmed** | `NEON-024` — Live HTTP proved caller passing `minCohortSize: 1` publishes cohort metrics directly from `n=1` sample. |
| `AUD-027` | Moderate (unassociated form labels) | `STATIC_EXACT` | **Confirmed** (Broader Scope) | `NEON-028` — Confirmed all 3 Arena sites PLUS 4 more (`SsoConfigPanel`, `SoxControlsPanel`, `DimensionRbacPanel`, `ResidencyPanel`). |
| `AUD-028` | Moderate (`MASTER_PROMPT.md` M3 banner) | `STATIC_EXACT` | **Confirmed** | `NEON-042` — `MASTER_PROMPT.md:35` literally states `M3 xP&A + INTELLIGENCE`. |
| `AUD-029` | Moderate (backup `auditEntryCount`) | **`LIVE_HTTP_POC`** | **Confirmed & Upgraded** (`NEON-038`) | Live HTTP proved `POST /desktop/backup` returns **`auditEntryCount: 1`** when **9** audit entries exist. |
| `AUD-030` | Moderate (OpenAPI path-only contract) | `STATIC_EXACT` | **Confirmed** | `NEON-043` — Confirmed `docs/openapi/v1.json` has zero `parameters`, response `schema`, error responses, or required scopes. |
| `AUD-031` | Moderate (DistributionsDrawer dialog/a11y) | `STATIC_EXACT` | **Confirmed** | `NEON-029` — Zero `role="dialog"`, `aria-modal`, Escape close, or focus management. |
| `AUD-032` | Moderate (custom tab ARIA pattern) | `STATIC_EXACT` | **Confirmed** | `NEON-030` — Confirmed missing arrow navigation, roving `tabIndex`, `aria-controls` on Model Grid, Statements, Spreadsheet Add-in. |
| `AUD-033` | Moderate (unbounded BI exports) | `STATIC_EXACT` | **Confirmed** (Broader Scope) | `NEON-031` — Confirmed BI exports + **25+ other repository `ORDER BY` queries** lack SQL `LIMIT`/pagination. |
| `AUD-034` | Moderate (multi-parent collapse) | `STATIC_EXACT` | **Confirmed** | `NEON-032` — Ownership schema & API accept multi-parent links while consolidation discards all but first parent. |
| `AUD-035` | Moderate (ownership overwrite) | `STATIC_EXACT` | **Confirmed** | `NEON-033` — Upsert mutates `effective_from`, causing pre-date historical reruns to default child to `100%`. |
| `AUD-036` | Moderate (equity pickup -> `4850` revenue) | `STATIC_EXACT` | **Confirmed** | `NEON-034` — Confirmed `core/consolidation/index.ts:617-640` inflates `groupTotalRevenue`. |
| `AUD-037` | Moderate (exception scan swallows BvA error) | `STATIC_EXACT` | **Confirmed** | `NEON-035` — `exceptions.ts:543-573` returns `[]` and marks `EXC-017`/`EXC-018` evaluated. |
| `AUD-038` | Moderate (dispatch/alert missing notifications) | `STATIC_EXACT` | **Confirmed** | `NEON-036` — Confirmed fake `completed` job + hardcoded `'2026-P01'` + zero notification rows written. |
| `AUD-039` | Moderate (alert eval counts skipped rules) | `STATIC_EXACT` | **Confirmed** | `NEON-037` — Confirmed `evaluatedCount: rulesRes.rows.length` ignores skipped metrics. |
| `AUD-040` | Moderate (DSR erase only mutates `rows[0]`) | **`LIVE_HTTP_POC`** | **Confirmed & Upgraded** (`NEON-003` **Critical**) | `dsr.ts:133` both crashes with `500` AND restricts loop to `rows[0]`. |

---

## 3. Complete Inventory of Net-New Blind Spots Missed by `ARENA.AI/AGENT` (`16` Findings)

Arena never ran the live server, never tested database transactions under concurrency, skipped shared uncommitted / Wave 10 Desktop `.NET 9` code, skipped React hook rules/RBAC prop wiring, and missed 6 high-impact M6 & security flaws:

1. **`NEON-001` [Critical — Live DB PoC]** Single-connection `withTransactions` mutex missing -> concurrent TXs hijack SQL transactions & auto-commit unrolledback writes (`server/db/client.ts:49-85`).
2. **`NEON-002` [Critical — Live HTTP PoC]** Write RBAC bypass across core import, chart, budget, driver planning, and consolidation entity routes (`viewer` gets `201 Created`).
3. **`NEON-004` [Critical — Static Exact]** React Rules-of-Hooks crash on `/board-pack` (`BoardPackPage.tsx:169` `useState` after 5 early returns).
4. **`NEON-005` [Critical — Static Exact]** Windows bundle script deletes `$staging` (including `bin-host` & `bin-compute`) at line 60 right before copying it at line 62 (`build-windows-bundle.ps1`).
5. **`NEON-006` [Critical/High — Static Exact]** C# `GlStreamReader.cs` breaks its own `GlStreamingTests.cs` (`InlineString` unread + 6 metadata rows) and materializes full OpenXML DOM.
6. **`NEON-008` [High — Live DB PoC]** M&A engine division-by-zero (`safePrincipal: "0"`) + pre/post-money SAFE cap bug + unchecked `taxRate` (`core/modules/ma.ts`).
7. **`NEON-009` [High — Live HTTP PoC]** `dimension_access_policy` (`dimRbac.ts`) is completely unreferenced dead CRUD (`deny` policy returns `200 OK` statements).
8. **`NEON-012` [High — Live HTTP PoC]** Plugin VM `500` crash on `{ var: 'toString' }` (`Object.prototype` lookup) + evaluates plugins regardless of tenant `marketplace_install` state.
9. **`NEON-013` [High — Static Exact]** Marketplace Ed25519 claim in `WI-0086A` actually uses unkeyed `sha256Hex("${publisherKey}:${manifestSha256}")`.
10. **`NEON-014` [High — Static Exact]** `ExcelSideloader.cs:63` checks `http:// && https://`, letting `http://evil.com` pass URL validation; `.ps1` lacks UUID guard.
11. **`NEON-015` [High — Static Exact]** `SetupWizardPage`, `StatementsPage`, `CoaMapperPage` hardcode `isOwner={true}` and pass `company.id` as `currentUserId`.
12. **`NEON-019` [High — Live HTTP PoC]** SOX role deadlock (`approver` missing from `membership`, `reviewer` `403` on attestations) + client-trusted IDs on `/sox/evaluate`.
13. **`NEON-046`–`NEON-050` [Moderate]** Missing native C# `roundHalfUp`/`summarizeGlRows` bridge paths, Win32 sidecar cleanup/Job Object + DPAPI atomic write, negative scale guard in `DecimalEngine`, `GET /v1/bi/exports` DB writes outside transaction, and CSV/XLSX formula injection (`=`, `+`, `-`, `@`).
14. **`NEON-051` [Moderate — Live Tool]** `LIC2` gate fails live (`npm run gate:licenses`: `THIRD_PARTY_LICENSES.md` drifted from `package-lock.json`).
15. **`NEON-053`–`NEON-056` [Low]** Misleading iOS/Android Keystore bar in web `/statements`, stale `"M2 Planning Suite Shell"` header, `SESSION_START.md` L6/L7 discrepancy, and metadata-only desktop sync.
