# Wave 10 & Wave 12 (`WI-0106`) — Windows 11 Desktop: Gate Review & Honest Status

> Authority: `DEC-047`, `DEC-049`, `ADR-0006`, `MASTER_PROMPT.md` v1.5 (`§14.10`), `SPEC.md §11`, `SPEC.md §13.2`.
> Scope: `WI-0095A` → `WI-0098B` (`8` Agent WIs), `WI-0106` (Wave 12 Win11 sandbox closure), plus the sealed `WI-0098-OWN` gate.
> Updated in **`S-029`** from real command output in this checkout. Nothing here is a forward-looking claim.

---

## §0 · Read this first: what "done" does and does not mean

- **Sandbox deliverables on disk — yes.** All `WI-0095A`–`WI-0098A` deliverables and `WI-0106` Win11 blocker fixes (`OneFPA.Host` path + CWD fix, `build-windows-bundle.ps1` `package.json` copy, 4 MSIX PNG assets, xUnit `Program.Handle` tests, `test-windows11-agent.ps1` + `WINDOWS11-TEST-PLAYBOOK.md`) are on disk and pass Linux parity checks (`EXISTS_UNVERIFIED`, awaiting Neon `S-030` audit).
- **`PRODUCT-COMPLETE` / Windows 11 execution — no.** Not claimed and not claimable in this Linux container. **`15` `OWNER`/`EXTERNAL` gates remain `UNMET` (§2)**, including **`WI-0098-OWN`**: `.NET 9` compilation (`dotnet build`), xUnit execution (`dotnet test`), physical Windows 11 WebView2 execution, HKCU Excel sideloading, MSIX creation (`MakeAppx.exe`), Authenticode EV code-signing, and SmartScreen reputation have **NOT** run in this Linux sandbox and await the Windows 11 PC agent running `desktop-win/packaging/test-windows11-agent.ps1`.
- **Banned phrasing respected**: this document never says "Feature Complete", "Production-Ready", "Coverage: 100%", or "SOC 2 Type II Certified".

---

## §1 · Real verification output (`S-029` Linux Sandbox)

| Command | Real result |
|---|---|
| `npx tsc --noEmit` | exit `0` (`0` errors) |
| `npx tsc -p tsconfig.server.json --noEmit` | exit `0` (`0` errors, emits `server/server/index.js`) |
| `rm -f bun.lock && npm run verify` | **17/17 gates PASS in `53973ms` (`<60000ms`, 0 secrets)** |
| `rm -f bun.lock && npm run verify:fast` | **15/15 fast checks PASS in `14506ms`** |
| `npx vitest run server/compute/dotnetBridge.test.ts` | **6/6 passed** (`WI-0098B` / `WI-0106` native + TS fallback & float rejection) |
| `npx vitest run server/compute/desktopOracle.test.ts` | **5/5 passed** (`allocationParityVectors`, C# invariants) |
| `npx vitest run server/desktop.test.ts` | **5/5 passed** (`127.0.0.1` loopback, desktop token session, backup checksum, `desktop-manifest`, `0038` sync) |
| `node scripts/session-contract.mjs` | exit `0` — `SC1–SC8` green |

---

## §2 · `UNMET` `OWNER` / `EXTERNAL` gates (`15` total)

| Gate | What it needs | Status |
|---|---|---|
| `WI-0057-EXT` | Microsoft AppSource listing approval | **UNMET** |
| `WI-0058-EXT` | Google Workspace Marketplace review | **UNMET** |
| `WI-0059-OWN` | Multi-entity consolidation owner sign-off | **UNMET** |
| `WI-0065-EXT` | Live Enterprise SSO IdP verification | **UNMET** |
| `WI-0069-OWN` | Live Stripe billing & payout attestation | **UNMET** |
| `WI-0075-EXT` | SOC 2 Type II external audit report | **UNMET** |
| `WI-0076-EXT` | Third-party penetration test sign-off | **UNMET** |
| `WI-0077-OWN` | Production DB PITR restore drill | **UNMET** |
| `WI-0078-OWN` | Legal / GA privacy terms sign-off | **UNMET** |
| `WI-0080-EXT` | SAP/Oracle sandbox credentials & cert | **UNMET** |
| `WI-0087-EXT` | Apple App Store / Google Play submission | **UNMET** |
| `WI-0088-OWN` | M5 exit owner sign-off | **UNMET** |
| `WI-0093-OWN` | Licensed benchmark partner contracts | **UNMET** |
| `WI-0094-OWN` | M6 exit owner sign-off | **UNMET** |
| **`WI-0098-OWN`** | **`.NET 9` compile & `dotnet test` on Windows 11, physical Win11 WebView2 & Excel sideload smoke, MSIX packaging (`MakeAppx.exe`), Authenticode EV code-signing certificate & SmartScreen reputation** | **UNMET — awaits Win11 PC + EV signing** |

---

## §3 · Deliverable matrix (`WI-0095A` → `WI-0098B` + `WI-0106`)

| WI | Deliverable on disk | Real evidence (`S-024` / `S-029`) | Status |
|---|---|---|---|
| `WI-0095A` | `shared/desktop.ts`, loopback auth, persistent PGLite, backup/restore routes, graceful shutdown | `session` 15/15 · `db/client` 3/3 · `desktop` 5/5 | `EXISTS_UNVERIFIED` |
| `WI-0095B` | `server/workers/{tasks,computeWorker,pool}.ts` | `pool` 5/5; pooled checksum == persisted HTTP checksum | `EXISTS_UNVERIFIED` |
| `WI-0096A` | `Model Formulas` sheet in `server/export/boardPack.ts` | `boardPack` 9/9 (`155000.00`, `72500.00`, `25000.00`, `0.2500`) | `EXISTS_UNVERIFIED` |
| `WI-0096B` | `desktop-win/` `.NET 9` compute PoC + xUnit suites | `desktopOracle` 5/5 (behaviour + invariants; **C# uncompiled in Linux**) | `EXISTS_UNVERIFIED` |
| `WI-0097A` | `OneFPA.Host` WebView2 shell, DPAPI vault, single-instance, sidecar, token→session exchange | `desktop` 5/5 · `session` 15/15 | `EXISTS_UNVERIFIED` |
| `WI-0097B` | Loopback Excel manifest, `desktop-manifest` route, `HKCU` sideloader, panel section | `spreadsheets` 5/5 · `client` · `planning` 36/36 | `EXISTS_UNVERIFIED` |
| `WI-0098A` | `0038 desktop_sync_checkpoint`, `core/ops/desktopSync.ts`, status/push/pull, `DesktopSyncPanel` | `desktopSync` 4/4 (5/5 oracle vectors) · `schema` 38/38 · `desktop` 5/5 | `EXISTS_UNVERIFIED` |
| `WI-0098B` | `server/compute/dotnetBridge.ts`, `desktop-win/packaging/{Package.appxmanifest,build-windows-bundle.ps1}` *(sandbox defects closed in `WI-0106`)* | `dotnetBridge` 6/6 (`allocate`, `round_half_up`, `summarize_gl_rows` TS parity + native float rejection) | `EXISTS_UNVERIFIED` *(via `WI-0106`)* |
| `WI-0106` | `OneFPA.Host/Program.cs` (`server/server/index.js` priority), `NodeSidecarSupervisor.cs` (`AppContext.BaseDirectory`), bundle `package.json`, 4 valid MSIX PNGs, `AllocationParityTests.cs` extended, `test-windows11-agent.ps1` + `WINDOWS11-TEST-PLAYBOOK.md` | `dotnetBridge` 6/6 · `desktopOracle` 5/5 · `desktop` 5/5 · `repo-layout` 4/4 · `verify` `17/17` (`53973ms`) | `EXISTS_UNVERIFIED` *(Win11 PC run awaits external test)* |

Every row is `EXISTS_UNVERIFIED` because promotion to `VERIFIED` is Neon-only (`SC8`).

---

## §4 · What stays outside the Linux sandbox (Windows 11 PC & Owner Scope)

1. **No `.NET 9` SDK / Windows 11 OS inside AI Studio Linux sandbox**: `OneFPA.Desktop.sln` (`OneFPA.Compute`, `OneFPA.Host`, and xUnit suites) has NOT been compiled or executed natively in this container.
2. **Unsigned packaging by design (`STATUS=BUILT_UNSIGNED`)**: `MakeAppx.exe` and `signtool.exe` code-signing run only on Windows 11 with a valid EV certificate under `WI-0098-OWN`.
3. **Physical UI & Excel sideloading**: WebView2 rendering, DPAPI vault persistence, and Office.js `HKCU` Excel desktop sideloading must be validated on physical Windows 11 hardware.

---

## §5 · Exact next steps

1. **Neon (`S-030`)**: Audit Wave 10–12 `EXISTS_UNVERIFIED` WIs (`WI-0095A`–`WI-0098B`, `WI-0106`) and promote passing deliverables to `VERIFIED`.
2. **Windows 11 PC Agent (`WI-0098-OWN` pre-flight)**: Run `powershell -ExecutionPolicy Bypass -File desktop-win\packaging\test-windows11-agent.ps1` following `desktop-win/WINDOWS11-TEST-PLAYBOOK.md` (`.NET 9` build, `dotnet test`, `AllocationParityTests`, bundle creation, WebView2 host startup) and return `%TEMP%\win11-verification-report.md`.
3. **Owner Signing (`WI-0098-OWN`)**: Obtain EV Authenticode cert, run `MakeAppx pack` + `signtool sign`, verify Excel desktop sideloading, and approve rollout.
