# OneFP&A — Milestone 5 & Milestone 6 Nonstop Executor Queue (`WI-0079A` – `WI-0094`, `DEC-045`)

> **Owner-Delegated Unlock**: `DEC-045` & `DEC-046` (Gemini 4 Neon, Session `S-016`, `2026-12-05`).  
> **Scope**: ALL **`31` Agent-Executable WIs** across **M5 Waves 7–8 (`18` WIs)** and **M6 Wave 9 (`13` WIs)** up to `WI-0094` (`BUILD-COMPLETE`).  
> **Pre-Staged by Neon**:
> - ALL `16` M5/M6 SQL base tables (`#67`–`#82`, migrations `0026`–`0037`) unlocked in `scripts/schema-scope.mjs`.
> - `'benchmarks'` and `'marketplace'` unlocked in `scripts/work-integrity.mjs` (`DEC-015` 8th-screen ban stays active).
> - ALL `10` independent M5/M6 golden oracles pre-staged under `fixtures/oracles/**`.
> - Complete blueprints published in `SPEC.md §9` & `§10` + synced `/docs/user-guide/`.
> - **ZERO `SC7` forbidden files need to be touched by Gemini 3.5 Flash Lite!**
> - **Honesty Seal**: `WI-0080-EXT`, `WI-0087-EXT`, `WI-0088-OWN`, `WI-0093-OWN`, and `WI-0094-OWN` (plus all M3/M4 `OWNER`/`EXTERNAL` gates) remain strictly **`UNMET`**.

| Batch | Packet File | WIs Included (Strict Order) | Migrations / Oracles Used | Target Spine Mounts (`DEC-015`) |
|---|---|---|---|---|
| **M5 Batch 1** | `docs/packets/M5-BATCH-1.md` | `WI-0079A`, `WI-0079B`, `WI-0080A`, `WI-0080B` | `0026`, `0027` · `m5_feeds_expected.json`, `sap_oracle_expected.json` | `/import` (`ConnectorsPanel.tsx`) |
| **M5 Batch 2** | `docs/packets/M5-BATCH-2.md` | `WI-0081A`, `WI-0081B`, `WI-0082A`, `WI-0082B`, `WI-0083` | `0028`, `0029` · `warehouse_ingest_expected.json`, `star_schema_expected.json` | `/import`, `/setup` (`BiServingPanel.tsx`) |
| **M5 Batch 3** | `docs/packets/M5-BATCH-3.md` | `WI-0084A`, `WI-0084B`, `WI-0085A`, `WI-0085B` | `0030`, `0031` · `benchmarks_v1_oracle.json` | `/setup` (`ResidencyPanel.tsx`), `/statements?tab=dashboards` (`BenchmarksPanel.tsx`) |
| **M5 Batch 4** | `docs/packets/M5-BATCH-4.md` | `WI-0086A`, `WI-0086B`, `WI-0087A`, `WI-0087B`, `WI-0088` | `0032` · `docs/adr/0006-*.md`, `docs/m5-gate-review.md` | `/coa-mapper` (`MarketplaceDrawer.tsx`), `/statements` (`MobileCompanionBar.tsx`) |
| **M6 Batch 1** | `docs/packets/M6-BATCH-1.md` | `WI-0089A`, `WI-0089B`, `WI-0089C`, `WI-0090A`, `WI-0090B` | `0033`, `0034` · `ma_oracle.json`, `plugin_vm_oracle.json` | `/statements?tab=ma` (`MaFundraisingPanel.tsx`), `/model-grid?tab=planning` (`PluginStudioPanel.tsx`) |
| **M6 Batch 2** | `docs/packets/M6-BATCH-2.md` | `WI-0091A`, `WI-0091B`, `WI-0091C`, `WI-0092A`, `WI-0092B` | `0035`, `0036` · `copilot_eval_oracle.json`, `payout_oracle.json` | `/statements?tab=ai` (`AiIntelligencePanel.tsx`), `/coa-mapper` (`MarketplaceDrawer.tsx`) |
| **M6 Batch 3** | `docs/packets/M6-BATCH-3.md` | `WI-0093A`, `WI-0093B`, `WI-0094` | `0037` · `partner_benchmarks_oracle.json`, `docs/m6-gate-review.md` | `/statements?tab=dashboards` (`BenchmarksPanel.tsx`) |
