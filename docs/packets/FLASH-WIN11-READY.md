# Packet `FLASH-WIN11-READY` — Windows 11 PC Readiness & `WI-0098B` Closure (`WI-0106`)

> **Executor**: **Gemini 3.5 Flash Lite** (`ROLE=EXECUTOR`) · **Target Queue**: `docs/EXECUTOR_LOG.md §1E` (`WI-0106`, closing remaining `WI-0098B` sandbox deliverables)
> **Authority**: `DEC-049` · `ADR-0006` · `SPEC §13.2`
> **Honest Boundary**: `.NET 9` SDK & Windows 11 OS are NOT installed in this Linux container. You are making all Windows C# source files, portable bundle script, MSIX assets, xUnit tests, and the automated PowerShell Windows 11 PC Verification Harness 100% ready & statically pinned so an external Windows 11 agent can run everything cleanly without guessing paths or hitches. NEVER claim `dotnet test` or physical Windows 11 QA ran inside Linux!

---

## §WI-0106 — Complete Windows 11 Packaging, C# Entrypoint/WorkingDir, xUnit Parity & Agent Test Kit

### 1. Fix Sidecar Entrypoint & Working Directory Bugs (`OneFPA.Host` + `server/`)
1. **Why it would crash on Windows 11 right now**:
   - `tsconfig.server.json` compiles `server/index.ts` -> `dist-server/server/index.js`.
   - `desktop-win/packaging/build-windows-bundle.ps1` copies `dist-server\*` -> `$portable\server`, meaning the compiled entrypoint on disk is **`server\server\index.js`** (NOT `server\index.js`!).
   - `desktop-win/OneFPA.Host/Program.cs:35` checks `Path.Combine(AppContext.BaseDirectory, "server", "index.js")` -> fails immediately on launch (`"local engine is missing"`)!
   - `desktop-win/OneFPA.Host/NodeSidecarSupervisor.cs:78` sets `WorkingDirectory = Path.GetDirectoryName(Path.GetFullPath(options.ServerEntryScript))` (`...\server\server\`) instead of `AppContext.BaseDirectory`! That breaks `server/db/migrate.ts` (`db/migrations`) and `server/index.ts` (`dist/`), which look relative to CWD or repo root.
2. **Exact Fix to Apply**:
   - In `desktop-win/OneFPA.Host/Program.cs`:
     - Check candidate `Path.Combine(baseDir, "server", "server", "index.js")` FIRST, falling back to `Path.Combine(baseDir, "server", "index.js")` only if present, so both packaged & dev layouts work.
     - Pass `WorkingDirectory: baseDir` (or resolve root where `db/migrations` and `dist` exist).
   - In `desktop-win/OneFPA.Host/NodeSidecarSupervisor.cs`:
     - Add optional `string? WorkingDirectory = null` to `NodeSidecarOptions`, defaulting `psi.WorkingDirectory = !string.IsNullOrWhiteSpace(options.WorkingDirectory) ? options.WorkingDirectory : AppContext.BaseDirectory`.
   - In `desktop-win/packaging/build-windows-bundle.ps1`:
     - Copy root `package.json` (`Copy-Item -Force (Join-Path $repoRoot 'package.json') (Join-Path $portable 'package.json')`) so Node ESM `"type": "module"` resolves cleanly from `$portable`!
     - Also copy runtime `node_modules` (or run `npm ci --omit=dev` cleanly into `$portable` if `$IncludeNodeModules` switch is set, and document clearly when `dist/index.js`, `dist-server/server/index.js`, `db/migrations`, and `package.json` are copied).
     - Ensure `Package.appxmanifest` and `Assets\` are copied into `$outDir` cleanly alongside the portable folder, and keep `STATUS=BUILT_UNSIGNED` + `WI-0098-OWN` signing notice intact.

### 2. Commit the 4 Valid MSIX PNG Assets (`desktop-win/packaging/Assets/`)
`desktop-win/packaging/Package.appxmanifest` references 4 visual PNGs that currently DO NOT EXIST on disk (`MakeAppx.exe pack` will fail):
- `desktop-win/packaging/Assets/StoreLogo.png` (`50x50`)
- `desktop-win/packaging/Assets/Square150x150Logo.png` (`150x150`)
- `desktop-win/packaging/Assets/Square44x44Logo.png` (`44x44`)
- `desktop-win/packaging/Assets/Wide310x150Logo.png` (`310x150`)

Use a tiny one-off Node zlib script during execution (do NOT leave generator script behind in repo!) to generate valid, crisp dark-navy (`#0F172A`) + teal-accent (`#0D9488`) RGBA/RGB PNG binaries of those exact dimensions (`50x50`, `150x150`, `44x44`, `310x150`) with valid PNG signature `89 50 4E 47 0D 0A 1A 0A`, `IHDR`, `IDAT`, and `IEND` CRCs!
- Verify `scripts/repo-layout.test.ts` passes (since they live inside already-allowlisted `desktop-win/`).

### 3. Extend C# xUnit Coverage (`desktop-win/OneFPA.Compute.Tests/AllocationParityTests.cs`)
- Verify `OneFPA.Compute/Program.cs` (`internal static` or `public` `Handle` method) and `DecimalEngine.cs`:
  - Add `[Fact]` tests exercising **`round_half_up`** (e.g., `"2.345"` -> `"2.35"`, `"-2.345"` -> `"-2.35"` at scale 2; `"1.5"` -> `"2"` scale 0), **`summarize_gl_rows`** (debits/credits decimal tie-out), and end-to-end NDJSON `Program.Handle(...)` JSON command round-trips preserving decimal strings (`E11`, zero float/double).
- Keep zero `double` or `float` tokens anywhere inside `.cs` calculation code (check existing static pin test in `server/compute/desktopOracle.test.ts`).

### 4. Ship Windows 11 External PC Agent Verification Harness
1. Create **`desktop-win/packaging/test-windows11-agent.ps1`**:
   - PowerShell 5.1 / 7+ compatible script with `$ErrorActionPreference = 'Stop'` and structured pass/fail output (`win11-verification-report.md` & `win11-verification-report.json` saved to `$env:TEMP` outside repo root so git status stays clean!).
   - Checks:
     1. Prerequisites (`node -v` >= 20.20 / 22 LTS, `npm -v`, `dotnet --list-sdks` includes `9.0`, Edge WebView2 Evergreen runtime registry check, Windows SDK `MakeAppx.exe` availability check).
     2. Web & Server build (`npm ci`, `npm run build`, `npx tsc -p tsconfig.server.json`).
     3. `.NET 9` Solution build & tests (`dotnet restore desktop-win/OneFPA.Desktop.sln`, `dotnet build ... -c Release`, `dotnet test ... -c Release --no-build --logger "trx"`).
     4. Publish & Bridge Parity (`dotnet publish desktop-win/OneFPA.Compute/OneFPA.Compute.csproj -c Release -o $tempCompute`, set `ONEFPA_DOTNET_BRIDGE=<exe>` and run `npx vitest run server/compute/dotnetBridge.test.ts`).
     5. Packaging & Sidecar Loopback Smoke: run `build-windows-bundle.ps1 -OutDir $tempOut`, verify `package.json`, `server/server/index.js`, `dist/index.js`, `db/migrations`, and all 4 `Assets/*.png` exist; spawn `node server/server/index.js` from `$tempOut` with `ONEFPA_DESKTOP_MODE=1`, `ONEFPA_DESKTOP_TOKEN=<64-hex>`, `ONEFPA_DATA_DIR=$tempData`, `PORT=0`, read `ONEFPA_READY_URL=...`, hit `/healthz` (`200`), verify unauth `401` and valid `X-OneFPA-Desktop-Token` `200`, send `ONEFPA_SHUTDOWN` on stdin, assert exit code `0` & non-empty PGLite files in `$tempData`!
     6. Optional `MakeAppx.exe pack` dry-run into `$tempOut/OneFPA.unsigned.msix` when Windows SDK is present (`WARN / SKIPPED_OPTIONAL` if Windows SDK not installed, never silently hidden!).
2. Create **`desktop-win/WINDOWS11-TEST-PLAYBOOK.md`**:
   - Step-by-step instructions for running `powershell -ExecutionPolicy Bypass -File desktop-win\packaging\test-windows11-agent.ps1` on a Windows 11 machine, interpreting every pass/fail check, launching `OneFPA.Host.exe`, testing HKCU Excel add-in sideload, and pasting the generated Markdown report back for audit.

### 5. Required Verification (`server/compute/dotnetBridge.test.ts` + `server/desktop.test.ts`)
- Add assertions in `server/compute/dotnetBridge.test.ts` or `server/desktop.test.ts` validating:
  - `desktop-win/packaging/Assets/{StoreLogo,Square150x150Logo,Square44x44Logo,Wide310x150Logo}.png` exist, start with PNG magic header `\x89PNG`, and decode exact expected `IHDR` widths/heights (`50x50`, `150x150`, `44x44`, `310x150`)!
  - `desktop-win/OneFPA.Host/Program.cs` references `server` + `server` + `index.js` and `NodeSidecarSupervisor.cs` supports `AppContext.BaseDirectory` working dir.
  - `desktop-win/packaging/build-windows-bundle.ps1` copies `package.json` and `desktop-win/packaging/test-windows11-agent.ps1` exists cleanly.
- Run: `npx tsc --noEmit && npx vitest run server/compute/dotnetBridge.test.ts server/compute/desktopOracle.test.ts server/desktop.test.ts scripts/repo-layout.test.ts && npm run verify:fast`
- Update `docs/EXECUTOR_LOG.md §1E` (`WI-0106` -> `EXISTS_UNVERIFIED`) + §2 entry, then proceed IMMEDIATELY to **`docs/packets/FLASH-FPA-POLISH.md`**.
