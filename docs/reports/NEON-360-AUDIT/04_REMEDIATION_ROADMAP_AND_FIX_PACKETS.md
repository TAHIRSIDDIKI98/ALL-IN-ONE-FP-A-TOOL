# OneFP&A — Prioritized Remediation Roadmap & Executor Fix Packets (`FIX-01`–`FIX-12`)

This roadmap translates every verified finding (`NEON-001`–`NEON-056` and `AUD-001`–`AUD-040`) into **self-contained, deterministic Fix Packets**.

> **CRITICAL GOVERNANCE BOUNDARY FOR GEMINI 3.5 FLASH LITE (`ROLE=EXECUTOR`)**:
> - **Packets `FIX-01` through `FIX-11` ONLY** modify unlocked application/test/migration/doc paths (`core/`, `server/`, `src/`, `shared/`, `db/migrations/`, `desktop-win/`, `docs/openapi/`, `docs/reports/`). **Execute `FIX-01`..`FIX-11` in exact order.**
> - **NEVER touch `SC7` forbidden files**: `scripts/*`, `SESSION_START.md`, `docs/WORK_PLAN.*`, `docs/SCOPE_REGISTER.md`, `fixtures/oracles/**`, `package*.json`, `.github/workflows/*`, `AGENTS/GEMINI/CLAUDE.md`, `MASTER_PROMPT.md` (locked unless explicit Owner unlock). All `SC7` items are isolated cleanly in **`FIX-12-SC7`** at the bottom for the Owner / Neon.
> - **Every new SQL migration** (`0039+`) MUST stay compatible with PGlite + Neon AND you must check existing `scripts/schema-parity.ts` / `server/db/schema.test.ts` expectations (`schema.snapshot.json` update if allowed, or flag if `schema-scope.mjs` caps table counts — note: do NOT add new tables unless a packet explicitly requires and verifies `schema-scope`; constraints/indexes/triggers on existing tables avoid adding unbudgeted tables!).

---

## Wave P0 — Release Blockers (Execute First, Nonstop)

### `FIX-01`: Single-Connection DB Transaction Mutex & Audit/Close Serialization (`NEON-001`, `NEON-017`, `NEON-018`)
- **Resolves**: `NEON-001` (Critical), `AUD-010`/`NEON-017` (High), `AUD-011`/`NEON-018` (High).
- **Files to Modify**:
  1. `server/db/client.ts`
  2. `server/audit/index.ts`
  3. `server/db/repositories/import.ts` & `server/db/repositories/close.ts`
  4. New migration `db/migrations/0039_audit_concurrency_guards.sql`
  5. Tests: `server/db/client.test.ts`, `server/server.test.ts`
- **Exact Implementation Spec**:
  1. In `server/db/client.ts` inside `withTransactions`: maintain a FIFO async mutex (`let txTail: Promise<void> = Promise.resolve()`) when wrapping single-connection pools (`PGlite` or `max === 1`). Each `transaction(fn)` waits on `prev`, acquires a deferred release handle, runs `BEGIN` -> `await fn(txExecutor)` -> `COMMIT` (or `ROLLBACK` on throw), and releases in `finally` BEFORE returning. For multi-connection pools (`pg` / `postgres.js` when `max > 1`), use `sql.begin(...)` / dedicated client instead of pool-level `BEGIN`.
  2. In `server/audit/index.ts` (`appendAuditLog`): acquire company-scoped advisory lock (`await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`audit:${payload.companyId}`])`) right before selecting the tail hash (guarding cleanly if PGlite supports `pg_advisory_xact_lock` — test in Vitest; if PGlite lacks `pg_advisory_xact_lock`, rely on `txQueue` locally + conditional `try/catch` SQLSTATE `42883` fallback while adding the unique index below!).
  3. In `db/migrations/0039_audit_concurrency_guards.sql` (no new tables!):
     - Add `CREATE UNIQUE INDEX IF NOT EXISTS audit_log_company_prev_hash_ux ON audit_log (company_id, prev_hash);` (mechanically blocks two audit rows from sharing the same `prev_hash`, preventing chain forks!).
     - Add a `BEFORE INSERT OR UPDATE` trigger function `guard_gl_hard_close()` on `gl_entry` (blocking `INSERT`/`UPDATE` when the referenced `fiscal_period.lock_status = 'hard_closed'` and raising exception `'GL_HARD_CLOSED_PERIOD'`).
  4. In `server/db/repositories/import.ts` & `close.ts`: lock affected `fiscal_period` rows with `SELECT id, lock_status FROM fiscal_period WHERE company_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE` inside the commit/transition transaction before evaluating or mutating lock status.
- **Required Regression Tests**:
  - `server/db/client.test.ts`: Parallel `Promise.all([db.transaction(insertA_then_wait_then_insertB), db.transaction(insertC_then_throw)])` proves TX2's rollback does NOT abort TX1 and Row A+B commit atomically.
  - `server/server.test.ts`: Hard-closed period rejects direct SQL `gl_entry` insert trigger + import/close concurrency test.
- **Verify**: `npx vitest run server/db/client.test.ts server/db/schema.test.ts server/server.test.ts`

---

### `FIX-02`: Core Write-Path RBAC, Dead Dimension Policies & Client/SOX Fixes (`NEON-002`, `NEON-009`, `NEON-015`, `NEON-019`)
- **Resolves**: `NEON-002` (Critical), `NEON-009` (High), `NEON-015` (High), `NEON-019` (High).
- **Files to Modify**:
  1. `server/app.ts`
  2. `server/db/repositories/{statements,trialBalance,bva}.ts` & `server/export/boardPack.ts` (or `server/app.ts` route-level filtering via `dimRbac.ts` / `core/auth/dimPolicy.ts`)
  3. `db/migrations/0040_sox_role_alignment.sql` (if needed to align `approval_matrix_rule.required_role` / `reviewer`)
  4. `src/state/workspaceStore.ts`, `src/pages/{SignInPage,SetupWizardPage,StatementsPage,CoaMapperPage}.tsx`
  5. Tests: `server/server.test.ts`, `src/spine.test.tsx`
- **Exact Implementation Spec**:
  1. Audit EVERY mutating (`POST`/`PUT`/`PATCH`/`DELETE`) company route in `server/app.ts` and enforce `requireCompanyRole(db, companyId, actor.userId, ['owner', 'editor'])` (or `['owner']` for admin routes) explicitly BEFORE domain parsing/DB mutation on: `/import/commit`, `/chart/import`, `/coa-mapping/commit`, `/budget/import`, `/planning/drivers/commit`, `/consolidation/entities`, `/consolidation/ownership`, `/consolidation/fx-rates`, `/consolidation/rules`, `/consolidation/run`, `/scenarios*`, `/workforce*`, `/capex*`, `/treasury*`, `/sales*`, `/saas*`, `/profitability*`, `/lrp*`. `viewer` and `reviewer` MUST receive `403 TENANT_FORBIDDEN`.
  2. Wire `loadDimensionPoliciesForUser` (`dimRbac.ts` + `core/auth/dimPolicy.ts`) into `GET /statements`, `GET /trial-balance`, `GET /bva`, and `GET /board-pack`: filter or deny restricted `entity` / `account` / `department` scopes based on actor's policies (with owner bypass only where specified).
  3. Fix `SOX`: update `/sox/attestations` in `server/app.ts` to allow `['owner', 'reviewer']` (or update `approval_matrix_rule` allowed roles cleanly to `('owner', 'reviewer')` and enforce server-derived `actorId` & `actorRole` in `/sox/evaluate` instead of trusting client JSON fields).
  4. Add `userId` and `userRole` (`'owner' | 'editor' | 'reviewer' | 'viewer' | null`) to `SessionWorkspace` response + `useWorkspaceStore` (`SignInPage.tsx`), and pass real `isOwner={userRole === 'owner'}` and `currentUserId={userId}` in `SetupWizardPage.tsx`, `StatementsPage.tsx`, and `CoaMapperPage.tsx` (never `isOwner={true}` or `company.id`!).
- **Required Regression Tests**:
  - `server/server.test.ts`: HTTP tests proving `viewer` receives `403` on `/import/commit`, `/chart/import`, `/budget/import`, `/planning/drivers/commit`, `/consolidation/entities`; `deny` dimension policy filters/blocks `GET /statements`; `/sox/evaluate` ignores spoofed `approverRole`.
- **Verify**: `npx vitest run server/server.test.ts src/spine.test.tsx`

---

### `FIX-03`: GDPR DSR Erase Fix, Real Export Fulfillment & PII Minimization (`NEON-003` / `AUD-016`, `017`, `040`)
- **Resolves**: `NEON-003` (Critical — `AUD-016`, `AUD-017`, `AUD-040`).
- **Files to Modify**:
  1. `server/db/repositories/dsr.ts`, `server/app.ts`, `shared/privacy.ts`
  2. Tests: `server/server.test.ts`
- **Exact Implementation Spec**:
  1. In `dsr.ts` (`executeDsrRequest` for `'erase'`): remove PostgreSQL `digest(lower(u.email), 'sha256')`. Fetch company members (`SELECT u.id, lower(u.email) AS email FROM app_user u JOIN membership m ON m.user_id = u.id WHERE m.company_id = $1`), match ALL users where `sha256Hex(email) === reqRow.subject_email_hash` (not just `rows[0]`!), anonymize ALL matching user profiles + comments within that tenant inside the transaction, and return `{ matchedUsers, redactedComments }`.
  2. Remove plaintext `subjectEmail` from `result_summary_json` and `appendAuditLog` `newPayload` (retain only `subjectEmailHash` + `emailMasked` e.g. `f***@company.com`).
  3. Replace hardcoded `recordsExported: 12`: for `'access'` and `'portability'`, query actual company-scoped user profile, membership, authored `workflow_comment`, `approval_task`, and `dsr_request` records matching `subjectEmailHash`, include the structured JSON bundle + real `recordsExported` count; for `'rectification'`, apply allowed profile field update (`displayName`) or fail with typed `422` if no rectification payload is supplied.
- **Required Regression Tests**: Full live HTTP `POST /dsr` -> `POST /dsr/:id/execute` for `erase` (including 2 `firebase_uid` accounts sharing one email), `access` (verifying real count, not `12`, and zero plaintext `subjectEmail` in `audit_log`), and `rectification`.
- **Verify**: `npx vitest run server/server.test.ts shared/privacy.test.ts`

---

### `FIX-04`: `/board-pack` Hooks Crash, Mobile Web Theater & Formula Injection (`NEON-004`, `NEON-050`, `NEON-053`, `NEON-054`)
- **Resolves**: `NEON-004` (Critical), `NEON-050` (Moderate), `NEON-053` (Low), `NEON-054` (Low).
- **Files to Modify**:
  1. `src/pages/BoardPackPage.tsx`
  2. `core/exceptions/index.ts` (`buildRectificationCsv`) & `server/export/boardPack.ts` (`renderXlsx`)
  3. `src/components/MobileCompanionBar.tsx`, `src/pages/StatementsPage.tsx`, `src/App.tsx`
  4. Tests: `src/spine.test.tsx`, `src/m5_m6.test.tsx`, `server/export/boardPack.test.ts`, `core/exceptions/exceptions.test.ts`
- **Exact Implementation Spec**:
  1. `BoardPackPage.tsx`: move `const [showDistributionsDrawer, setShowDistributionsDrawer] = useState(false)` to the top hook block before any `if (...) return ...`.
  2. Formula Injection Helper (`sanitizeSpreadsheetText(val: string): string` returning `'${val}` whenever trimmed/raw string begins with `=`, `+`, `-`, `@`, `\t`, `\r` — while keeping numeric formatting untouched for typed numeric cells and `'Model Formulas'` `{ formula, result }` objects): apply to string metadata/label/description/filename cells in `renderXlsx` (`boardPack.ts:436,457-466`) and all text columns in `buildRectificationCsv` (`core/exceptions/index.ts:1418-1429`).
  3. Update `App.tsx:130` shell label from `"M2 Planning Suite Shell"` to `"Enterprise FP&A Suite"`; update `MobileCompanionBar.tsx:46-48` to accurately disclose `"Mobile Companion Readiness"` (not `"iOS/Android Keystore Active"` inside a web DOM) unless real native bridge metrics are passed.
- **Verify**: `npx vitest run src/spine.test.tsx src/m5_m6.test.tsx server/export/boardPack.test.ts core/exceptions/exceptions.test.ts`

---

### `FIX-05`: Windows `.NET 9` Packaging Script, OpenXML Streamer & Excel Sideloader (`NEON-005`, `NEON-006`, `NEON-014`, `NEON-046`–`048`)
- **Resolves**: `NEON-005` (Critical), `NEON-006` (Critical/High), `NEON-014` (High), `NEON-046`/`NEON-047`/`NEON-048` (Moderate).
- **Files to Modify**:
  1. `desktop-win/packaging/build-windows-bundle.ps1` & `desktop-win/packaging/Package.appxmanifest`
  2. `desktop-win/OneFPA.Compute/GlStreamReader.cs`, `DecimalEngine.cs`, `Program.cs`
  3. `desktop-win/OneFPA.Compute.Tests/{AllocationParityTests.cs,GlStreamingTests.cs}`
  4. `desktop-win/OneFPA.ExcelBridge/{ExcelSideloader.cs,sideload-excel-addin.ps1}`
  5. `desktop-win/OneFPA.Host/{NodeSidecarSupervisor.cs,DpapiSecretVault.cs}`
  6. `server/compute/dotnetBridge.ts` & `server/compute/dotnetBridge.test.ts`
- **Exact Implementation Spec**:
  1. `build-windows-bundle.ps1`: Move `Remove-Item $staging -Recurse -Force` to run **BEFORE** `dotnet publish` (not L60 after publish!). Copy `node_modules/` and `db/migrations/` into `$portable`. Verify Node download against `SHASUMS256.txt` before extracting. Wrap `Push-Location` in `try { ... } finally { Pop-Location }`. Generate placeholder PNGs or reference valid existing assets under `desktop-win/packaging/Assets/` matching `Package.appxmanifest`.
  2. `GlStreamReader.cs`: Implement genuine `OpenXmlReader.Create(worksheetPart)` forward-only SAX streaming (zero `Descendants<Row>()`, zero full-list materialization during stream validation). Fix `ReadCellValue` to handle **`CellValues.InlineString`** (`cell.InlineString?.Text?.Text ?? cell.InnerText`) alongside `SharedString` and numeric values! Ensure `WriteSummaryWorkbook` / reader contract aligns 1:1 with `GlStreamingTests.StreamedGl_KeepsLeadingZeros_AndBalances()`.
  3. `ExcelSideloader.cs:63-69`: Remove broken `&&` logic; validate `<SourceLocation>` XML attribute strictly against `^http://127\.0\.0\.1:\d+(/|$)` (or exact `loopbackOrigin`). In `sideload-excel-addin.ps1`, validate `$CompanyId` with `[guid]::TryParse`.
  4. `NodeSidecarSupervisor.cs`: Pass `ONEFPA_DOTNET_BRIDGE` pointing to published `OneFPA.Compute` binary; bind Win32 Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) on Windows so sidecar dies with host; fix double `WaitForExitAsync()` by storing the single task reference. `DpapiSecretVault.cs`: atomic temp-file + `File.Move(..., overwrite: true)` + typed error on corrupt JSON.
  5. `DecimalEngine.cs` & `Program.cs`: Guard `scale < 0 || scale > 6` with `ArgumentOutOfRangeException` in `AllocateLargestRemainder`, `Sum`, `RoundHalfUp`. Expose `round_half_up` and `summarize_gl_rows` NDJSON commands in `Program.cs` and wire them in `server/compute/dotnetBridge.ts` (replacing unguarded `JSON.parse(trimmed)` with typed `BRIDGE_INVALID_RESPONSE` error). Add C# `decimalRoundingVectors` tests in `AllocationParityTests.cs`.

---

## Wave P1 — High-Priority Security, Financial Math & Compliance Fixes

### `FIX-06`: KWD 3dp Import Precision, Cross-Date `entryRef` Grouping & Consolidation Accounting (`NEON-007`, `NEON-008`, `NEON-016`, `NEON-032`–`034`)
- **Resolves**: `NEON-007` (`AUD-006`), `NEON-016` (`AUD-007`), `NEON-008`, `NEON-032`..`034` (`AUD-034`..`036`).
- **Files to Modify**:
  1. `core/import/index.ts`, `server/db/repositories/import.ts`
  2. `core/modules/ma.ts`, `core/modules/ma.test.ts`
  3. `core/consolidation/index.ts`, `server/db/repositories/consolidation.ts`, `db/migrations/0041_ownership_history.sql` (or append to `0040`)
  4. Tests: `core/import/import.test.ts`, `core/consolidation/consolidation.test.ts`, `server/server.test.ts`
- **Exact Implementation Spec**:
  1. Import 3dp + grouping: In `core/import/index.ts`, fingerprint debit/credit at `scaleForCurrency(currency)` instead of hardcoded `2`. In `server/db/repositories/import.ts:346`, pass company currency context (`locale: 'en-US'` or explicit currency-scale parser parameter when company currency uses `3`dp so `10.001` KWD does not fail as ambiguous; allow `comma`/`dot` policy cleanly) and group balance validation by `(entryRef, postingDate)` so cross-date offsetting imbalances quarantine!
  2. `core/modules/ma.ts`: Guard `safePrincipal.isZero()` before dividing by share price (`safeShares = money('0')`, no `Division by zero`), validate `0 <= taxRate <= 1`, and clarify/fix post-money SAFE conversion (`safeValuationCap / postMoneySafeShares` or explicit labeled cap formula matching test oracle).
  3. Consolidation (`AUD-034`..`036`): Reject competing multiple-parent ownership links for the same `child_entity_id` overlapping effective dates (`422`), preserve `entity_ownership` history as effective-dated rows (never overwrite prior effective-date rows in-place), and move equity-method subsidiary pickup from revenue `4850` to a dedicated equity-income line (`4910` / non-revenue `equityMethodIncome`) excluded from top-line `groupTotalRevenue`.

---

### `FIX-07`: Webhook SSRF, Real Ping, Slack/Stripe Raw-Body + Replay & Scope Enforcement (`NEON-010`, `NEON-011`, `NEON-020`, `NEON-021`, `NEON-022`)
- **Resolves**: `NEON-010` (`AUD-014`), `NEON-011` (`AUD-013`/`015`), `NEON-020` (`AUD-018`), `NEON-021` (`AUD-020`/`022`/`023`/`024`), `NEON-022` (`AUD-025`).
- **Files to Modify**:
  1. `server/app.ts`, `server/index.ts`, `server/auth/session.ts`
  2. `server/billing/stripe.ts`, `server/db/repositories/{billing,publicApi}.ts`
  3. `core/ops/omniActions.ts`
  4. Tests: `server/server.test.ts`, `server/m5_m6.test.ts`, `server/auth/session.test.ts`
- **Exact Implementation Spec**:
  1. **Webhooks (`NEON-010`)**: Validate webhook URLs on create AND delivery (HTTPS only; resolve hostname and reject `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `::1`, `fc00::/7`, `.local`/`.internal`). Update `/webhooks/:id/ping` to either honestly return `{ status: 'preview_signed', delivered: false }` OR encrypt signing secret with server AES-256-GCM key and execute a bounded `3s` SSRF-safe `fetch` recording true `delivered`/`failed` HTTP outcome.
  2. **Raw Body + Secrets + Replay (`NEON-011`)**: Use `express.json({ verify: (req, _res, buf) => { (req as any).rawBody = buf; } })` so Slack & Stripe HMACs verify exact `req.rawBody` bytes. Reject Slack `X-Slack-Request-Timestamp` outside `±300s` (`401`). Fail closed in `NODE_ENV=production` (or when `process.env.SLACK_SIGNING_SECRET`/`TEAMS_WEBHOOK_SECRET`/`STRIPE_WEBHOOK_SECRET` unset in prod) — never silently fall back to committed dev secrets in production!
  3. **Public API v1 Scopes (`NEON-020`)**: Enforce `read:trial_balance`, `read:statements`, `read:webhooks`, `read:flags` on the 4 unguarded `/v1/*` routes (`GET /v1/bi/exports/:dataset` must also wrap manifest+audit writes in `db.transaction` — `NEON-049`).
  4. **Stripe Webhook (`NEON-021`)**: Create/seed deterministic system user UUID (or update `audit_log` system actor pattern cleanly without breaking schema) fixing `500` UUID FK crash; persist `stripe_event_id` for idempotent deduplication + monotonic `event_created`; map statuses fail-closed (`unpaid`/`incomplete` != `'active'`) and derive `tier` from mapped price/plan metadata.
  5. **Sandbox Auth Exposure (`NEON-022`)**: Default server bind to `127.0.0.1` unless `HOST` set; disable `POST /api/session/sandbox-token` whenever `NODE_ENV === 'production'` OR unless explicit non-prod opt-in (`ALLOW_SANDBOX_AUTH !== 'false'` for local dev/test).

---

### `FIX-08`: Plugin Sandbox Hardening, Real Ed25519 Signatures, AI Redaction/Quota & `k>=5` Cohort Floor (`NEON-012`, `NEON-013`, `NEON-024`, `NEON-025`, `NEON-026`)
- **Resolves**: `NEON-012`, `NEON-013`, `NEON-024` (`AUD-026`), `NEON-025` (`AUD-021`), `NEON-026` (`AUD-019`).
- **Files to Modify**:
  1. `core/plugins/sandbox.ts`, `server/app.ts` (`/plugins/:listingId/evaluate`), `core/plugins/sandbox.test.ts`
  2. `core/marketplace/registry.ts`, `core/marketplace/registry.test.ts`, `server/m5_m6.test.ts`
  3. `core/ai/index.ts`, `core/ai/ai.test.ts`, `server/db/repositories/ai.ts`, `server/app.ts`
  4. `shared/benchmarks.ts`, `core/benchmarks/index.ts`, `server/app.ts`, `server/m5_m6.test.ts`
- **Exact Implementation Spec**:
  1. `core/plugins/sandbox.ts`: Build lookup scope with `Object.create(null)` and check `Object.hasOwn(scope, name)` before returning `scope[name]`. In `server/app.ts` (`/plugins/:listingId/evaluate`), query `marketplace_install` for `(companyId, listingId, status='installed')` and reject uninstalled listings with `403`.
  2. `core/marketplace/registry.ts`: Replace `sha256Hex("${publisherKey}:${manifestSha256}")` with real `node:crypto` Ed25519 signature verification (`crypto.verify(null, Buffer.from(manifestSha256, 'utf8'), spkiPublicKey, signatureBytes)`). Update `registry.test.ts` & `server/m5_m6.test.ts` to test valid + forged Ed25519 signatures (without modifying locked `fixtures/oracles/marketplace/marketplace_oracle.json` unless owner-unlocked).
  3. `core/ai/index.ts`: Add `/\bofpa_live_[0-9a-f]{64}\b/gi` to `redactSecrets`. In `server/db/repositories/ai.ts`, serialize/reserve AI egress slot (`pg_advisory_xact_lock` + atomic check-and-insert reservation row BEFORE outbound Gemini call) so concurrent calls cannot exceed `max_requests_per_hour`.
  4. `shared/benchmarks.ts` & `core/benchmarks/index.ts`: Raise `minCohortSize` Zod minimum from `1` to `5` (`z.number().int().min(5).default(5)`) and clamp `Math.max(5, params.minCohortSize ?? 5)` inside `computeBenchmarkCohort`.

---

## Wave P2 — Operational, Data Scale, UI/Accessibility & Docs Fixes

### `FIX-09`: Exception Scan Fail-Closed, Scheduled Distribution/Alert Delivery & Backup Count (`NEON-035`–`038`)
- **Resolves**: `NEON-035` (`AUD-037`), `NEON-036` (`AUD-038`), `NEON-037` (`AUD-039`), `NEON-038` (`AUD-029`).
- **Files to Modify**: `server/db/repositories/{exceptions,distributions}.ts`, `server/app.ts:5466-5473`, `server/desktop.test.ts`, `server/server.test.ts`.
- **Exact Implementation Spec**:
  1. `exceptions.ts:543-573`: Stop catching `getBvaReport` errors into empty `[]`; either propagate failure (`503`/`500`) or flag scan `incomplete: true` with `skippedRules: ['EXC-017', 'EXC-018']` never claimed evaluated.
  2. `distributions.ts`: Use requested/current fiscal period (not hardcoded `'2026-P01'`), execute `buildBoardPackReport` or record explicit `simulated` delivery status + persist structured alert/schedule outbox artifact; track `evaluatedCount` ONLY for rules whose metrics were present and return `skippedRuleKeys`.
  3. `server/app.ts:5466-5473`: Compute total audit row count (`COUNT(*)::int`) separately from latest `entry_hash` (`ORDER BY occurred_at DESC, created_at DESC, id DESC LIMIT 1`) so `/desktop/backup` reports accurate `auditEntryCount`.

---

### `FIX-10`: Full UI Accessibility, Blank SSO Secret Preservation & Repo Pagination (`NEON-027`–`031`)
- **Resolves**: `NEON-027` (`AUD-001`), `NEON-028` (`AUD-027`+4 more forms), `NEON-029` (`AUD-031`), `NEON-030` (`AUD-032`), `NEON-031` (`AUD-033` + 25 repos).
- **Files to Modify**:
  1. `src/components/{SsoConfigPanel,BenchmarksPanel,PrivacyDsrPanel,SoxControlsPanel,DimensionRbacPanel,ResidencyPanel,DistributionsDrawer,SpreadsheetAddinPanel}.tsx`
  2. `src/pages/{SignInPage,ModelGridPage,StatementsPage}.tsx`
  3. `server/db/repositories/{sso,biServing,capex,consolidation,exceptions,distributions,connectors,dimRbac,copilot,ma,plugins,marketplace,payouts,benchmarks,residency}.ts`
  4. Tests: `src/spine.test.tsx`, `src/planning.test.tsx`, `src/m5_m6.test.tsx`, `server/m5_m6.test.ts`
- **Exact Implementation Spec**:
  1. `SsoConfigPanel.tsx:79` & `sso.ts`: Make `clientSecret` optional on `upsertSsoConfig` update; send `undefined` when blank in edit mode so `sso.ts` preserves existing `secret_hash` unless explicitly replaced (`422` on initial creation if blank).
  2. Add unique `htmlFor`/`id` bindings to ALL labels in `SignInPage.tsx`, `SsoConfigPanel.tsx`, `SoxControlsPanel.tsx`, `BenchmarksPanel.tsx`, `PrivacyDsrPanel.tsx`, `DimensionRbacPanel.tsx`, and `ResidencyPanel.tsx`.
  3. `DistributionsDrawer.tsx`: Add `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, `Escape` key handler, initial focus, and focus restoration on close.
  4. `ModelGridPage.tsx`, `StatementsPage.tsx`, `SpreadsheetAddinPanel.tsx`: Implement WAI-ARIA `tablist` ArrowLeft/Right/Home/End navigation, roving `tabIndex={active ? 0 : -1}`, `aria-controls`, and `aria-labelledby` on panels.
  5. Bounded Queries (`NEON-031`): Add safe `LIMIT` (e.g. max `500`–`1000` default `200`, or cursor/offset parameters) to all unbounded `ORDER BY` queries across `biServing.ts` and the 14 repository list functions.

---

### `FIX-11`: Public OpenAPI 3.1 Contract & BI Oracle Consumer Test (`NEON-039`, `NEON-043`)
- **Resolves**: `NEON-039` (`AUD-008`), `NEON-043` (`AUD-030`).
- **Files to Modify**: `docs/openapi/v1.json`, `server/m5_m6.test.ts` (wire `fixtures/oracles/bi/star_schema_expected.json` as read-only assertion test — NEVER edit the oracle file itself!).
- **Exact Implementation Spec**:
  1. Update `docs/openapi/v1.json` with complete `parameters` (`period`, `year`, `{dataset}` enum), `components/schemas` success & `ApiErrorEnvelope` (`401`/`403`/`422`) definitions, and per-operation `security` / `x-required-scopes` matching `server/app.ts`.
  2. Add BI star-schema tie-out test in `server/m5_m6.test.ts` consuming `fixtures/oracles/bi/star_schema_expected.json` directly and verifying exported totals (`125000.00`, `0.00` imbalance).

---

## Wave P3 — `SC7` Owner / Neon-Only Governance & Environment Packet (`FIX-12-SC7`)

> **WARNING TO EXECUTOR (`Gemini 3.5 Flash Lite`)**: Do **NOT** touch any file listed in `FIX-12-SC7`. Report completion of `FIX-01`–`FIX-11` and leave `FIX-12-SC7` strictly to **Owner / Gemini Neon**.

- **`LIC2` License Sync (`NEON-051`)**: Run license generator / update `THIRD_PARTY_LICENSES.md` so `npm run gate:licenses` & `scripts/gates.test.ts:319` pass.
- **Supply Chain Upgrades (`NEON-023` / `AUD-003`)**: In `package.json` / `package-lock.json`, upgrade `zod` (`3.25.76 -> patched`), `pptxgenjs`/`image-size`, `firebase`, `firebase-admin`, and `exceljs` advisories (`21` prod vulns -> `0` high/critical), then re-sync `THIRD_PARTY_LICENSES.md`.
- **Repo Hygiene & CI Restoration (`NEON-044` / `AUD-002`)**: Remove stray root `bun.lock` (`repo-layout.test.ts:63`) and restore `.github/workflows/ci.yml` (`repo-layout.test.ts:117`, including `windows-latest` `.NET 9` job).
- **Ledger & Documentation Reconciliation (`NEON-040`–`042`, `NEON-045`, `NEON-052`, `NEON-055`)**:
  - Sync `docs/SCOPE_REGISTER.md` + `node scripts/generate-work-plan.mjs --write` (`34` WIs), fix stale `ParityOracleTests.cs` -> `AllocationParityTests.cs` (`AUD-005`), update `MASTER_PROMPT.md:35` (`AUD-028`) and `SESSION_START.md:6`, backfill provenance for the `18` oracle JSONs (`AUD-009`) + fix `3` companion READMEs (`AUD-012`).
- **Owner/External Hardware & Cloud Sign-Off (`15` Gates)**: Provision `DATABASE_URL` (Neon Postgres parity), execute `WI-0098-OWN` (`dotnet build`, `dotnet test`, `build-windows-bundle.ps1`, `MakeAppx`, Authenticode EV signing, Win11 + Excel sideload QA), and close remaining `14` partner/compliance gates.
