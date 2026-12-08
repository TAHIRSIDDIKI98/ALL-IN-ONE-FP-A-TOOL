# OneFP&A — Wave 11 & Wave 12 Polish Gate Review (`docs/wave11-gate-review.md`, `DEC-048`, `DEC-049`)

> **Status**: `EXISTS_UNVERIFIED` · **Neon Audit**: `PENDING_NEON_AUDIT` (`S-030`)
> **Scope**: Wave 11 Google Workspace, 3-Layer Sync, AI Suite & Vercel (`WI-0099A`–`WI-0104B`) + Wave 12 Remediation & FP&A Polish (`WI-0105A`–`WI-0105B`, `WI-0107A`–`WI-0107C`).

---

## 🛑 UNMET OWNER / EXTERNAL GATES BANNER
> **NOTICE**: The following **15** Owner/External verification gates remain **`UNMET`** and require explicit human/owner sign-off or external API provisioning before deployment:
> `WI-0057-EXT`, `WI-0058-EXT`, `WI-0059-OWN`, `WI-0065-EXT`, `WI-0069-OWN`, `WI-0075-EXT`, `WI-0076-EXT`, `WI-0077-OWN`, `WI-0078-OWN`, `WI-0080-EXT`, `WI-0087-EXT`, `WI-0088-OWN`, `WI-0093-OWN`, `WI-0094-OWN`, `WI-0098-OWN`.

---

## §1 · Technical Evidence Baseline (`S-029` Post-Wave 12 Run)

### 1. TypeScript Compilation & Verification Gates
- `npx tsc --noEmit` -> **0 errors**
- `npx tsc -p tsconfig.server.json --noEmit` -> **0 errors**
- `rm -f bun.lock && npm run verify:fast` -> **15/15 fast checks green** (`14506ms`)
- `rm -f bun.lock && npm run verify` -> **17/17 gates green** in **`53973ms` (`<60000ms` budget, 0 secrets)**

### 2. Vitest Test Suite Execution (Verbatim `S-029`)
- Core sync tests (`core/ops/workspaceSync.test.ts`): **3/3 passed** against `wave11_sync_oracle.json`.
- Core planning sensitivity tests (`core/planning/planning.test.ts`): **9/9 passed** against `fpa_polish_oracle.json` (`sensitivitySliderVectors`).
- Core custom KPI AST tests (`core/metrics/metrics.test.ts`): **6/6 passed** against `fpa_polish_oracle.json` (`customKpiFormulaVectors`).
- Server Wave 11 & Wave 12 tests (`server/wave11.test.ts`): **9/9 passed** (fail-closed AI key `503`, real `app_user.id` UUID chat threads, `__sys:` thread filtering, tenant checks, 3-Layer Sync push/pull/backups, AI extract-budget USD/JPY, sensitivity preview tie-out, custom KPI RBAC/422/`#86` persistence).
- Client Wave 11 & Wave 12 UI tests (`src/wave11.test.tsx`): **10/10 passed** (Memory-only OAuth, IDB outbox, WebCrypto SHA-256 Drive sync, Google Picker/Sheets tabs, AI document-to-budget extract & review UI, Custom KPI Formula Builder with viewer read-only mode & `'n/m'`).
- Client Planning UI tests (`src/planning.test.tsx`): **36/36 passed** (includes `WI-0107B` `SensitivitySlidersPanel` SSR, zero client math, zero `.rounded-full`, single `<h1>` contract).

### 3. Database & Schema Parity
- Migration `0043_wave11_sync.sql` applied cleanly.
- Schema Snapshot (`db/schema.snapshot.json`): **86 base SQL tables + 5 BI star-schema views / 969 columns** (schema table count frozen across Wave 12; custom KPI formulas persist in `#86 ai_chat_thread` under `thread_id = '__sys:custom_kpis'` hidden from `/api/ai/threads/:companyId`).
- Privacy Registry (`shared/privacy.ts`): All Wave 11 tables (`workspace_sync_envelope`, `workspace_backup_snapshot`, `ai_chat_thread`) registered with strict data classification.

---

## §2 · Wave 11 & Wave 12 Deliverables Matrix

| WI ID | Title | Status | Session | Account | Neon Audit |
|---|---|---|---|---|---|
| `WI-0099A` | Google Auth Convergence & Memory-Only OAuth | `EXISTS_UNVERIFIED` | `S-026` | `A` | `PENDING_NEON_AUDIT` |
| `WI-0099B` | Gemini AI Suite Auth, 20MB Limit & Grounding *(fixed by `WI-0105A`)* | `EXISTS_UNVERIFIED` | `S-026/S-029` | `A` | `PENDING_NEON_AUDIT` |
| `WI-0100A` | Pure 3-Layer Sync & Rolling Retention Kernel | `EXISTS_UNVERIFIED` | `S-026` | `A` | `PENDING_NEON_AUDIT` |
| `WI-0100B` | Migration `0043_wave11_sync.sql`, Privacy & Repo | `EXISTS_UNVERIFIED` | `S-026` | `A` | `PENDING_NEON_AUDIT` |
| `WI-0101A` | IndexedDB Local-First Store & Mutation Outbox | `EXISTS_UNVERIFIED` | `S-027` | `A` | `PENDING_NEON_AUDIT` |
| `WI-0101B` | 3-Layer Sync HTTP Routes & Cloud/Firestore Sync *(fixed by `WI-0105B`)* | `EXISTS_UNVERIFIED` | `S-027/S-029` | `A` | `PENDING_NEON_AUDIT` |
| `WI-0102A` | Google Drive Hidden `appDataFolder` Sync *(fixed by `WI-0105B`)* | `EXISTS_UNVERIFIED` | `S-027/S-029` | `A` | `PENDING_NEON_AUDIT` |
| `WI-0102B` | Visible `"FP&A App"` Folder & 5-Snapshot Retention *(fixed by `WI-0105B`)* | `EXISTS_UNVERIFIED` | `S-027/S-029` | `A` | `PENDING_NEON_AUDIT` |
| `WI-0103A` | Keyless Google Picker & Dynamic Sheets Tabs I/O | `EXISTS_UNVERIFIED` | `S-027` | `A` | `PENDING_NEON_AUDIT` |
| `WI-0103B` | Wave 11 UI Panels Inside 7 Spine Routes *(fixed by `WI-0105B`)* | `EXISTS_UNVERIFIED` | `S-027/S-029` | `A` | `PENDING_NEON_AUDIT` |
| `WI-0104A` | Stateless Vercel `/api/index.ts` & Warm Pool | `EXISTS_UNVERIFIED` | `S-027` | `A` | `PENDING_NEON_AUDIT` |
| `WI-0104B` | Wave 11 Integration Parity & Gate Review *(re-audited via `WI-0108`)* | `EXISTS_UNVERIFIED` | `S-027/S-029` | `A` | `PENDING_NEON_AUDIT` |
| `WI-0105A` | Remediate AI Suite Key, Mock & `actorUserId` UUID | `EXISTS_UNVERIFIED` | `S-029` | `A` | `PENDING_NEON_AUDIT` |
| `WI-0105B` | Remediate Sync UID, Drive SHA-256 & 7-Spine UI | `EXISTS_UNVERIFIED` | `S-029` | `A` | `PENDING_NEON_AUDIT` |
| `WI-0107A` | AI Document-to-Budget Extract & Review (`/import`) | `EXISTS_UNVERIFIED` | `S-029` | `A` | `PENDING_NEON_AUDIT` |
| `WI-0107B` | Interactive Sensitivity Sliders (`/model-grid?tab=planning`) | `EXISTS_UNVERIFIED` | `S-029` | `A` | `PENDING_NEON_AUDIT` |
| `WI-0107C` | Custom KPI Formula Builder (`/statements?tab=dashboards`) | `EXISTS_UNVERIFIED` | `S-029` | `A` | `PENDING_NEON_AUDIT` |
| `WI-0108` | Final Gate Verification & Master Report Sync | `EXISTS_UNVERIFIED` | `S-029` | `A` | `PENDING_NEON_AUDIT` |
