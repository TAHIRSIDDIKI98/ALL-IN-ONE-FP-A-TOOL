# Wave 11 Dispatch Packet 3 (`WI-0103A`–`WI-0104B`, `DEC-048`)

> **Executor**: Gemini 3.5 Flash Lite (`ROLE=EXECUTOR`) · Follow `docs/EXECUTOR_PLAYBOOK.md` (Recipe G + §4 Self-Check).
> **Rules**: Preserve exact 7 spine routes (`DEC-015`), single `<h1>`, zero `.rounded-full` status pills (`TASTE1`), zero `any`, zero `console.*`, zero secrets (`AIza...`, `GEMINI_API_KEY`, DB DSNs) in `src/` or `api/`.

---

## §WI-0103A · Keyless Google Picker (`ancestorOrigins`) & Dynamic Sheets Metadata I/O

- **Depends On**: `WI-0099A`, `WI-0100A`
- **Oracle**: `fixtures/oracles/wave11/wave11_sync_oracle.json#sheetsSerializationVectors`

### Exact Target File Paths & Exports
1. Create `src/services/googlePicker.ts`:
   - Export `resolvePickerOrigin(loc?: Pick<Location, 'origin' | 'ancestorOrigins'>): string` checking `window.location.ancestorOrigins?.[0] ?? window.location.origin` cleanly.
   - Export `buildPickerConfig(accessToken: string, origin: string)` constructing keyless Picker configuration (`oauthToken: accessToken`, `origin`, Spreadsheet mimeTypes `application/vnd.google-apps.spreadsheet`) — **ZERO** `developerKey` / `AIza...` fields!
   - Export `openGoogleSpreadsheetPicker(...)` supporting clean browser GAPI load + injected test adapter so it is 100% unit-testable without global network scripts.
2. Create `src/services/googleSheetsClient.ts`:
   - Export `fetchSpreadsheetMetadata(spreadsheetId: string, accessToken: string, fetchImpl?: typeof fetch): Promise<{ spreadsheetId: string; title: string; tabs: SheetsTabMetadata[] }>` calling `GET https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=properties.title,sheets.properties` with `Bearer` header FIRST!
   - Export `readSheetTabValues(spreadsheetId: string, tabTitle: string, accessToken: string, fetchImpl?: typeof fetch): Promise<string[][]>` URL-encoding real `tabTitle` (NEVER `'Sheet1'`!).
   - Export `writeCanonicalTabsToSpreadsheet(spreadsheetId: string, tabs: readonly SheetsTabPayload[], accessToken: string, fetchImpl?: typeof fetch)` verifying spreadsheet metadata first, resolving/appending missing tab names, and pushing decimal-string cell matrices matching `sheetsSerializationVectors` (`"Summary P&L"`, `"KPI Matrix"`, exact decimal strings `'125000.00'`, `'n/m'`).
3. Extend `src/wave11.test.tsx`:
   - Assert `buildPickerConfig` uses `ancestorOrigins` origin when nested in iframe and has ZERO `developerKey`.
   - Assert `fetchSpreadsheetMetadata` & write flow against `sheetsSerializationVectors`: uses discovered `"Summary P&L"` tab title, never `'Sheet1'`, sends `Bearer` header, and preserves exact string decimals.

### Verification Command
`rm -f bun.lock && npx tsc --noEmit && npx vitest run src/wave11.test.tsx && npm run verify:fast`

---

## §WI-0103B · Wave 11 UI Integration Inside Existing 7 Spine Routes

- **Depends On**: `WI-0101B`, `WI-0102B`, `WI-0103A`
- **Hard Guardrails**: Exact 7 routes under `src/pages/` (`DEC-015`), single `<h1>` per page (`U1`), zero `.rounded-full` status pills (`TASTE1`), zero dead `<button>`s (every button has `type="submit"` in form or non-empty `onClick`), zero client money math.

### Exact Target File Paths & Exports
1. Create `src/components/CloudDriveSyncPanel.tsx` and mount inside `src/pages/SetupWizardPage.tsx` (`/setup`):
   - Renders 3-layer sync status (`IndexedDB`, `Cloud SQL / Firestore`, `Google Drive appDataFolder`), explicit `conflict` resolution selector (`Keep Local` / `Pull Cloud` / `Manual Review`), Drive scope connect button (`requestGoogleWorkspaceScopes`), manual Sync Push/Pull buttons, and `"FP&A App"` 5-snapshot backup list + Create/Restore controls.
   - Implements explicit `loading`, `empty`, `error` (retry), `conflict`, and `populated` states; uses `<h2>`/`<h3>` only; zero `.rounded-full` pills.
2. Modify `src/components/SpreadsheetAddinPanel.tsx` (`/model-grid?tab=planning`):
   - Add `"Pick & Sync Google Sheet"` section calling `openGoogleSpreadsheetPicker` -> `fetchSpreadsheetMetadata` -> dynamic tab `<select>` populated from `sheets.properties` -> real `"Pull Sheet Tab"` & `"Push Statements Tab"` handlers (`onClick`).
3. Modify `src/components/AiIntelligencePanel.tsx` (`/statements?tab=ai`):
   - Wire grounded Gemini Copilot chat UI (`/api/ai/chat`), persisted `ai_chat_thread` history selector (`/api/ai/threads/:companyId`), and 20MB PDF/XLSX attachment input calling `/api/ai/analyze-document` (encoding file base64 safely via FileReader, showing typed error if file >20MB).
   - Render mandatory `"AI-drafted — verify before use"` disclosure banner (`AID1`).
4. Extend `src/wave11.test.tsx` & `src/spine.test.tsx`:
   - `renderToStaticMarkup` + interaction handler tests for `CloudDriveSyncPanel` inside `SetupWizardPage`, Google Picker/Sheets controls inside `SpreadsheetAddinPanel`, and grounded Copilot chat + 20MB analysis + `"AI-drafted — verify before use"` inside `AiIntelligencePanel`; assert zero `.rounded-full` pills and single `<h1>` per page.

### Verification Command
`rm -f bun.lock && npx tsc --noEmit && npx vitest run src/wave11.test.tsx src/spine.test.tsx src/planning.test.tsx && npm run verify:fast`

---

## §WI-0104A · Stateless Vercel `/api/index.ts` Adapter & Warm Pool Handling

- **Depends On**: `WI-0100B`, `WI-0101B`

### Exact Target File Paths & Exports
1. Create `api/index.ts`:
   - Import `createSpineApp` from `../server/app.js` and `createDatabase` / `createPostgresPool` helpers cleanly; cache the initialized Express `app` promise at module scope across warm Vercel serverless invocations (so `/api/*` requests reuse the DB pool rather than creating a new pool on every request!).
   - Export default handler `(req, res) => ...` forwarding `(req, res)` to the cached Express app, catching missing required environment config cleanly with typed JSON `500`/`503` (zero raw stack trace or secret leakage).
   - **CRITICAL**: **NEVER** call `app.listen()` inside `api/index.ts`, enforce strict TypeScript (`no any`, `no console.*`, zero empty `catch {}`, zero hardcoded secrets), because root `api/` sits outside `PRODUCT_DIRS`.
2. Modify `vercel.json`:
   - Point `@vercel/node` build + `/api/(.*)` rewrite/route cleanly to `api/index.ts` (preserving SPA fallback `/(.*)` -> `/index.html`).
3. Extend `server/wave11.test.ts`:
   - Invoke `api/index.ts` default handler with synthetic `req`/`res` hitting `/api/healthz` (or `/api/...` routes) and assert warm-cache reuse + zero `listen()` call + `vercel.json` points `/api/(.*)` -> `api/index.ts`.

### Verification Command
`rm -f bun.lock && npx tsc --noEmit && npx vitest run server/wave11.test.ts && npm run verify:fast`

---

## §WI-0104B · Full Wave 11 Parity Verification & Exit Gate Review (`docs/wave11-gate-review.md`)

- **Depends On**: `WI-0103B`, `WI-0104A`

### Exact Target File Paths & Exports
1. Consolidate end-to-end Wave 11 checks in `server/wave11.test.ts` and `src/wave11.test.tsx`:
   - Re-verify all `fixtures/oracles/wave11/wave11_sync_oracle.json` vectors, DB migration `0043` (`86` base tables + `5` BI views), AI Suite auth/grounding/20MB limit, Drive AppData + 5-snapshot pruning, Picker `ancestorOrigins` + metadata-first Sheets tabs, UI 7-route/zero-pill checks, and `api/index.ts` Vercel handler.
2. Create `docs/wave11-gate-review.md`:
   - Include prominent `UNMET` Owner/External gates banner (`15` prior `OWNER`/`EXTERNAL` gates remain `UNMET`), real pasted `tsc --noEmit`, `verify:fast`, `npx vitest run`, `secret-scan`, `schema-parity`, and Wave 11 deliverables matrix (`WI-0099A`–`WI-0104B` marked `EXISTS_UNVERIFIED` awaiting Neon audit).
   - **BANNED PHRASES** (`generate-docs.mjs`): NEVER write `Feature Complete`, `Production-Ready`, `v1.0.0-rc*`, `Coverage: 100%`, or `SOC 2 Type II Certified`.
3. Leave `docs/CLAIMS.json` as `{}`, write `docs/handover/H-<nnn>.md` (`<= 2048` bytes), append `docs/SESSION_LOG.md`, and run final checks before stopping!

### Verification Command
`rm -f bun.lock && npm run typecheck && npm run verify:fast && npx vitest run core/ops/workspaceSync.test.ts server/wave11.test.ts src/wave11.test.tsx && node scripts/secret-scan.mjs && node scripts/session-contract.mjs`
