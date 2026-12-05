# OneFP&A — Archived Taskboard Ledger (M0–M3 Wave 3 Verified History)

> Authority: `MASTER_PROMPT.md` v1.4 · `ADR-0005` (`DEC-027`) · `DEC-041` (TASKBOARD `< 80 KB` hard size cap).
> Companion Full Verbatim Ledger: [`docs/taskboard-archive.md`](../taskboard-archive.md) (contains verbatim `WI-0001`–`WI-0058B` rows, attestations, historical gates, and M0–M3 Wave 0 handovers).
> Full M0–M6 Plan of Record: [`docs/WORK_PLAN.md`](../WORK_PLAN.md) (generated from [`docs/SCOPE_REGISTER.md`](../SCOPE_REGISTER.md)).

---

## §1 · Verified Milestone Archive Index

| Milestone / Wave | Work Items Archived | Status | Primary Evidence & Gate Review |
|---|---|---|---|
| **M0 Foundation** | `WI-0001`–`WI-0011` (`WI-0005B`, `WI-0005C`) | `VERIFIED` | Verbatim ledger & attestations in `docs/taskboard-archive.md`; `S1–S8`, `P01–P12`, `INT1–INT13` green. |
| **M1 The Spine** | `WI-0012`–`WI-0028` (`WI-0021A`) | `VERIFIED` | [`docs/m1-gate-review.md`](../m1-gate-review.md) (`G1–G10` green, PR #3 merged, CI Playwright run `45629264032`). |
| **M2 Planning Suite** | `WI-0029`–`WI-0044` | `VERIFIED` | [`docs/m2-gate-review.md`](../m2-gate-review.md) (`25` tables, `FC1–3`, `COL1–3`, `CON1–5`, `DOC1–3`, `LOC1–4`). |
| **M3 Baseline & Wave 0 Repairs** | `WI-0045`–`WI-0048A`, `WI-R1`–`WI-R7` | `VERIFIED` | `docs/taskboard-archive.md` + `docs/m3-gate-review.md` (`CLS1–4`, `EXC-001..028`, `FX1–5`, `AI1–8`, `FD-001..005` closed). |
| **M3 Wave 1 Core Modules** | `WI-0049A`–`WI-0050C` | `VERIFIED` | `docs/taskboard-archive.md` + `docs/m3-gate-review.md` (`capex.test.ts` 5/5, `treasury.test.ts` 5/5, `0009–0010`). |
| **M3 Wave 2 Commercial & LRP** | `WI-0051A`–`WI-0054C` | `VERIFIED` | Archived Dec 4 (`DEC-041`) into `docs/taskboard-archive.md`; `sales.test.ts` 5/5, `metrics.test.ts` 5/5, `profitability.test.ts` 5/5 (10k allocate), `planning.test.ts` 8/8 (`lrp_oracle.json`, `0011–0014`). |
| **M3 Wave 3 ERPs, Lineage & Add-ins** | `WI-0055A`–`WI-0058B` | `VERIFIED` *(subject to `D1`/`D3`/`D4` retro-trace audit)* | Archived Dec 4 (`DEC-041`) into `docs/taskboard-archive.md`; `integrations.test.ts` 4/4, `lineage.test.ts` 3/3, `server.test.ts` Excel/Sheets `409`/`Idempotency-Key` (`0015–0016`). |

---

## §2 · Archived M3 Wave 2–3 Evidence Summary (`WI-0051A`–`WI-0058B`)

| WI | Oracle / Gate Proof | Verified Summary |
|---|---|---|
| `WI-0051A..C` | `fixtures/oracles/sales/sales_oracle.json`, `0011_m3_sales.sql` | Pure ramped quota & progressive accelerator tiers compiling to `/core/planning`, RBAC `/sales*`, `SalesPlanningPanel` inside `/model-grid?tab=planning`. |
| `WI-0052A..C` | `fixtures/oracles/metrics/saas_oracle.json`, `0012_m3_saas_cohorts.sql` | Extended single `/core/metrics#METRIC_DEFINITIONS` (`RPT1`) with ARR/NRR/GRR/Logo Churn (`n/m`)/CAC/LTV:CAC/Magic Number/Rule of 40 + `/statements?tab=dashboards`. |
| `WI-0053A..C` | `fixtures/oracles/profitability/profitability_oracle.json`, `0013_m3_profitability.sql` | Largest-remainder `allocate` (`10,000` cases, zero penny drift) tying 100% to GL expense pools + `ProfitabilityPanel` inside `/statements?tab=bva`. |
| `WI-0054A..C` | `fixtures/oracles/planning/lrp_oracle.json`, `0014_m3_lrp.sql` | Plug-free 3–5Yr articulating BS/PL/CF (`A - (L+E) = 0.00`), `[cite:lrp:*]` MD&A bridge, `NAR2` Board Pack `'lrp'` tie-out (`UI==XLSX==PDF==PPTX`). |
| `WI-0055A..C` | `fixtures/oracles/connectors/erp_m3_expected.json`, `0015_m3_erps.sql` | Class A NetSuite & Dynamics 365 fixtures (8-file `CHECKSUMS.json`), single `commitImport` (`CON1`), SAP/Oracle kept blocked until M5. |
| `WI-0056A..C` | `fixtures/oracles/lineage/lineage_oracle.json`, `0016_m3_lineage.sql` | Multi-hop DAG (`lineage_node`/`lineage_edge`), pre-commit DQ emitting `EXC-*`, Drill-to-Source breadcrumbs keeping `#DRILL` Σ check. *(Audited for thrash in `D3`).* |
| `WI-0057A..B` | `fixtures/oracles/spreadsheets/excel_sync_oracle.json` | Canonical `/spreadsheets/excel/{pull,push}`, `expectedVersion` `409`, `Idempotency-Key` `CC2`, `Office.js` manifest XML. `WI-0057-EXT` remains `DEFERRED(M3_EXTERNAL)`. *(Audited for dedup in `D4`).* |
| `WI-0058A..B` | `fixtures/oracles/spreadsheets/sheets_sync_oracle.json` | Canonical `/spreadsheets/sheets/{pull,push}`, `hard_closed -> 409 PERIOD_LOCKED`, zero-math `Code.gs` Apps Script. `WI-0058-EXT` remains `DEFERRED(M3_EXTERNAL)`. *(Audited for dedup in `D4`).* |

> Verbatim §13.9 Work-Integrity Codex attestations for `WI-0001`–`WI-0058B` are preserved losslessly in `docs/taskboard-archive.md`.
