# ADR-0006: Windows 11 Offline-First Desktop & Hybrid `.NET 9` Strategy (`Path C-DotNet`)

- **Status**: Accepted (`DEC-047`)
- **Date**: 2026-12-06
- **Authority**: `MASTER_PROMPT.md` v1.5 (`§14.10`), `DEC-047`
- **Owner Ratification**: Approved by Project Owner (`2026-12-06` RFC & Clarifying Answers)
- **Supersedes / Renumbers**: Reserves `ADR-0006` for Windows 11 Desktop Strategy; Native Mobile Companion ADR (`WI-0087A`) is renumbered to `docs/adr/0007-mobile-companion-wrapper.md` (`ADR-0007`).

## Context

OneFP&A is expanding from a cloud-only FP&A web application into an **all-in-one, offline-first Windows 11 desktop application with optional cloud sync** for corporate FP&A teams across all industries. Three non-negotiable realities constrain the architecture:

1. **AI Sandbox Reality**: AI agents (`Gemini 4 Neon` and `Gemini 3.5 Flash Lite`) edit code and execute `npm run verify` (`< 60s`) inside a Linux Node 22 sandbox that has **zero** local `dotnet`, `rustc`, or MSVC toolchains. Any core rewrite in Rust or C++ would blind the local verification loop and destroy AI development velocity.
2. **Preserving Verified Accounting Truth**: Over `98%` of OneFP&A's verified accounting spine (`M0–M4`: `core/money`, `core/statements`, `core/planning`, `core/consolidation`, `core/montecarlo`, `66+` PostgreSQL/PGLite migrations, `17/17` constitutional gates) already executes identically on Node 22 + PGLite and PostgreSQL. Maintaining two divergent calculation engines would violate the One-Engine Law (`§2.4`) and introduce rounding drift.
3. **Windows 11 Corporate FP&A Needs**: Finance teams require 100% offline persistent local workspaces, native Edge WebView2 memory efficiency (avoiding heavy Electron Chromium duplication), Windows DPAPI secret protection, live formula-rich `.xlsx` Board Pack & GL exports, one-click local Microsoft Excel Add-in sideloading (reusing verified `WI-0057A` `/spreadsheets/excel/{pull,push}`), and optional bidirectional sync to Neon/corporate PostgreSQL.

## Decision

Adopt **Path C-DotNet (Thin `.NET 9` Edge WebView2 Host + Preserved TypeScript/Node 22/PGLite Spine + Contract-Locked C# OpenXML & 128-bit `decimal` Compute Accelerator)** under `DEC-047` (`Wave 10`: `WI-0095A`–`WI-0098B`, `WI-0098-OWN`):

1. **Thin Windows 11 Desktop Host (`desktop-win/OneFPA.Host/`)**:
   - Built with C# / `.NET 9` (`net9.0-windows`) + Microsoft Edge WebView2 (`WebView2`).
   - Launches the bundled Node 22 + Express + persistent disk PGLite (`ONEFPA_DATA_DIR`) server on an ephemeral loopback port (`127.0.0.1:0`), injects a per-launch cryptographically random 256-bit `X-OneFPA-Desktop-Token` header via WebView2, enforces single-instance workspace locking, and performs a graceful `SIGTERM`/`SIGINT` database flush before process exit.
   - All optional cloud sync credentials and ERP/connector secrets are stored strictly via Windows DPAPI (`System.Security.Cryptography.ProtectedData`, `DataProtectionScope.CurrentUser`) — never in plaintext JSON, environment dumps, or WebView2 `localStorage` (`DESK1`).
2. **Persistent Offline-First Local Spine + Worker Pool (`server/`)**:
   - Promote `@electric-sql/pglite@0.6.0` to runtime `dependencies` (zero native C++ addons; `no-native-deps` stays 100% green).
   - Enable `ONEFPA_DATA_DIR` persistent filesystem PGLite with strict `desktop-local` loopback authentication (`127.0.0.1` + timing-safe `X-OneFPA-Desktop-Token` verification; `401` on missing/wrong token; `403` on non-loopback host).
   - Offload Monte Carlo (`WI-0060A`), 10M scale rollups, and chunked CSV GL imports to a bounded Node `worker_threads` pool (`server/workers/`) to keep the desktop UI responsive.
3. **Native Formula-Rich `.xlsx` + Live Local Loopback Excel Add-in (`WI-0096A`, `WI-0097B`)**:
   - Upgrade `server/export/boardPack.ts` so `.xlsx` exports emit live Excel formulas (`=SUM(...)`, `=B5-B6`, `=IF(...)`) alongside server-computed cached `result` strings tying cent-for-cent to `/core/statements` (`A6`, `DESK2`).
   - Ship a one-click local HKCU Trusted Catalog Excel Add-in sideloader (`desktop-win/OneFPA.ExcelBridge/`) targeting the verified `WI-0057A` `/spreadsheets/excel/{pull,push}` loopback endpoints (bypassing `WI-0057-EXT` AppSource wait time while keeping zero client math).
4. **Contract-Locked C# `.NET 9` OpenXML & 128-bit `decimal` Compute Accelerator (`WI-0096B`, `WI-0098B`)**:
   - Isolate all `.NET 9` code inside `/desktop-win/` (allowlisted in `scripts/repo-layout.test.ts`).
   - Stage 1 (`WI-0096B`) proves streaming OpenXML `.xlsx` GL parsing and 128-bit `decimal` (`MidpointRounding.AwayFromZero`) parity against `fixtures/oracles/desktop/desktop_parity_oracle.json` on GitHub Actions `windows-latest` CI (`DESK3`).
   - Stage 2 (`WI-0098B`) wires an optional NDJSON stdin/stdout subprocess bridge (`server/compute/dotnetBridge.ts`) carrying **string-only decimal values** (`E11`) with automatic pure-TypeScript fallback when `.NET 9` is absent (such as in the Linux AI sandbox).
5. **Optional Local-First ↔ Cloud PostgreSQL Sync (`WI-0098A`)**:
   - Add migration `0038_desktop_sync.sql` (`#83 desktop_sync_checkpoint`) and deterministic hash-chained workspace snapshot/sync APIs mounted inside `SetupWizardPage.tsx` (`/setup`, preserving the locked 7-screen spine `DEC-015`).

## Consequences

- **Positive**:
  - Preserves `< 60s` Linux sandbox `npm run verify` (`17/17` gates) and `~98%` of verified TypeScript/PGLite code with zero duplicate accounting engines.
  - Adds native Windows 11 CI (`windows-desktop` job in `.github/workflows/ci.yml`) running cross-platform `npm run verify` + `.NET 9` `dotnet build` and `dotnet test` against the shared golden oracle.
  - Delivers true 100% offline corporate desktop FP&A with live Excel formulas, instant local Excel Add-in integration, low WebView2 RAM overhead, Windows DPAPI credential hygiene, and optional cloud sync.
- **Trade-offs & Honest Disclosures**:
  - Native C# compilation and MSIX packaging execute in GitHub Actions `windows-latest` CI (not inside the Linux AI sandbox).
  - Authenticode EV code-signing certificates, SmartScreen reputation, and corporate MSIX distribution (`WI-0098-OWN`) remain explicit **`OWNER` gates (`UNMET`)** until Owner execution.
