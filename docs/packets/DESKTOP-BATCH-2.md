# Dispatch Packet — `DESKTOP-BATCH-2` (Wave 10: `WI-0097A`, `WI-0097B`, `WI-0098A`, `WI-0098B`)

- **Role**: Executor (**Gemini 3.5 Flash Lite**) · **Playbook**: `docs/EXECUTOR_PLAYBOOK.md` (Recipes A–F + §4 Zero-Omission Self-Check)
- **Authority**: `DEC-047`, `ADR-0006`, `MASTER_PROMPT.md` v1.5 (`§14.10`), `SPEC.md §11.5–§11.8`
- **Pre-Staged by Neon (`S-018`, `DEC-047`)**:
  - Table `#83 desktop_sync_checkpoint` (`0038_desktop_sync.sql`) ALREADY unlocked in `scripts/schema-scope.mjs`.
  - `'desktop-win'` ALREADY allowlisted in `scripts/repo-layout.test.ts`.
  - Golden oracle `fixtures/oracles/desktop/desktop_parity_oracle.json` ALREADY committed (**NEVER EDIT** `fixtures/oracles/**`, `SC7`!).
- **Final Wave**: Completing `WI-0098B` finishes ALL `39` Sandbox Agent WIs (`WI-0079A` -> `WI-0098B`), leaving all `15` `OWNER`/`EXTERNAL` gates (including `WI-0098-OWN`) honestly **`UNMET`**.

---

## §WI-0097A · Thin C# `.NET 9` Edge WebView2 Windows 11 Host & DPAPI Vault (`DESK1`, `SEC3`, `SEC4`)
1. **Create `desktop-win/OneFPA.Host/OneFPA.Host.csproj`**:
   - `<TargetFramework>net9.0-windows</TargetFramework>`, `<OutputType>WinExe</OutputType>`, `<UseWindowsForms>true</UseWindowsForms>`, `<EnableWindowsTargeting>true</EnableWindowsTargeting>`, `<Nullable>enable</Nullable>`, `<ImplicitUsings>enable</ImplicitUsings>`, `<TreatWarningsAsErrors>true</TreatWarningsAsErrors>`.
   - PackageReferences: `Microsoft.Web.WebView2` `1.0.2903.40`, `System.Security.Cryptography.ProtectedData` `9.0.0`.
   - Register `OneFPA.Host` and `OneFPA.Host.Tests` in `desktop-win/OneFPA.Desktop.sln`.
2. **Create C# Host Modules under `desktop-win/OneFPA.Host/`**:
   - `LoopbackSecurity.cs`:
     - `public static string GenerateDesktopToken()` using `RandomNumberGenerator.GetBytes(32)` -> lowercase 64-hex string (256-bit entropy).
     - `public static bool IsLoopbackOrigin(Uri uri, int expectedPort)`: returns `true` ONLY when `uri.Scheme == Uri.UriSchemeHttp && uri.Host == "127.0.0.1" && uri.Port == expectedPort`.
   - `SingleInstanceGuard.cs`:
     - Uses named Windows `Mutex(true, $"Local\\OneFPA_{hash}", out bool createdNew)` keyed on SHA-256 of normalized `dataDir`, implementing `IDisposable`.
   - `DpapiSecretVault.cs`:
     - Encrypts UTF-8 secret values using `ProtectedData.Protect(bytes, entropy, DataProtectionScope.CurrentUser)` and writes ONLY Base64 ciphertext inside `%LOCALAPPDATA%\OneFPA\vault.dat` — NEVER writes plaintext secrets (`DESK1`, `SEC4`).
     - Supports `SaveSecret(key, value)`, `ReadSecret(key)`, `DeleteSecret(key)`.
   - `NodeSidecarSupervisor.cs`:
     - Spawns bundled `node.exe` running `server/index.ts` (or compiled `dist/server/index.js`) with `ONEFPA_DESKTOP_MODE=1`, `PORT=0`, `ONEFPA_DATA_DIR=<workspaceDir>`, and `ONEFPA_DESKTOP_TOKEN=<token>`.
     - Reads stdout line-by-line until `ONEFPA_READY_URL=http://127.0.0.1:<port>` appears (with timeout).
     - On `DisposeAsync()` / window exit: signals graceful shutdown, waits up to `5000ms` for PGLite WAL flush (`exitCode == 0`), and only then kills child process tree if stuck.
   - `MainWindow.cs` & `Program.cs`:
     - WinForms host embedding `WebView2`, wiring `CoreWebView2.AddWebResourceRequestedFilter("http://127.0.0.1:*/*", CoreWebView2WebResourceContext.All)` to attach `X-OneFPA-Desktop-Token` ONLY when `LoopbackSecurity.IsLoopbackOrigin(uri, sidecar.Port)` is `true`!
3. **Create `desktop-win/OneFPA.Host.Tests/OneFPA.Host.Tests.csproj` & `HostSecurityTests.cs`**:
   - `<TargetFramework>net9.0-windows</TargetFramework>`, `<EnableWindowsTargeting>true</EnableWindowsTargeting>`, xUnit packages + `<ProjectReference Include="..\OneFPA.Host\OneFPA.Host.csproj" />`.
   - Unit tests for `LoopbackSecurity` (256-bit hex length, uniqueness, rejecting `192.168.1.50` / wrong port / `https`), `DpapiSecretVault` (round-trip encrypt/decrypt + asserting ciphertext file does NOT contain plaintext secret string), and `SingleInstanceGuard` (second lock returns `false`).
4. **Add TypeScript Structural Guard in `server/compute/desktopOracle.test.ts`**:
   - Assert `OneFPA.Host.csproj`, `LoopbackSecurity.cs`, `DpapiSecretVault.cs`, `NodeSidecarSupervisor.cs`, `MainWindow.cs`, and `HostSecurityTests.cs` exist and enforce `ProtectedData.Protect`, `DataProtectionScope.CurrentUser`, `RandomNumberGenerator`, and `127.0.0.1`.
5. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run server/compute/desktopOracle.test.ts && npm run verify:fast`.

---

## §WI-0097B · One-Click Local Desktop Excel Add-in Sideloader (`DESK2`, `CC1`, `CC2`, `TASTE4`)
1. **Update `shared/spreadsheets.ts` & `shared/spreadsheets.test.ts`**:
   - Export pure `buildDesktopLoopbackExcelManifest(params: { loopbackOrigin: string; companyId: string; appName?: string })`:
     - Validates `loopbackOrigin` matches `/^http:\/\/127\.0\.0\.1:\d{2,5}$/` (else throws `SPREADSHEET_LOOPBACK_ORIGIN_INVALID` — NEVER permits remote non-loopback HTTP!).
     - Emits valid Office Add-in XML manifest (`<OfficeApp ...>`) pointing `<SourceLocation>` and `<AppDomain>` strictly to `loopbackOrigin` and documenting the verified `WI-0057A` `/api/companies/:companyId/spreadsheets/excel/{pull,push}` endpoints (zero new calc engine!).
   - Add unit tests in `shared/spreadsheets.test.ts` (happy XML generation, rejecting non-loopback `http://evil.example.com`, rejecting invalid port).
2. **Create `desktop-win/OneFPA.ExcelBridge/ExcelSideloader.cs` & `desktop-win/OneFPA.ExcelBridge/sideload-excel-addin.ps1`**:
   - Writes manifest XML into `%LOCALAPPDATA%\OneFPA\ExcelAddin\manifest.xml` and registers a Trusted Catalog entry strictly under `HKCU\Software\Microsoft\Office\16.0\WEF\TrustedCatalogs\{...}` (ZERO `HKLM` / admin / UAC writes!).
   - Also expose `GET /api/companies/:companyId/spreadsheets/excel/desktop-manifest` in `server/app.ts` (authenticated, `owner`/`editor`/`reviewer`/`viewer` read, returns `{ manifestXml, loopbackOrigin, instructions }`).
3. **Update `src/api/client.ts` & `src/components/SpreadsheetAddinPanel.tsx`**:
   - Add `getDesktopExcelManifest(companyId, loopbackOrigin)` in `src/api/client.ts` + test in `src/api/client.test.ts`.
   - Inside `src/components/SpreadsheetAddinPanel.tsx` (already mounted on `/model-grid?tab=planning`, preserving `DEC-015` 7-route spine!): add a `"Local Desktop Excel Sideloader (HKCU)"` section with a real `onClick` button that fetches the loopback manifest and displays exact zero-admin sideload status (zero `.rounded-full` pills, zero extra `<h1>`, zero client math).
4. **Tests**: `shared/spreadsheets.test.ts`, `src/api/client.test.ts`, `src/planning.test.tsx` (`"WI-0097B Local Desktop Excel Sideloader"`), `server/server.test.ts` (`"WI-0097B Desktop Excel Manifest"`).
5. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run shared/spreadsheets.test.ts src/api/client.test.ts src/planning.test.tsx && npx vitest run server/server.test.ts -t "WI-0097B" && npm run verify:fast`.

---

## §WI-0098A · Optional Local-First ↔ Cloud PostgreSQL Sync (`0038_desktop_sync.sql`, `DESK1`, `D7`)
1. **Create `db/migrations/0038_desktop_sync.sql`** (brings total to **`83` base tables + `5` BI views**):
   - Create `#83 desktop_sync_checkpoint`:
     `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `remote_label text NOT NULL`, `direction text NOT NULL CHECK (direction IN ('push','pull','bidirectional'))`, `last_audit_hash text NOT NULL`, `local_snapshot_sha256 text NOT NULL`, `remote_snapshot_sha256 text NOT NULL`, `conflict_policy text NOT NULL DEFAULT 'manual_review' CHECK (conflict_policy IN ('manual_review','prefer_local','prefer_remote'))`, `status text NOT NULL CHECK (status IN ('in_sync','local_ahead','remote_ahead','conflict','blocked'))`, `synced_at timestamptz NOT NULL DEFAULT now()`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`.
   - **Recipe A + E**: Register `'0038_desktop_sync.sql': "SELECT to_regclass('public.desktop_sync_checkpoint') AS reg"` in `server/db/migrate.ts`, classify `#83 desktop_sync_checkpoint` in `shared/privacy.ts`, and run `npx tsx scripts/schema-parity.ts --update`!
2. **Create `shared/desktopSync.ts`, pure `core/ops/desktopSync.ts` (export from `core/index.ts`), and `core/ops/desktopSync.test.ts`**:
   - Pure `evaluateSyncCheckpoint({ baseHash, localHash, remoteHash, auditChainValid })`:
     - If `!auditChainValid` -> `{ state: 'blocked', action: 'AUDIT_CHAIN_BROKEN' }`.
     - If `localHash === remoteHash` -> `{ state: 'in_sync', action: 'noop' }`.
     - If `localHash !== baseHash && remoteHash === baseHash` -> `{ state: 'local_ahead', action: 'push_ready' }`.
     - If `remoteHash !== baseHash && localHash === baseHash` -> `{ state: 'remote_ahead', action: 'pull_ready' }`.
     - Else (both diverged) -> `{ state: 'conflict', action: 'manual_review' }` (NEVER silent last-write-wins!).
   - Assert exact tie-out against all 5 `syncCheckpointVectors` in `fixtures/oracles/desktop/desktop_parity_oracle.json`.
3. **Create `server/db/repositories/desktopSync.ts` & Update `server/app.ts`**:
   - Expose:
     - `GET /api/companies/:companyId/desktop/sync/status` (any company member)
     - `POST /api/companies/:companyId/desktop/sync/push` (`owner`/`editor`, `viewer` -> `403`, verifies `verifyCompanyAuditLog` first else `409 AUDIT_CHAIN_BROKEN`, writes `desktop_sync_checkpoint` + `audit_log`)
     - `POST /api/companies/:companyId/desktop/sync/pull` (`owner`/`editor`, `viewer` -> `403`, returns `409 SYNC_CONFLICT_MANUAL_REVIEW` when diverged unless explicit `resolution: 'prefer_local' | 'prefer_remote'` is provided, writes `desktop_sync_checkpoint` + `audit_log`)
4. **Update `src/api/client.ts` & Create `src/components/DesktopSyncPanel.tsx`** (mount inside `src/pages/SetupWizardPage.tsx` `/setup`, `DEC-015`):
   - Displays local offline workspace mode badge, last checkpoint SHA-256 & UTC timestamp, conflict review notice, and manual Push / Pull buttons (owner/editor enabled, viewer read-only disclosure, zero `.rounded-full`, zero extra `<h1>`, all 5 UI states tested).
5. **Tests**: `core/ops/desktopSync.test.ts`, `shared/privacy.test.ts`, `server/db/schema.test.ts` (`0038` table + composite FK), `server/server.test.ts` (`"WI-0098A Desktop Sync"` — push, pull, conflict `409`, viewer `403`, `401`, `verifyCompanyAuditLog`), `src/api/client.test.ts`, `src/spine.test.tsx` (`"WI-0098A DesktopSyncPanel"`).
6. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/ops/desktopSync.test.ts shared/privacy.test.ts server/db/schema.test.ts src/api/client.test.ts src/spine.test.tsx && npx vitest run server/server.test.ts -t "WI-0098A" && npm run verify:fast`.

---

## §WI-0098B · Stage 2 NDJSON C# Accelerator Bridge, MSIX Packaging & Desktop Exit Audit (`DESK1–DESK3`, `Q1–Q6`)
1. **Create `server/compute/dotnetBridge.ts` & `server/compute/dotnetBridge.test.ts`**:
   - Implement `createDotnetComputeBridge({ binaryPath, timeoutMs })`:
     - Exposes `roundHalfUp(input, scale)`, `allocateLargestRemainder(total, weights, scale)`, and `summarizeGlRows(rows, scale)`.
     - Exchanges **string-only NDJSON** with `OneFPA.Compute` (`E11`) validated via Zod schemas; if `binaryPath` is unset, missing, or exits non-zero, falls back transparently to pure TypeScript `/core/money` and reports `{ engine: 'ts_fallback' | 'dotnet_native', ... }`!
   - `server/compute/dotnetBridge.test.ts`: verifies fallback mode ties `100%` to `fixtures/oracles/desktop/desktop_parity_oracle.json` AND verifies mock NDJSON child process protocol (using `process.execPath` node echo worker) validates strict string-only responses and rejects malformed/float JSON cleanly.
2. **Create Windows 11 MSIX & Portable Packaging Files under `desktop-win/packaging/`**:
   - `desktop-win/packaging/Package.appxmanifest`: valid MSIX manifest targeting Windows 11 (`MaxVersionTested="10.0.22621.0"`), capability `runFullTrust`, `OneFPA.Host.exe` entry point, unsigned dev publisher placeholder clearly marked `PENDING WI-0098-OWN AUTHENTICODE SIGNING`.
   - `desktop-win/packaging/build-windows-bundle.ps1`: reproducible PowerShell packaging script that runs `npm ci`, `npm run build`, `dotnet publish OneFPA.Host` + `OneFPA.Compute`, bundles Node 22 + `dist/` + `server/`, and emits unsigned portable + MSIX staging layout (explicitly documenting `WI-0098-OWN` signing step).
3. **Run Full Verification & Create `docs/desktop-gate-review.md`**:
   - Run `rm -f bun.lock && npm run verify` -> MUST pass **`17/17` `< 60s`**!
   - Create `docs/desktop-gate-review.md` containing:
     - Prominent **`UNMET` Banner** explicitly marking **`WI-0098-OWN`** (Windows Authenticode EV code-signing certificate, SmartScreen reputation, physical Windows 11 hardware QA) and all `14` prior M3–M6 `OWNER`/`EXTERNAL` gates (`15` total) as **`UNMET`**.
     - Real pasted `npm run verify` (`17/17`) timing, schema parity (`83` base tables + `5` BI views across `0001`–`0038`), `windows-latest` CI workflow status, and full `WI-0095A`–`WI-0098B` deliverable matrix marked **`EXISTS_UNVERIFIED` (awaiting Neon audit)**!
     - NEVER use banned phrases (`"Feature Complete"`, `"Production-Ready"`, `"SOC 2 Type II Certified"`).
4. **Final Verify**: `rm -f bun.lock && npm run verify && node scripts/session-contract.mjs`.
