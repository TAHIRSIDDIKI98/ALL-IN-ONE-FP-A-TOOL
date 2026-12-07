# OneFP&A — STRIDE Security Threat Model, Live Exploit PoCs & Supply-Chain Disposition

---

## 1. Threat Model & Trust Boundaries

| Boundary | Intended Control | Actual Observed Behavior (`Live PoC` / `Static`) | Risk Verdict |
|---|---|---|---|
| **TB1 — AuthN & Session Exchange** | Production Firebase JWT + Desktop Loopback Token (`127.0.0.1` + 256-bit secret) | Loopback gate & negative auth matrix verified solid (`401`/`403`/`200`). However, when Firebase creds absent & `NODE_ENV !== 'production'`, server binds `0.0.0.0` (`server/index.ts:18`) and exposes unauthenticated `POST /api/session/sandbox-token` (`NEON-022`). | **HIGH** |
| **TB2 — Tenant Isolation & Write RBAC** | Cross-tenant `403`, Role gate (`owner`/`editor` vs `reviewer` vs `viewer`) | **Multi-tenant isolation**: Cross-tenant GET/POST routes checked return `403 TENANT_FORBIDDEN`. **Role RBAC BROKEN**: `viewer` receives **`201 Created`** on `POST /import/commit` & `POST /consolidation/entities` (`NEON-002`); `dimRbac` policies are dead CRUD (`NEON-009`); SOX attestations reject `reviewer` (`NEON-019`); UI hardcodes `isOwner={true}` (`NEON-015`). | **CRITICAL** |
| **TB3 — Public API v1 & Webhooks** | Scoped `X-API-Key` (`read:*`) + HTTPS webhooks with real HMAC | `read:flags`-only key reads `/v1/trial-balance`, `/v1/statements`, `/v1/webhooks` (`200 OK`, `NEON-020`). Webhook URL accepts `http://169.254.169.254/...` (`201 Created`, `NEON-010`), ping fakes `delivered` using `secretHash`. Slack/Teams/Stripe use committed dev secrets (`NEON-011`, `NEON-021`), accept Slack year-2001 timestamps (`1000000000`), and compute HMAC over `JSON.stringify(req.body)`. | **HIGH** |
| **TB4 — Privacy, GDPR DSR, AI & Benchmarks** | PII erasure preserving audit hash chain, `ofpa_live_` redaction, `k>=5` cohort anonymity | **`erase` DSR crashes `500 INTERNAL_ERROR`** (`pgcrypto` `digest()` missing, `NEON-003`). Non-erase DSRs fake `recordsExported: 12` & leak plaintext `subjectEmail`. AI redactor misses `ofpa_live_<64 hex>` tokens (`NEON-025`) and AI quota has TOCTOU race (`NEON-026`). Benchmarks allow caller `minCohortSize: 1` (`NEON-024`). | **CRITICAL** |
| **TB5 — Extensibility (Plugins & Marketplace)** | Ed25519 manifest signing + sandboxed AST evaluator | Marketplace uses unkeyed `sha256Hex(publisherKey:manifestSha256)` (`NEON-013`). Plugin VM reads `Object.prototype.toString` -> **`500 INTERNAL_ERROR`**, and route ignores `marketplace_install` (`NEON-012`). | **HIGH** |
| **TB6 — Database Concurrency & Integrity** | Atomic TXs + serialized audit hash chain + hard-close lock | Single-connection `withTransactions` has NO mutex (`NEON-001`) -> concurrent TX2 `ROLLBACK` breaks TX1's SQL TX while TX1 commits audit rows outside TX. Audit chain lacks advisory lock & unique constraint (`NEON-017`). Hard close vs import lacks lock/trigger (`NEON-018`). CSV/XLSX exports permit formula injection (`NEON-050`). | **CRITICAL** |
| **TB7 — Windows 11 Desktop & Excel Bridge** | Loopback manifest + DPAPI vault + signed MSIX bundle | Loopback manifest rejects evil hosts properly on server, **but C# `ExcelSideloader.cs:63` checks `http:// && https://`** allowing `http://evil.com` (`NEON-014`). `DpapiSecretVault` lacks atomic writes (`NEON-047`). Bundle script wipes compiled output before packaging (`NEON-005`). | **CRITICAL** |

---

## 2. Live Exploit & Failure Proofs (Executed Against Server & DB)

### PoC-1: Single-Connection Transaction Hijacking (`NEON-001` — `LIVE_DB_POC`)
- **Target**: `server/db/client.ts:49-85` (`withTransactions`) on PGlite (`max: 1`).
- **Execution**: Launch `Promise.all([db.transaction(tx1), db.transaction(tx2)])` where `tx1` inserts Row A, awaits microtask, inserts Row B and commits; `tx2` inserts Row C and throws to trigger `ROLLBACK`.
- **Observed Result**: `tx1`'s `BEGIN` runs, then `tx2` executes `BEGIN` (`WARNING: there is already a transaction in progress`), `tx2` throws and issues **`ROLLBACK`** — aborting **`tx1`'s SQL transaction**. `tx1`'s Row B then executes cleanly **in auto-commit mode outside any SQL transaction** (`tx1` resolves `"committed"`, Row A vanished, Row B persisted alone without atomicity!).

### PoC-2: `viewer` Role Commits GL Ledger Journals & Entities (`NEON-002` — `LIVE_HTTP_POC`)
- **Target**: `POST /api/companies/:companyId/import/commit`, `POST /api/companies/:companyId/consolidation/entities` (`server/app.ts`).
- **Execution**: Authenticate user `B` added to Company 1 with `role: 'viewer'`. Send balanced CSV journal payload to `/import/commit` and entity payload to `/consolidation/entities`.
- **Observed Result**: Both endpoints returned **`HTTP 201 Created`** (`importedCount: 2` GL lines posted to ledger; entity persisted to `entity`). Viewer also reached `422` domain validation (past RBAC) on `chart/import`, `budget/import`, and `planning/drivers/commit`.

### PoC-3: GDPR Erasure `500` Crash (`NEON-003` — `LIVE_HTTP_POC`)
- **Target**: `POST /api/companies/:id/dsr/:requestId/execute` (`server/db/repositories/dsr.ts:133`).
- **Execution**: Owner creates `erase` DSR for tenant member email -> calls `/execute`.
- **Observed Result**: Server crashes with **`HTTP 500 {"error":{"code":"INTERNAL_ERROR"}}`** (`ERROR: function digest(text, unknown) does not exist` — Postgres `pgcrypto` not installed). Prior `GET /dsr` listing returned plaintext `subjectEmail` inside `resultSummaryJson`.

### PoC-4: SSRF Webhook Registration + Fake Ping + Slack 2001 Replay (`NEON-010`, `NEON-011` — `LIVE_HTTP_POC`)
- **Target**: `POST /api/companies/:id/webhooks`, `POST /api/companies/:id/webhooks/:wid/ping`, `POST /api/integrations/slack/actions`.
- **Observed Results**:
  1. `POST /webhooks` with `url: "http://169.254.169.254/latest/meta-data/"` -> **`HTTP 201 Created`**.
  2. `POST /webhooks/:wid/ping` -> **`HTTP 200 {"status":"delivered", ...}`** computed using `SHA-256(secret)` as the HMAC key with zero HTTP request sent.
  3. `POST /integrations/slack/actions` with `X-Slack-Request-Timestamp: "1000000000"` (year 2001) signed using fallback `'onefpa-dev-slack-secret'` -> **`HTTP 200 OK`**.

### PoC-5: Public API v1 Scope Bypass & Dead Dimension RBAC (`NEON-009`, `NEON-020` — `LIVE_HTTP_POC`)
- **Target**: Mint API key with `{ scopes: ['read:flags'] }` only; create `dimension_access_policy` with `{ dimensionType: 'entity', dimensionValue: 'DEFAULT', effect: 'deny' }` for `viewer`.
- **Observed Results**:
  - `GET /v1/trial-balance`, `GET /v1/statements`, `GET /v1/webhooks` using the `read:flags`-only key all returned **`HTTP 200 OK`**.
  - `GET /api/companies/:id/statements` as denied `viewer` returned **`HTTP 200 OK`** with full unmasked statements.

### PoC-6: Plugin Sandbox Prototype Lookup `500` Crash (`NEON-012` — `LIVE_HTTP_POC`)
- **Target**: `POST /api/companies/:id/plugins/:listingId/evaluate` with `{ inputs: { revenue: "100.00" } }` against expression `{ op: "var", name: "toString" }` on an **uninstalled** listing.
- **Observed Result**: Returned **`HTTP 500 INTERNAL_ERROR`** (instead of `403` uninstalled or `422` forbidden identifier) because `scope["toString"]` resolves `Object.prototype.toString`.

### PoC-7: Benchmark `k=1` Privacy Leak, Stripe `500`, Backup Count (`NEON-021`, `NEON-024`, `NEON-038` — `LIVE_HTTP_POC`)
- `POST /benchmarks/cohort` with `samples: ["42.50"], minCohortSize: 1` -> **`HTTP 201`** emitting `status: "published"`, `p25: "42.50"`, `p50: "42.50"`, `p75: "42.50"`.
- `POST /api/webhooks/stripe` signed with fallback `'whsec_test_secret'` -> **`HTTP 500 INTERNAL_ERROR`** (`invalid input syntax for type uuid: "system-stripe-webhook"`).
- `POST /api/companies/:id/desktop/backup` on company with **9** audit rows -> **`auditEntryCount: 1`**.

---

## 3. Verified Positive Security Controls (Confirmed Working Live)

1. **Cross-Tenant Isolation on Audited Routes**: Foreign company reads/writes reliably return `403 TENANT_FORBIDDEN`.
2. **Desktop Loopback Binding**: Requests to desktop loopback token endpoints with spoofed `Host: evil.example` are blocked with `403 DESKTOP_LOOPBACK_ONLY`.
3. **Backup Checksum & Cross-Company Verification**: Tampered backup snapshot hashes or cross-company restore payloads fail closed with `422 SNAPSHOT_CHECKSUM_MISMATCH`.
4. **BI Read-Only Method Enforcement**: `POST`/`PUT`/`PATCH`/`DELETE` under `/v1/bi/*` reliably reject with `403 BI_READONLY_VIOLATION` and enforce `read:bi-exports` on `GET /v1/bi/exports/:dataset`.
5. **SQL Parameterization & XSS Hygiene**: Database access across all 30+ repository modules uses bound `$1..$n` SQL parameters; zero `dangerouslySetInnerHTML`, `eval`, or `new Function` in React or server runtime.

---

## 4. Production Supply-Chain Audit Disposition (`npm audit --omit=dev`)

Command run: `npm audit --omit=dev --json` -> **21 vulnerabilities (`7` High, `14` Moderate, `0` Critical)**:

| Package | Severity | Direct? | Vulnerable Range / Installed | Disposition & Action Owner |
|---|---|---|---|---|
| **`zod`** | **High** | **Direct** (`3.25.76`) | `<4.6.6` (ReDoS/DoS in schema validation) | **SC7 Owner Gate (`FIX-12-SC7`)**: Upgrade `zod` (or evaluate 3.x -> 4.x breaking API migration across `shared/*.ts` + `server/`) and run full `vitest`. |
| **`pptxgenjs` -> `image-size`** | **High** | **Direct** (`4.0.1`) | `>=4.0.1-beta.0` / `image-size <=2.0.2` | Monitor/override transitive `image-size` via `overrides` in `package.json` (ensure `boardPack.ts` PPTX export only embeds controlled data). |
| **`firebase` / `@firebase/firestore` / `@grpc/grpc-js`** | **High** | **Direct** (`11.10.0`) | Server/client Firestore SDK transitive `grpc-js <=1.13.5` | **Low runtime exposure in OneFP&A** (only Firebase Auth is used, not Firestore). Schedule minor/major SDK bump under `FIX-12-SC7`. |
| **`firebase-admin` / `@google-cloud/*` / `gaxios`** | **Moderate** | **Direct** (`13.10.0`) | Transitive GCS/Firestore/HTTP clients | Auth-only usage (`verifyIdToken`). Schedule bump under `FIX-12-SC7`. |
| **`exceljs` -> `archiver` / `glob` / `uuid` / `rimraf`** | **Moderate** | **Direct** (`4.4.0`) | Legacy transitive archive/glob deps | Keep trusted-input boundaries + escape formula characters (`NEON-050`); track replacement or patched fork in `FIX-12-SC7`. |
