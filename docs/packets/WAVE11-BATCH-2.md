# Wave 11 Dispatch Packet 2 (`WI-0101A`–`WI-0102B`, `DEC-048`)

> **Executor**: Gemini 3.5 Flash Lite (`ROLE=EXECUTOR`) · Follow `docs/EXECUTOR_PLAYBOOK.md` (Recipe G + §4 Self-Check).
> **Rules**: Zero `any`, zero `console.*`, zero empty `catch {}`, zero URL token query params, and NEVER touch `SC7` forbidden files (`scripts/*`, `fixtures/oracles/**`, `firebase*`, `package*.json`).

---

## §WI-0101A · Browser IndexedDB Local-First Store & Mutation Outbox

- **Depends On**: `WI-0100A`

### Exact Target File Paths & Exports
1. Create `src/services/localWorkspaceStore.ts`:
   - Implement IndexedDB wrapper (DB name `'onefpa_workspace_v1'`, object stores `'envelopes'`, `'outbox'`, `'ai_threads'`) with clean in-memory fallback map when `typeof indexedDB === 'undefined'` (SSR/Node/JSDOM Vitest).
   - Export:
     - `saveLocalEnvelope(companyId: string, envelope: WorkspaceEnvelope, sha256: string): Promise<{ companyId: string; sha256: string; updatedAt: string }>`
     - `loadLocalEnvelope(companyId: string): Promise<{ companyId: string; envelope: WorkspaceEnvelope; sha256: string; updatedAt: string } | null>`
     - `enqueueLocalMutation(item: { id: string; companyId: string; kind: string; payloadJson: string; createdAt: string }): Promise<void>`
     - `listPendingMutations(companyId: string): Promise<Array<{ id: string; companyId: string; kind: string; payloadJson: string; createdAt: string }>>`
     - `clearPendingMutation(id: string): Promise<void>`
     - `saveCachedAiThread(thread: AiChatThread): Promise<void>`
     - `listCachedAiThreads(companyId: string): Promise<AiChatThread[]>`
   - **SECURITY**: Reject saving keys named `accessToken`, `refreshToken`, `oauthToken`, or `secret` inside envelopes/outbox items.
2. Extend `src/wave11.test.tsx`:
   - Verify round-trip persistence across reads/writes (`saveLocalEnvelope` / `loadLocalEnvelope`), FIFO outbox queue (`enqueueLocalMutation` / `clearPendingMutation`), cached AI thread retrieval, and fallback determinism without throwing when `indexedDB` is absent.

### Verification Command
`rm -f bun.lock && npx tsc --noEmit && npx vitest run src/wave11.test.tsx && npm run verify:fast`

---

## §WI-0101B · 3-Layer Sync HTTP Routes (`status/push/pull`) & Cloud SQL/Firestore Adapter

- **Depends On**: `WI-0100B`, `WI-0101A`
- **Oracle**: `fixtures/oracles/wave11/wave11_sync_oracle.json`

### Exact Target File Paths & Exports
1. Modify `server/app.ts` (follow Recipe C & `/desktop/sync/*` RBAC patterns):
   - Add `GET /api/companies/:companyId/workspace-sync/status` (`requireAuth`, `requireCompanyActor` reader+). Accepts optional `?localSha256=&driveSha256=`, runs `verifyCompanyAuditLog` + `evaluateThreeLayerSync`, returns `{ status, action, requiresManualChoice, cloudSha256, schemaVersion, updatedAt }`.
   - Add `POST /api/companies/:companyId/workspace-sync/push` (`requireAuth`, `requireCompanyActor(db, { roles: ['owner', 'editor'] })`, `standardJson`):
     - Validates body via Zod (`envelope`, `baseSha256`, `driveSha256`, `resolution?`).
     - Rejects broken `audit_log` chain (`409 AUDIT_CHAIN_BROKEN`).
     - Rejects diverged conflict without explicit `resolution` (`409 SYNC_CONFLICT_MANUAL_REVIEW`).
     - Rejects invalid checksum (`422 SNAPSHOT_CHECKSUM_MISMATCH`) when claimed SHA-256 differs from `computeEnvelopeSha256(envelope)`.
     - Persists envelope & appends `workspace.sync_pushed` to `audit_log`.
   - Add `POST /api/companies/:companyId/workspace-sync/pull` (`requireAuth`, `requireCompanyActor(db, { roles: ['owner', 'editor'] })`): fetches latest canonical envelope, checks audit chain, returns canonical envelope + `sha256` + `manifestJson`, logs `workspace.sync_pulled`.
   - Add `GET /api/ai/threads/:companyId` (`requireAuth`, `requireCompanyActor`) returning persisted `ai_chat_thread` rows for the company.
2. Modify `src/api/client.ts`:
   - Add typed methods: `getWorkspaceSyncStatus(companyId, query?)`, `pushWorkspaceSync(companyId, body)`, `pullWorkspaceSync(companyId)`, `listWorkspaceBackups(companyId)`, `createWorkspaceBackup(companyId, body)`, `restoreWorkspaceBackup(companyId, body)`, `listAiChatThreads(companyId)`.
3. Create `src/services/cloudSyncService.ts`:
   - Orchestrate `localWorkspaceStore` (Layer 1) + backend Cloud SQL `/workspace-sync/*` API (Layer 2) + Firestore `/users/{uid}` metadata doc sync (Layer 2b using `firestoreDb` and `handleFirestoreError` from `src/lib/firebase.ts`, degrading gracefully offline).
4. Extend `server/wave11.test.ts` & `src/wave11.test.tsx`:
   - Backend tests: `401` unauth, `403` foreign tenant, `403` viewer push, `409 SYNC_CONFLICT_MANUAL_REVIEW` on divergence, `409 AUDIT_CHAIN_BROKEN` on broken chain, `422` checksum tamper, valid push + pull + `verifyCompanyAuditLog`.
   - Client tests: `cloudSyncService` ties conflict states cleanly & falls back safely when Firestore offline.

### Verification Command
`rm -f bun.lock && npx tsc --noEmit && npx vitest run server/wave11.test.ts src/wave11.test.tsx && npm run verify:fast`

---

## §WI-0102A · Google Drive Hidden `appDataFolder` Envelope Sync

- **Depends On**: `WI-0100A`, `WI-0101B`

### Exact Target File Paths & Exports
1. Create `src/services/googleDriveSync.ts` (first half — AppData envelope sync):
   - Use injected or global `fetch` + `getCachedGoogleAccessToken()` strictly via `Authorization: Bearer <token>` header (**NEVER** put `access_token=` in URLs!).
   - Export `readAppDataEnvelope(companyId: string, fetchImpl?: typeof fetch): Promise<{ fileId: string; envelope: WorkspaceEnvelope; sha256: string } | null>` querying `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=...&fields=files(id,name,modifiedTime)` then fetching `alt=media`.
   - Export `writeAppDataEnvelope(companyId: string, envelope: WorkspaceEnvelope, expectedRemoteSha256?: string | null, fetchImpl?: typeof fetch): Promise<{ fileId: string; sha256: string }>`:
     - Computes digest cleanly; checks existing `appDataFolder` file if `expectedRemoteSha256` provided and throws/flags typed `SYNC_CONFLICT_MANUAL_REVIEW` error on mismatch instead of overwriting!
     - Uses Drive multipart upload (`PATCH` for update, `POST` with `parents: ['appDataFolder']` for create).
2. Extend `src/wave11.test.tsx`:
   - Test with mocked `fetch`: missing token fails with typed re-auth prompt;Bearer header asserted (`!url.includes('access_token')`); create vs update multipart upload; conflict detected & blocked when remote `appDataFolder` SHA-256 differs from `expectedRemoteSha256`.

### Verification Command
`rm -f bun.lock && npx tsc --noEmit && npx vitest run src/wave11.test.tsx && npm run verify:fast`

---

## §WI-0102B · Visible `"FP&A App"` Folder & 5-Snapshot Rolling Retention

- **Depends On**: `WI-0102A`
- **Oracle**: `fixtures/oracles/wave11/wave11_sync_oracle.json#rollingBackupRetentionVectors`

### Exact Target File Paths & Exports
1. Modify `server/app.ts`:
   - Add `GET /api/companies/:companyId/workspace-sync/backups` (`requireAuth`, `requireCompanyActor`).
   - Add `POST /api/companies/:companyId/workspace-sync/backups` (`requireAuth`, `requireCompanyActor(db, { roles: ['owner', 'editor'] })`) validating canonical JSON + SHA-256, persisting snapshot, automatically pruning snapshots beyond 5 newest via `selectRollingBackupsToKeep(..., 5)`, and logging `workspace.backup_created`.
   - Add `POST /api/companies/:companyId/workspace-sync/backups/restore` (`requireAuth`, `requireCompanyActor(db, { roles: ['owner', 'editor'] })`) verifying `snapshotSha256` matches payload SHA-256 (`422 SNAPSHOT_CHECKSUM_MISMATCH` on tamper!) and logging `workspace.backup_restored`.
2. Extend `src/services/googleDriveSync.ts`:
   - Export `ensureFpaAppDriveFolder(fetchImpl?: typeof fetch): Promise<string>` searching `name='FP&A App' and mimeType='application/vnd.google-apps.folder' and trashed=false` and creating it if absent.
   - Export `uploadRollingDriveBackup(companyId: string, label: string, snapshotJson: string, sha256: string, fetchImpl?: typeof fetch): Promise<{ uploadedFileId: string; retainedIds: string[]; evictedIds: string[] }>` uploading timestamped backup JSON into `"FP&A App"`, listing snapshots sorted newest-first, calling `selectRollingBackupsToKeep` (max 5), and deleting evicted remote file IDs (`DELETE https://www.googleapis.com/drive/v3/files/{id}`).
3. Extend `server/wave11.test.ts` & `src/wave11.test.tsx`:
   - Server test: creating 6 backups retains exact 5 newest matching `rollingBackupRetentionVectors`; restore with tampered `snapshotSha256` -> `422 SNAPSHOT_CHECKSUM_MISMATCH`; viewer -> `403`.
   - Client test: `uploadRollingDriveBackup` creates/reuses `"FP&A App"` folder, keeps 5 newest backups, and invokes `DELETE` on evicted 6th oldest snapshot.

### Verification Command
`rm -f bun.lock && npx tsc --noEmit && npx vitest run server/wave11.test.ts src/wave11.test.tsx && npm run verify:fast`
