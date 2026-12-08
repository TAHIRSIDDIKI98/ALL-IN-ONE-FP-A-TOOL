# Packet `FLASH-W11-FIX` — Wave 11 Defect Remediation (`WI-0105A` -> `WI-0105B`)

> **Executor**: **Gemini 3.5 Flash Lite** (`ROLE=EXECUTOR`) · **Target Queue**: `docs/EXECUTOR_LOG.md §1E` (`WI-0105A`, `WI-0105B`)
> **Authority**: `DEC-049` · `SPEC §13.1` · Neon `S-028` Audit Findings
> **Hard Rules**:
> - Extend existing suites **`server/wave11.test.ts`** and **`src/wave11.test.tsx`** + **`src/spine.test.tsx`** — do NOT create unnecessary extra test files (keeps `npm run verify < 60s`).
> - Zero `any`, zero `@ts-ignore`/`eslint-disable`, zero `console.*`, zero `TODO`/`FIXME`, zero `.rounded-full` pills (`TASTE1`), zero extra `<h1>` tags (`U1`), zero 8th routes (`DEC-015`).
> - Never edit forbidden files (`SC7`): `scripts/*`, `SESSION_START.md`, `docs/WORK_PLAN.*`, `docs/SCOPE_REGISTER.md`, `fixtures/oracles/**`, `package*.json`, `.github/workflows/*`, `AGENTS/GEMINI/CLAUDE.md`.
> - **DO NOT WAIT FOR NEON BETWEEN WI-0105A AND WI-0105B.** Execute both sequentially, run `npm run verify:fast`, update `docs/EXECUTOR_LOG.md`, then continue directly to `docs/packets/FLASH-WIN11-READY.md`.

---

## §WI-0105A — Remediate `server/api/aiSuite.ts`, `server/app.ts` & `server/db/repositories/wave11Sync.ts`

### 1. Exact Bugs to Fix
1. **`server/app.ts` (`registerAiSuiteRoutes` deps wiring, ~line 939)**:
   - Currently `requireCompanyActor` awaits `requireCompanyActor(req)` without saving `actor.userId` onto `req`, causing `aiSuite.ts:112` (`(req as unknown as { userUid?: string }).userUid`) to NEVER match and silently skip `ai_chat_thread` persistence.
   - Fix `server/app.ts`:
     ```ts
     const actor = await requireCompanyActor(req);
     (req as unknown as { actorUserId?: string }).actorUserId = actor.userId;
     ```
2. **`server/db/repositories/wave11Sync.ts` (`listAiChatThreads`, ~line 188)**:
   - Update SQL `WHERE` clause to filter out reserved system threads:
     `WHERE company_id = $1 AND thread_id NOT LIKE '__sys:%'`
   - That guarantees future `WI-0107C` custom KPI storage (`'__sys:custom_kpis'`) never pollutes Copilot thread history.
3. **`server/api/aiSuite.ts`**:
   - **Remove `'test-api-key'` fallback**: If `process.env['GEMINI_API_KEY']` is missing/empty outside `NODE_ENV === 'test'`, throw `new AppError('INTERNAL_ERROR', { status: 503, userMessage: 'AI service key (GEMINI_API_KEY) is not configured.' })` (check exact `AppError` constructor in `shared/errors.ts` — use `'INTERNAL_ERROR'` or `'AI_UNAVAILABLE'` with clean status override or existing catalog code; inspect `shared/errors.ts` first!).
   - **Remove silent `'Mock AI response to: ...'` production fallback**: Only allow deterministic mock responses when explicit test mode (`NODE_ENV === 'test'`) and no real key is configured; outside test, surface Gemini SDK errors cleanly through `next(err)` (`AI6` fail-closed).
   - **Fix `actorUserId` lookup on `/api/ai/chat`**: Read `(req as unknown as { actorUserId?: string }).actorUserId` (only call `upsertAiChatThread` when we have a real UUID from `actorUserId`; verify UUID format so FK constraint on `ai_chat_thread.user_id -> app_user(id)` never receives a non-UUID string!).
   - **Harden `/api/ai/analyze-document`**: Support optional `companyId` with `requireCompanyActor`, remove silent `let analysis = 'Document analysis complete.'` catch swallow outside `NODE_ENV === 'test'`, and ALWAYS prefix response with disclosure `'AI-drafted — verify before use'`.
   - **Harden `/api/ai/decisions` & `/api/ai/search`**:
     - Support optional `companyId` with `requireCompanyActor`.
     - In `/api/ai/decisions`, do NOT swallow errors into `{ score: 0.95, decision: 'approved' }` outside test mode (`AI6`).
     - In `/api/ai/search`, replace `const scoredCorpus = body.corpus.map((text) => ({ text, score: 0.9 }));` with real deterministic normalized TF/token-overlap cosine/Jaccard scoring in `0.0000`..`1.0000` ranked descending, AND return `{ results, disclosure: 'AI-drafted — verify before use' }`!

### 2. Required Verification (`server/wave11.test.ts`)
Add/strengthen test cases in `server/wave11.test.ts` tagged `WI-0105A`:
- Outside test key stub (`GEMINI_API_KEY=''` with mocked non-test guard or explicit missing-key test helper) returns `503` / explicit error instead of `'Mock AI response'`.
- `POST /api/ai/chat` with `companyId` + `threadId` actually persists to `ai_chat_thread` with real `app_user.id` UUID, AND `GET /api/ai/threads/:companyId` returns it while hiding `'__sys:custom_kpis'`.
- `POST /api/ai/search` ranks higher-relevance corpus documents strictly higher than unrelated documents (never flat `0.9` for all items).
- `POST /api/ai/analyze-document` & `POST /api/ai/decisions` enforce `401` unauth and `403` foreign `companyId`.

---

## §WI-0105B — Remediate Cloud Sync, Drive SHA-256 & 7-Spine UI Panels

### 1. Exact Bugs to Fix
1. **`src/services/cloudSyncService.ts` (~line 28)**:
   - Remove hardcoded `'users/current-user/workspaces/...'`. Accept `uid: string` (or resolve from authenticated Firebase `auth.currentUser?.uid`) and refuse sync (`throw new Error('AUTH_UID_REQUIRED')`) when unauthenticated instead of writing to `'current-user'`.
2. **`src/services/googleDriveSync.ts`**:
   - Ensure `writeAppDataEnvelope` / `uploadVisibleBackupSnapshot` always computes a valid 64-hex SHA-256 via `crypto.subtle.digest('SHA-256', ...)` (using canonical sorted JSON bytes) whenever `(envelope as ...).sha256` is absent, instead of falling back to `''`.
   - Ensure `readAppDataEnvelope` and visible Drive restore helper verify digest parity cleanly.
3. **`src/components/CloudDriveSyncPanel.tsx`**:
   - Remove unused imports (`readAppDataEnvelope`, `writeAppDataEnvelope`, `saveLocalEnvelope` if unused — actually wire them cleanly!).
   - Replace every swallowed `catch (err) { void err; }` (lines ~45, ~56, ~129) with explicit user-visible error banner + retry button (`U8` exact-action error state).
   - Add real `"Pull from Drive AppData"` action calling `readAppDataEnvelope` alongside Push & `"Create Drive Backup"` (`5-snapshot` folder retention indicator).
4. **`src/components/SpreadsheetAddinPanel.tsx`** (`/model-grid?tab=planning`):
   - Mount live Google Sheets controls reusing `src/services/googlePicker.ts` and `src/services/googleSheetsClient.ts`:
     - `"Pick Google Sheet"` button invoking keyless Picker (`buildPickerConfig`), storing selected `spreadsheetId` & `title` in component state.
     - Dynamic tab dropdown populated from `fetchSpreadsheetMetadata(token, spreadsheetId)` (`"Summary P&L"`, etc. — NEVER hardcoding `'Sheet1'`).
     - `"Push Grid to Google Sheet"` and `"Pull Sheet Tabs"` actions wired with Bearer token from memory (`getCachedGoogleAccessToken()`), error banner if token missing (`"Connect Google Workspace scope"` incremental trigger).
5. **`src/components/AiIntelligencePanel.tsx`** (`/statements?tab=ai`):
   - Mount persisted Copilot chat thread selector + history (`GET /api/ai/threads/:companyId` + `POST /api/ai/chat`) and a 20MB document upload control (`<input type="file" ... />` -> `POST /api/ai/analyze-document`) displaying `"AI-drafted — verify before use"` disclosure (`AID1`).

### 2. Required Verification (`src/wave11.test.tsx` + `src/spine.test.tsx`)
Add/strengthen cases in `src/wave11.test.tsx`:
- `cloudSyncService.ts` uses actual authenticated `uid` (rejects empty `uid`, never uses `'current-user'`).
- `googleDriveSync.ts` produces non-empty 64-hex SHA-256 when `sha256` omitted.
- `CloudDriveSyncPanel` renders explicit error state on failure (never silently swallowed) and triggers Drive pull/push handlers.
- `SpreadsheetAddinPanel` renders `"Pick Google Sheet"` + dynamic tab selector (`"Summary P&L"`) with zero `.rounded-full` pills.
- `AiIntelligencePanel` renders Copilot thread history, document upload analyzer, `"AI-drafted — verify before use"` banner, single `<h1>` preserved on page.

### 3. Batch Exit for `FLASH-W11-FIX`
- Run: `npx tsc --noEmit && npx vitest run server/wave11.test.ts src/wave11.test.tsx src/spine.test.tsx && npm run verify:fast`
- Update `docs/EXECUTOR_LOG.md §1E` (`WI-0105A`, `WI-0105B` -> `EXISTS_UNVERIFIED`) + append §2 entries, then proceed IMMEDIATELY to **`docs/packets/FLASH-WIN11-READY.md`**.
