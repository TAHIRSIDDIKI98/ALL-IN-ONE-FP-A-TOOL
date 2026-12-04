# OneFP&A

Cloud FP&A platform with verified **M0 Foundation**, **M1 Spine**, **M2 Planning Suite**, and **M3 xP&A + Intelligence** (`Waves 0–3` & Exit Deep Audit `WI-0059` verified in sandbox), actively executing **M4 Launch Scale** (`WAVE-4` unlocked under `DEC-039`; formal Owner/External store gates `WI-0059-OWN`, `WI-0057-EXT`, `WI-0058-EXT` remain `DEFERRED` per `TASKBOARD.md`).

## Current Verified Status

- **Milestone Scope**: **M4 Launch Scale** (`WAVE-4` opened by `DEC-039` with `WI-0060A` onward; M0–M3 `88 / 163` portfolio work items verified across `docs/m3-gate-review.md`).
- **Verified Capabilities (M0–M3)**:
  - **M1 Financial Spine**: Multi-format fiscal calendars (`12month`, NRF `445`/`454`/`544`/`52_53`/`13x4`), decimal-only money math, CSV/XLSX GL & budget imports with quarantine & row accounting (`rowsIn === importedCount + quarantinedCount`), versioned Chart of Accounts mapping, balanced Trial Balance with drill-to-source, articulating P&L / Balance Sheet / Indirect Cash Flow (`A1–A5`), Budget-vs-Actual variance, and audit-tied XLSX/PDF/PPTX Board Packs.
  - **M2 Planning, Collaboration & Controls**: Driver-based modeling (`fixed`, `growth_rate`, `percent_of_account`, `price_times_volume`), rolling forecasts, multi-scenario comparisons, RBAC approval workflow with `@mentions` & notifications, Workforce module compiled via the canonical planning engine, Flux waterfall & PVM bridges, 18-KPI Dashboard & cited Report Builder, 3 data-only industry packs (`saas`, `retail`, `manufacturing`), external connectors (`Google Sheets`, `QuickBooks Online`, `Xero`), M2 Coherent Corpus v2 multi-tenant verification, Partner Migration & Onboarding pipeline (`dry_run` / `stage_commit`), and contextual guidance / UTC temporal boundaries / `en-US` + `ar-SA` RTL + `pseudo` localization (`WI-0043`).
  - **M3 Baseline & Wave 0 Governance / Controls / AI (`WI-0045`–`WI-0048C`, `WI-R1`–`WI-R7`)**:
    - Close Management & Period Locks (`WI-0045`, `CLS1–CLS4`: DAG checklist, live reconciliation gate, soft/hard period locks, owner audited unlock).
    - Exception-Rule Catalog, Owner Inbox & Reversal-Only Rectification (`WI-0046`, 28 rules `EXC-001`..`EXC-028`, `<=90d` waivers, single-path GL reversals).
    - Multi-Entity, Multi-Currency & Consolidation/Eliminations (`WI-0047`, `FX1–FX5`: sourced FX translation, computed CTA `A7`, realized/unrealized revaluation, IC elimination & residual quarantine, NCI tie-out).
    - Two-Tier Planner / Executor Governance (`WI-0047A`, `DEC-025`, `ADR-0004`: `MASTER_PROMPT.md` v1.4 Part 14 + `SPEC.md` Section 7 execution blueprints).
    - Cited AI Variance Commentary, NLQ & Guarded Formula Builder (`WI-0048A`–`C`, `WI-R2`, `WI-R6`, `AI1–AI8`, `AIF1–AIF4`, `NAR1–NAR4`: server chokepoint, PII redaction, prompt-injection defense, live SQL hourly rate-limit `429`, approved-only Board Pack narrative filter, `/statements?tab=ai`).
  - **M3 Wave 1 Operating Modules (`WI-0049A`–`WI-0050C`)**:
    - CapEx & Depreciation (`WI-0049`, `DEC-028`: SL / DDB->SL remaining switch / disposal schedules compiled onto `/core/planning`, `/statements?tab=capex`).
    - 13-Week Direct Cash & Treasury Runway (`WI-0050`, `DEC-029`: direct weekly cash receipts/disbursements, revolver draw/paydown, min-cash breach alerts, GL `bs.asset.cash` Week 1 tie-out, `'n/m'` cash-positive runway, `/statements?tab=treasury`).
  - **M3 Wave 2 Commercial Modules & Long-Range Plan (`WI-0051A`–`WI-0054C`)**:
    - Sales Quotas & Progressive Commission Accelerators (`WI-0051`, `DEC-030`, `/model-grid?tab=planning`).
    - SaaS Unit Economics & Cohorts (`WI-0052`, `DEC-031`: single `/core/metrics` extension `ARR`, `NRR`, `GRR`, `Logo Churn`, `CAC`, `LTV:CAC`, `Magic Number`, `Rule of 40`, `/statements?tab=dashboards`).
    - Dimensional Profitability & Zero-Drift Overhead Allocation (`WI-0053`, `DEC-032`: largest-remainder `allocate` across project/customer/product slices, `/statements?tab=bva`).
    - Long-Range 3–5Yr Articulating Plan & Cited MD&A Bridge (`WI-0054`, `DEC-033`: plug-free `A = L + E` roll-forward & `NAR2` Board Pack `'lrp'` tie-out across UI/XLSX/PDF/PPTX).
  - **M3 Wave 3 ERPs, Stored Lineage & Two-Way Spreadsheets (`WI-0055A`–`WI-0059`)**:
    - NetSuite & Dynamics 365 ERP Connectors (`WI-0055`, `DEC-034`: single-path `commitImport`, `sap_s4`/`oracle_fusion` kept cut-lined until M5, `/import`).
    - Stored Multi-Hop Data Lineage & Pre-Commit DQ (`WI-0056`, `DEC-035`, `LIN1–LIN3`: `0016_m3_lineage.sql` `50` tables, pre-commit `DQ-BAL/COMP/RNG/REF` -> audited `EXC-*` findings, Drill-to-Source breadcrumbs keeping `#DRILL` tie-out).
    - Excel Two-Way Add-in & Google Sheets Two-Way Sidebar (`WI-0057`–`WI-0058`, `DEC-036`–`DEC-037`, `CC1–CC2`: `expectedVersion` `409 MODEL_VERSION_LOCKED`, `409 PERIOD_LOCKED`, durable `Idempotency-Key` replay, Office.js manifest XML & Apps Script `Code.gs` generator inside `/model-grid?tab=planning`).
    - M3 Exit Deep Audit (`WI-0059`, `DEC-038`: compiled in `docs/m3-gate-review.md` with zero open product code debt).
- **Gated / External / CI Boundaries**:
  - **Owner Milestone Sign-off (`WI-0059-OWN`)**: Transition from M3 to **M4 Launch Scale** (`WI-0060A`–`WI-0078-OWN`) remains sealed per `MASTER_PROMPT §8.7` until explicit owner acknowledgement.
  - **External Store Reviews (`WI-0057-EXT`, `WI-0058-EXT`)**: Microsoft AppSource validation and Google Workspace Marketplace OAuth verification remain `DEFERRED(M3_EXTERNAL)`.
  - **Full M0–M6 Roadmap**: All `163` work items across `59` gate families and `11` waves are scheduled in `docs/SCOPE_REGISTER.md` and `docs/WORK_PLAN.md`.
  - **CI-Gated Legs (`Q-004`, `Q-006`)**: Production Neon PostgreSQL parity (`DATABASE_URL`), Firebase Authentication credentials, full `git` history (`S-COMMIT`), and the full CI Chromium E2E matrix execute in GitHub Actions (with local headless Chromium verification run via `playwright-cli` against PGLite).

## Verification

Run the fast pre-flight checks (`tsc`, static honesty/constitution/plan gates, `/core` + `/shared` unit suites):

```bash
npm run verify:fast
```

Run all 16 local sandbox gates (`< 60s`, zero external credentials):

```bash
npm run verify
```

Regenerate or drift-check the Plan of Record and end-user docs:

```bash
npm run plan:check
node scripts/generate-docs.mjs --check
```

## Documentation & Governance

- `MASTER_PROMPT.md` (v1.4) — Constitutional rules, stack, schema, engine contracts, milestone gates, Work-Integrity Codex (Part 13), and Two-Tier Planner/Executor Protocol (Part 14).
- `SPEC.md` — Living specification across M0–M3 plus Section 7 Low-Level AI Conventions and M3 Execution Blueprints (`§7.1`–`§7.14`).
- `TASKBOARD.md` — Active M3+ live ledger (`< 80 KB`) of work items, gate runs, decisions (`DEC-001`–`DEC-038`), salvage ports, attestations, and current handovers (`docs/taskboard-archive.md` holds M0–M2 verbatim history).
- `docs/SCOPE_REGISTER.md` & `docs/WORK_PLAN.{md,csv}` — Complete M0–M6 scope register (`163` items, `59` gate families, `11` waves) deterministically emitted by `scripts/generate-work-plan.mjs`.
- `docs/ui-ux-reference/OneFPA_UI_UX_Reference.html` — Mandatory frontend design constitution across the 7 routes and `?tab=` surfaces.
- `docs/AUDIT_PACKAGE.md` & `docs/FABRICATION_DEBT.md` — Phase C audit evidence dossier, unmet `OWNER`/`EXTERNAL` gates, and debt register (`0` open code/hygiene items).
- `docs/adr/` — Immutable Architecture Decision Records (`ADR-0001`–`ADR-0005`).
- `docs/user-guide/README.md` — Generated end-user guide derived deterministically from `SPEC.md` (`DOC2`).
- `docs/m1-gate-review.md`, `docs/m2-gate-review.md`, & `docs/m3-gate-review.md` — Gate-by-gate evidence reviews for M1, M2, and M3.
