# OneFP&A — Windows 11 PC Agent Verification Playbook (`WI-0106`)

> **Purpose**: Step-by-step instructions for an external QA / Windows 11 verification agent to build, test, package, and smoke-check the Windows 11 desktop edition (`desktop-win/`) on real Windows 11 hardware, and capture structured pass/fail evidence.

---

## 1. Prerequisites on the Windows 11 PC

Ensure the following tools are installed:

1. **Node.js 20.20+ or 22 LTS** (`node -v` and `npm -v` in PowerShell)
2. **.NET 9 SDK** (`dotnet --list-sdks` shows `9.0.x`)
3. **Microsoft Edge WebView2 Evergreen Runtime** (built into Windows 11; verify under `HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}` or `HKCU`)
4. **Windows 10/11 SDK (`MakeAppx.exe`)** *(optional for unsigned MSIX dry-run; signing remains gated on EV certificate `WI-0098-OWN`)*

---

## 2. Automated Verification Command (Recommended)

From the repository root on Windows 11, open **PowerShell 5.1 or PowerShell 7+** and run:

```powershell
powershell -ExecutionPolicy Bypass -File desktop-win\packaging\test-windows11-agent.ps1
```

This script is non-destructive to your repository checkout (`$env:TEMP` holds all temporary build outputs, PGLite test data, `.trx` logs, and reports) and executes six sequential gates:

1. **Prerequisites Check**: Verifies `node`, `npm`, `.NET 9 SDK`, Edge WebView2 Runtime registry key, and checks whether Windows SDK `MakeAppx.exe` is available.
2. **Web & Server Compilation**: Runs `npm ci`, `npm run build` (output to `dist/`), and `npx tsc -p tsconfig.server.json` (output to `dist-server/server/index.js`).
3. **`.NET 9` Build & xUnit Parity Tests**: Restores, builds (`Release`), and runs `dotnet test desktop-win\OneFPA.Desktop.sln -c Release --no-build --logger "trx"`, verifying both `OneFPA.Compute.Tests` (`DecimalEngine`, `round_half_up`, `summarize_gl_rows`, NDJSON `Program.Handle`) and `OneFPA.Host.Tests` (`LoopbackSecurity`, `DpapiSecretVault`, `SingleInstanceGuard`, `MainWindow` filter).
4. **Compute Bridge Native Parity**: Publishes `OneFPA.Compute.csproj` to `$env:TEMP\...\compute`, sets `ONEFPA_DOTNET_BRIDGE`, and runs `npx vitest run server/compute/dotnetBridge.test.ts` against the compiled native `.exe`.
5. **Bundle Assembly & Loopback Sidecar Smoke Test**: Invokes `desktop-win\packaging\build-windows-bundle.ps1 -OutDir $tempOut -SkipTests`, verifies `package.json`, `server\server\index.js`, `dist\index.js`, `db\migrations`, and all four PNG assets exist, spawns `node server\server\index.js` from `$tempOut\portable` with `ONEFPA_DESKTOP_MODE=1`, checks `/healthz` (`200`), confirms an unauthenticated request fails closed (`401`) while `X-OneFPA-Desktop-Token` succeeds (`200`), sends `ONEFPA_SHUTDOWN` over stdin (`exit 0`), and confirms non-empty PGLite persistence files in `$tempData`.
6. **Optional Unsigned MSIX Pack Dry-Run**: If `MakeAppx.exe` is present, runs `MakeAppx.exe pack` into `$tempOut\OneFPA.unsigned.msix`. Otherwise marks this check `WARN / SKIPPED_OPTIONAL` (never hidden).

### Output Files

Both reports are written to `$env:TEMP`:
- `$env:TEMP\win11-verification-report.md`
- `$env:TEMP\win11-verification-report.json`

Paste the Markdown report back into the audit thread when returning results.

---

## 3. Manual Interactive Smoke Checklist (GUI + Excel)

After the automated script passes:

1. **Launch `OneFPA.Host.exe`** from the portable output folder (`$staging\portable\OneFPA.Host.exe`):
   - Confirm Edge WebView2 opens directly to `http://127.0.0.1:<port>/` and authenticates without manual credential prompts.
   - Verify launching a second copy shows the single-instance lock dialog and exits `0`.
   - Close the window cleanly and verify the background Node sidecar exits cleanly (`Task Manager` shows no orphaned `node.exe`).
2. **Test Local HKCU Excel Sideloader (`WI-0097B`)**:
   - In `/model-grid`, trigger the Desktop Excel manifest/sideload flow (`OneFPA.ExcelBridge`) without UAC prompts.
   - Confirm the XML manifest only permits `http://127.0.0.1:<port>` origins and registers cleanly under `HKCU`.
3. **Production Signing (`WI-0098-OWN`, Owner-Only)**:
   - Release distribution still requires an Authenticode EV certificate (`signtool sign /fd SHA256 ...`) executed outside unsigned CI/agent verification.
