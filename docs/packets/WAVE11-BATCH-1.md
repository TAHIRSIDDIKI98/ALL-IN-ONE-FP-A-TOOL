# Wave 11 Dispatch Packet 1 (`WI-0099A`–`WI-0100B`, `DEC-048`)

> **Executor**: Gemini 3.5 Flash Lite (`ROLE=EXECUTOR`) · Follow `docs/EXECUTOR_PLAYBOOK.md` (Recipe G + §4 Self-Check).
> **Rules**: Zero `any`, zero `console.*`, zero empty `catch {}`, zero `.rounded-full` status pills, zero 8th UI route (`DEC-015`), zero secrets in `src/`, and **never** edit `SC7` forbidden files (`scripts/*`, `fixtures/oracles/**`, `firebase*`, `package*.json`).

---

## §WI-0099A · Google Auth Convergence, Memory-Only OAuth & Incremental Scopes

- **Depends On**: `WI-0074` (`VERIFIED`)
- **Pre-Staged Foundation**: `src/lib/firebase.ts`, `src/services/firebaseAuth.ts` (`signInWithGooglePopup`, `getCachedGoogleAccessToken`, `clearCachedGoogleAccessToken`).

### Exact Target File Paths & Exports
1. Modify `src/services/firebaseAuth.ts`:
   - Export `requestGoogleWorkspaceScopes(scopes?: readonly string[]): Promise<string | null>` using `GoogleAuthProvider` (`addScope` for Drive/Sheets defaults when omitted), `signInWithPopup(auth, scopedProvider)`, caching `oauth?.accessToken ?? null` strictly in module heap memory (`cachedGoogleAccessToken`) — NEVER writing tokens to `localStorage`, `sessionStorage`, or cookies.
   - Export `getFirebaseIdToken(forceRefresh?: boolean): Promise<string | null>` returning `auth.currentUser ? auth.currentUser.getIdToken(forceRefresh) : null`.
   - Export `signOutFirebaseUser(): Promise<void>` calling `clearCachedGoogleAccessToken()` and `signOut(auth)`.
2. Modify `src/api/client.ts`:
   - Update `ApiClient` auth token resolution so an explicitly configured bearer token OR active Firebase ID token (`getFirebaseIdToken`) is sent via `Authorization: Bearer <token>` on `/api/*` requests.
   - Add typed methods for Wave 11 routes (prepared for `WI-0099B`/`WI-0101B`, OR add client methods in `WI-0099A` + `WI-0101B` progressively) — in `WI-0099A`, add `exchangeFirebaseSession(idToken: string)` or `setAuthTokenProvider(...)` so `SignInPage` seamlessly authenticates.
3. Modify `src/pages/SignInPage.tsx`:
   - Add `"Sign in with Google"` action button wired to `signInWithGooglePopup()` + `getFirebaseIdToken()` -> sets session in client state and surfaces typed errors gracefully (zero dead `() => {}` handlers, single `<h1>`, zero `.rounded-full` pills).
4. Update `src/api/client.test.ts` and create `src/wave11.test.tsx`:
   - Assert Firebase Google sign-in token bridge sets Bearer header on API requests, `requestGoogleWorkspaceScopes` updates memory-only cache without touching `localStorage`/`sessionStorage`, and `SignInPage` renders cleanly (`renderToStaticMarkup`, zero `.rounded-full`).

### Verification Command
`rm -f bun.lock && npx tsc --noEmit && npx vitest run src/api/client.test.ts src/wave11.test.tsx && npm run verify:fast`

---

## §WI-0099B · Gemini AI Suite Auth, 20MB Limit, Company Grounding & Chat Persistence

- **Depends On**: `WI-0099A`
- **Pre-Staged Foundation**: `server/api/aiSuite.ts`, `server/app.ts:6104`, `src/db/schema.ts` (`aiChatThreads`).

### Exact Target File Paths & Exports
1. Modify `server/api/aiSuite.ts`:
   - Change signature to `export function registerAiSuiteRoutes(app: Application, deps: AiSuiteRouteDeps)` where `AiSuiteRouteDeps` receives `{ requireAuth, requireCompanyActor, db, largeAiJson }` from `createSpineApp` in `server/app.ts` (keep optional fallback if unit tests mount standalone, OR pass explicitly from `createSpineApp`).
   - Apply `requireAuth` middleware on ALL `/api/ai/*` routes (`/api/ai/chat`, `/api/ai/analyze-document`, `/api/ai/decisions`, `/api/ai/search`, `GET /api/ai/threads/:companyId`).
   - Register `largeAiJson` (`express.json({ limit: '20mb', verify: rawBodyVerify })`) strictly on `/api/ai/analyze-document` (registered BEFORE global parser or mounted with route-level middleware before `standardJson` catches it — check route ordering in `server/app.ts` so a 2MB+ payload to `/api/ai/analyze-document` is NOT rejected at `2mb`!).
   - Ground `/api/ai/chat`: accept optional `companyId` (UUID) and `threadId`; when `companyId` is provided, verify membership via `requireCompanyActor`, load grounded company P&L/Cash/Period summary facts from `db` into `systemInstruction`, prepend/return `"AI-drafted — verify before use"` (`disclosure` field matching `fixtures/oracles/wave11/wave11_sync_oracle.json#aiGroundingVectors`), and persist/append turns into `ai_chat_thread` (when migrated in `WI-0100B`, or via injected thread store helper initialized cleanly in `server/api/aiSuite.ts`).
   - Never log or leak `GEMINI_API_KEY`; return `503` / `AppError` cleanly when `GEMINI_API_KEY` is missing.
2. Modify `server/app.ts`:
   - Define `const largeAiJson = express.json({ limit: '20mb', verify: rawBodyVerify });` alongside `importBody`/`standardJson` (~line 667).
   - Call `registerAiSuiteRoutes(app, { requireAuth, requireCompanyActor, db, largeAiJson });` BEFORE the global 2MB body parser or ensure `/api/ai/analyze-document` uses `largeAiJson` without triggering `standardJson` 2MB limit first.
3. Create `server/wave11.test.ts`:
   - Test `WI-0099B`: unauthenticated `/api/ai/chat`, `/api/ai/analyze-document`, `/api/ai/decisions`, `/api/ai/search` -> `401`; foreign-tenant `companyId` -> `403 TENANT_FORBIDDEN`; `/api/ai/chat` with mocked `@google/genai` returns `disclosure: 'AI-drafted — verify before use'` and grounded company context; `/api/ai/analyze-document` accepts payload >2MB (`2.5MB`) while another route still enforces `2mb`.

### Verification Command
`rm -f bun.lock && npx tsc --noEmit && npx vitest run server/wave11.test.ts && node scripts/secret-scan.mjs && npm run verify:fast`

---

## §WI-0100A · Pure Wave 11 Sync Contracts & Core Reconciliation Kernel

- **Depends On**: `WI-0099A`
- **Oracle**: `fixtures/oracles/wave11/wave11_sync_oracle.json`

### Exact Target File Paths & Exports
1. Create `shared/wave11Sync.ts`:
   - Zod schemas & types: `WorkspaceEnvelopeSchema` (`companyId`, `schemaVersion`, `currency`, `periodCount`, `accounts`), `SyncLayerStateSchema` (`baseSha256`, `localSha256`, `cloudSha256`, `driveSha256`, `auditChainValid`), `SyncConflictStatusSchema` (`'in_sync' | 'local_ahead' | 'remote_ahead' | 'conflict' | 'blocked'`), `SyncActionSchema` (`'noop' | 'push_ready' | 'pull_ready' | 'manual_review' | 'AUDIT_CHAIN_BROKEN'`), `ConflictResolutionChoiceSchema` (`'keep_local' | 'pull_cloud' | 'pull_drive' | 'manual_review'`), `RollingBackupSnapshotMetaSchema` (`id`, `createdAt`, `sha256`), `RollingBackupRetentionResultSchema` (`keptIds`, `evictedIds`), `SheetsTabMetadataSchema`, `SheetsTabPayloadSchema`, `AiChatThreadSchema`.
2. Create `core/ops/workspaceSync.ts` (PURE `/core` — ZERO Node/Browser imports, import `{ canonicalJson, sha256Hex } from '../audit/index.js'`):
   - Export `computeEnvelopeSha256(envelope: WorkspaceEnvelope): { canonical: string; sha256: string }` validating shape and hashing `canonicalJson(envelope)` with `sha256Hex`.
   - Export `evaluateThreeLayerSync(input: SyncLayerState): { status: SyncConflictStatus; action: SyncAction; requiresManualChoice: boolean }`:
     - If `!input.auditChainValid` -> `{ status: 'blocked', action: 'AUDIT_CHAIN_BROKEN', requiresManualChoice: false }`.
     - Compare `localSha256`, `cloudSha256`, `driveSha256` against `baseSha256`:
       - All 3 equal `baseSha256` (or `local === cloud === drive`) -> `'in_sync'` / `'noop'`.
       - `local !== base` and `cloud === base && drive === base` -> `'local_ahead'` / `'push_ready'`.
       - `local === base` and `(cloud !== base || drive !== base)` and if both changed they match -> `'remote_ahead'` / `'pull_ready'`.
       - Any divergence (`local !== base` AND `(cloud !== base || drive !== base)`, or `cloud !== drive` when diverged) -> `{ status: 'conflict', action: 'manual_review', requiresManualChoice: true }` (NEVER silent last-write-wins!).
   - Export `selectRollingBackupsToKeep(snapshots: readonly RollingBackupSnapshotMeta[], maxRetained = 5): RollingBackupRetentionResult`: sort descending by `createdAt` (then `id` tie-breaker), retain first `maxRetained`, return `keptIds` and `evictedIds`.
3. Update `core/index.ts` exporting `./ops/workspaceSync.js`.
4. Create `core/ops/workspaceSync.test.ts` (required `S-COVERAGE` colocated test):
   - Load `fixtures/oracles/wave11/wave11_sync_oracle.json` and assert exact match for `manifestChecksumVectors` (`canonicalString`, `expectedSha256` on primary & reordered keys, `expectedTamperedSha256`), ALL 5 `conflictResolutionVectors`, and `rollingBackupRetentionVectors` (`keptIds`, `evictedIds`), plus invalid input negative tests.

### Verification Command
`rm -f bun.lock && npx tsc --noEmit && npx vitest run core/ops/workspaceSync.test.ts && npm run verify:fast`

---

## §WI-0100B · Migration `0043_wave11_sync.sql`, Privacy Registry, Schema Parity & Repository

- **Depends On**: `WI-0099B`, `WI-0100A`

### Exact Target File Paths & Exports
1. Create `db/migrations/0043_wave11_sync.sql`:
   - Table `#84 workspace_sync_envelope`: `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `user_uid text NOT NULL`, `schema_version integer NOT NULL CHECK (schema_version >= 1)`, `payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$')`, `manifest_json text NOT NULL`, `encrypted_payload text NOT NULL`, `updated_at timestamptz NOT NULL DEFAULT now()`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`.
   - Table `#85 workspace_backup_snapshot`: `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `user_uid text NOT NULL`, `snapshot_sha256 text NOT NULL CHECK (snapshot_sha256 ~ '^[0-9a-f]{64}$')`, `snapshot_json text NOT NULL`, `label text NOT NULL`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`.
   - Table `#86 ai_chat_thread`: `id uuid PRIMARY KEY`, `thread_id text NOT NULL`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `user_uid text NOT NULL`, `messages_json text NOT NULL`, `updated_at timestamptz NOT NULL DEFAULT now()`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, thread_id)`, `UNIQUE (company_id, id)`.
2. Modify `server/db/migrate.ts`: register `'0043_wave11_sync.sql': "SELECT to_regclass('public.workspace_sync_envelope') AS reg"`.
3. Modify `shared/privacy.ts`: add `'workspace_sync_envelope'`, `'workspace_backup_snapshot'`, and `'ai_chat_thread'` (`'system'` / PII column overrides as appropriate so `shared/privacy.test.ts` covers 100% of columns!).
4. Run `npx tsx scripts/schema-parity.ts --update` to refresh `db/schema.snapshot.json` (`86` base tables).
5. Create `server/db/repositories/wave11Sync.ts`:
   - Export `getLatestWorkspaceEnvelope`, `upsertWorkspaceEnvelope`, `recordWorkspaceBackupSnapshot` (enforcing `selectRollingBackupsToKeep(..., 5)` retention cleanup inside the same transaction!), `listWorkspaceBackupSnapshots`, `getWorkspaceBackupSnapshotById`, `upsertAiChatThread`, and `listAiChatThreads`. Wrap writes in `db.transaction` + `appendAuditLog`.
6. Update `server/db/schema.test.ts` (assert `0043` tables `#84–#86`, SHA-256 CHECK rejection, cascade deletes) & `server/api/aiSuite.ts` (connect `ai_chat_thread` persistence via `wave11Sync` repository when `companyId` + `db` provided).

### Verification Command
`rm -f bun.lock && npx tsc --noEmit && npx vitest run server/db/schema.test.ts shared/privacy.test.ts server/wave11.test.ts && npm run verify:fast`
