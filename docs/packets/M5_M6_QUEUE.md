# OneFP&A — Complete M5, M6 & Wave 10 Desktop Nonstop Executor Queue (`WI-0079A` – `WI-0098B`, `DEC-045`..`DEC-047`)

> **Owner-Delegated Unlock**: `DEC-045`, `DEC-046` (`S-016`), and `DEC-047` / `ADR-0006` (Gemini 4 Neon, Session `S-018`, `2026-12-06`).  
> **Scope**: ALL **`39` Agent-Executable WIs** across **M5 Waves 7–8 (`18` WIs)**, **M6 Wave 9 (`13` WIs)**, and **Wave 10 Windows 11 Offline-First Desktop & Hybrid `.NET 9` (`8` WIs)** up to `WI-0098B`.  
> **Pre-Staged by Neon**:
> - ALL `17` M5/M6/Desktop SQL base tables (`#67`–`#83`, migrations `0026`–`0038`) unlocked in `scripts/schema-scope.mjs`.
> - `'benchmarks'` and `'marketplace'` unlocked in `scripts/work-integrity.mjs`; `'desktop-win'` unlocked in `scripts/repo-layout.test.ts`; `@electric-sql/pglite@0.6.0` promoted to runtime `dependencies`; `windows-desktop` CI job added in `.github/workflows/ci.yml`.
> - ALL `11` independent M5/M6/Desktop golden oracles pre-staged under `fixtures/oracles/**` (incl. `fixtures/oracles/desktop/desktop_parity_oracle.json`).
> - Complete blueprints published in `SPEC.md §9`, `§10`, and `§11` + synced `/docs/user-guide/` (`100` sections).
> - **ZERO `SC7` forbidden files need to be touched by Gemini 3.5 Flash Lite!**
> - **Honesty Seal**: All `15` `OWNER`/`EXTERNAL` gates (`WI-0057-EXT`..`WI-0094-OWN` + **`WI-0098-OWN`** Windows Authenticode EV signing & physical Windows 11 QA) remain strictly **`UNMET`**.

| Batch | Packet File | WIs Included (Strict Order) | Migrations / Oracles Used | Target Spine Mounts (`DEC-015`) |
|---|---|---|---|---|
| **M5 Batch 1** | `docs/packets/M5-BATCH-1.md` + `docs/m5-audit-notes.md` | `WI-0079A`, `WI-0079B`, `WI-0080A`, `WI-0080B` | `0026`, `0027` · `m5_feeds_expected.json`, `sap_oracle_expected.json` | `/import` (`ConnectorsPanel.tsx`) — **Fix `M5-F01`–`M5-F05` FIRST!** |
| **M5 Batch 2** | `docs/packets/M5-BATCH-2.md` | `WI-0081A`, `WI-0081B`, `WI-0082A`, `WI-0082B`, `WI-0083` | `0028`, `0029` · `warehouse_ingest_expected.json`, `star_schema_expected.json` | `/import`, `/setup` (`BiServingPanel.tsx`) |
| **M5 Batch 3** | `docs/packets/M5-BATCH-3.md` | `WI-0084A`, `WI-0084B`, `WI-0085A`, `WI-0085B` | `0030`, `0031` · `benchmarks_v1_oracle.json` | `/setup` (`ResidencyPanel.tsx`), `/statements?tab=dashboards` (`BenchmarksPanel.tsx`) |
| **M5 Batch 4** | `docs/packets/M5-BATCH-4.md` | `WI-0086A`, `WI-0086B`, `WI-0087A`, `WI-0087B`, `WI-0088` | `0032` · `docs/adr/0007-*.md`, `docs/m5-gate-review.md` | `/coa-mapper` (`MarketplaceDrawer.tsx`), `/statements` (`MobileCompanionBar.tsx`) |
| **M6 Batch 1** | `docs/packets/M6-BATCH-1.md` | `WI-0089A`, `WI-0089B`, `WI-0089C`, `WI-0090A`, `WI-0090B` | `0033`, `0034` · `ma_oracle.json`, `plugin_vm_oracle.json` | `/statements?tab=ma` (`MaFundraisingPanel.tsx`), `/model-grid?tab=planning` (`PluginStudioPanel.tsx`) |
| **M6 Batch 2** | `docs/packets/M6-BATCH-2.md` | `WI-0091A`, `WI-0091B`, `WI-0091C`, `WI-0092A`, `WI-0092B` | `0035`, `0036` · `copilot_eval_oracle.json`, `payout_oracle.json` | `/statements?tab=ai` (`AiIntelligencePanel.tsx`), `/coa-mapper` (`MarketplaceDrawer.tsx`) |
| **M6 Batch 3** | `docs/packets/M6-BATCH-3.md` | `WI-0093A`, `WI-0093B`, `WI-0094` | `0037` · `partner_benchmarks_oracle.json`, `docs/m6-gate-review.md` | `/statements?tab=dashboards` (`BenchmarksPanel.tsx`) |
| **Desktop Batch 1** | `docs/packets/DESKTOP-BATCH-1.md` | `WI-0095A`, `WI-0095B`, `WI-0096A`, `WI-0096B` | `desktop_parity_oracle.json`, `mc_oracle.json` · `desktop-win/OneFPA.Compute/` | `server/` persistent PGLite, workers, live `.xlsx` formulas, C# OpenXML PoC |
| **Desktop Batch 2** | `docs/packets/DESKTOP-BATCH-2.md` | `WI-0097A`, `WI-0097B`, `WI-0098A`, `WI-0098B` | `0038` · `desktop_parity_oracle.json`, `docs/desktop-gate-review.md` | `desktop-win/OneFPA.Host/`, `/model-grid?tab=planning` (`SpreadsheetAddinPanel.tsx`), `/setup` (`DesktopSyncPanel.tsx`) |
