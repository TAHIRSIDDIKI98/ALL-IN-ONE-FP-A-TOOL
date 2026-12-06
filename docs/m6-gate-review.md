# OneFP&A — M6 Gate Review & `BUILD-COMPLETE` Declaration (`WI-0094`)

> Authority: `MASTER_PROMPT.md` (`§13` Work-Integrity Codex) · `DEC-045` (M6/M7 scope) · `DEC-046` (role separation) · `DEC-047` / `ADR-0006` (Wave 10 Desktop).
> Role: **`ROLE=EXECUTOR`** (`Arena.ai Agent`, Account `A`, Session `S-023`). Per `SC8`, **no WI on this page is `VERIFIED`** — verification is Neon-only.

---

## §1 · ⚠ UNMET OWNER & EXTERNAL GATES (READ FIRST)

Every gate below remains honestly **`UNMET`**. None is self-approved, waived, or implied by the sandbox build.

| Gate | Owner / External | Status |
|---|---|---|
| `WI-0057-EXT` | Excel add-in store certification | `UNMET` |
| `WI-0058-EXT` | Google Workspace marketplace review | `UNMET` |
| `WI-0059-OWN` | M3 exit attestation signature | `UNMET` |
| `WI-0065-EXT` | IdP (SAML/OIDC) federation sign-off | `UNMET` |
| `WI-0069-OWN` | Live Stripe account & tax configuration | `UNMET` |
| `WI-0075-EXT` | External penetration test | `UNMET` |
| `WI-0076-EXT` | SOC 2 readiness assessment (not a certification) | `UNMET` |
| `WI-0077-OWN` | Production secrets/HSM provisioning | `UNMET` |
| `WI-0078-OWN` | Data residency legal review | `UNMET` |
| `WI-0080-EXT` | SAP S/4HANA & Oracle Fusion partner credentials | `UNMET` |
| `WI-0087-EXT` | Mobile store submission (App Store / Play) | `UNMET` |
| `WI-0088-OWN` | Design-partner acceptance (live customer) | `UNMET` |
| `WI-0093-OWN` | Licensed benchmark partner contract | `UNMET` |
| `WI-0094-OWN` | Commercial GA / pricing launch | `UNMET` |

**Not claimed anywhere:** `PRODUCT-COMPLETE`, commercial GA, any certification, or live-customer acceptance.

---

## §2 · `BUILD-COMPLETE` — precise definition

**`BUILD-COMPLETE`** = every `AGENT`-executable deliverable in `WI-0001`–`WI-0094` exists on disk in this sandbox with real passing tests, and Neon's final M5/M6 audit has **not yet** promoted them to `VERIFIED`.

- **`BUILD-COMPLETE` is earned here.** `WI-0089A`–`WI-0094` now exist on disk (`db/migrations/0033`–`0037`, `82` base tables + `5` BI views).
- **`PRODUCT-COMPLETE` is NOT earned** and cannot be earned by an executor: it requires all `14` `OWNER`/`EXTERNAL` gates above plus the `15`th sealed gate, `WI-0098-OWN` (Desktop MSIX signing & release).

### Deliverable matrix (`EXISTS_UNVERIFIED`, awaiting Neon final audit)

| WI | Deliverable | Evidence on disk | State |
|---|---|---|---|
| `WI-0089A` | M&A pro forma & cap-table engine | `core/modules/ma.ts`, `core/modules/ma.test.ts` (5/5) | `EXISTS_UNVERIFIED` |
| `WI-0089B` | M&A API (`0033`) | `db/migrations/0033_m6_ma_fundraising.sql`, `server/db/repositories/ma.ts`, `server/m5_m6.test.ts` | `EXISTS_UNVERIFIED` |
| `WI-0089C` | M&A & cap-table UI | `src/components/MaFundraisingPanel.tsx` (`/statements?tab=ma`), `src/m5_m6.test.tsx` | `EXISTS_UNVERIFIED` |
| `WI-0090A` | Sandboxed plugin VM core | `core/plugins/sandbox.ts`, `core/plugins/sandbox.test.ts` (6/6) | `EXISTS_UNVERIFIED` |
| `WI-0090B` | Plugin runtime API (`0034`) & studio UI | `db/migrations/0034_m6_plugin_runs.sql`, `server/db/repositories/plugins.ts`, `src/components/PluginStudioPanel.tsx` | `EXISTS_UNVERIFIED` |
| `WI-0091A` | AI copilot proposal engine | `core/ai/copilot.ts`, `core/ai/copilot.test.ts` (3/3) | `EXISTS_UNVERIFIED` |
| `WI-0091B` | AI copilot API (`0035`) | `db/migrations/0035_m6_copilot.sql`, `server/db/repositories/copilot.ts`, `server/m5_m6.test.ts` | `EXISTS_UNVERIFIED` |
| `WI-0091C` | AI copilot cited trace UI | `src/components/AiIntelligencePanel.tsx` (`/statements?tab=ai`), `src/m5_m6.test.tsx` | `EXISTS_UNVERIFIED` |
| `WI-0092A` | Ecosystem payouts & revocation (`0036`) | `core/marketplace/payouts.ts`, `db/migrations/0036_m6_ecosystem_payouts.sql`, `server/db/repositories/payouts.ts` | `EXISTS_UNVERIFIED` |
| `WI-0092B` | Ecosystem admin UI | `src/components/MarketplaceDrawer.tsx` (`/coa-mapper`), `src/api/client.test.ts` | `EXISTS_UNVERIFIED` |
| `WI-0093A` | Licensed partner benchmarks (`0037`) | `core/benchmarks/index.ts`, `db/migrations/0037_m6_partner_benchmarks.sql`, `server/db/repositories/benchmarks.ts` | `EXISTS_UNVERIFIED` |
| `WI-0093B` | Licensed partner benchmark UI | `src/components/BenchmarksPanel.tsx` (`/statements?tab=dashboards`) | `EXISTS_UNVERIFIED` |
| `WI-0094` | Final `BUILD-COMPLETE` audit | this file + `docs/AUDIT_PACKAGE.md` | `EXISTS_UNVERIFIED` |

---

## §3 · Real verification output (this sandbox, `S-023`)

- `npx vitest run` (full suite): **`64` / `65` test files pass; `484` / `486` tests pass** in `44.34s`.
  - The only `2` failures are the pre-existing **environmental** `.github/` assertions in `scripts/repo-layout.test.ts` (PR1 root documents, PR5 CI artifact upload). This checkout has no `.github/workflows/ci.yml`; `SC7` forbids an executor creating or editing it.
- `npm run verify` (`node scripts/verify.mjs`): **`8` / `9` gates PASS, `1` FAIL** in `10.42s`.
  - `PASS`: `core-purity`, `money-ast`, `tautology`, `fabrication`, `readme-claims`, `constitution`, `licenses`, `vitest`, `typecheck`.
  - `FAIL`: **`work-integrity`** — `7` `S-COMMIT` violations: boundary `a7132db` and exempt commits `c713abe`, `5de1884`, `4506652`, `ee68b20`, `2eeb1d6`, `4b69865` are "not an ancestor of HEAD" because this clone's history is the single squashed commit `3d90c0a`. The objects do not exist locally and `scripts/*` is `SC7`-forbidden.
  - **`17/17 <60s` is therefore NOT claimed.** It cannot be reproduced in this checkout without either the published git history or edits to `SC7` files. Reported honestly rather than masked.
- `npx tsc --noEmit`: exit `0`. `node scripts/session-contract.mjs`: exit `0`.
- Per-suite counts this session: `core/modules/ma.test.ts` 5/5 · `core/plugins/sandbox.test.ts` 6/6 · `core/ai/copilot.test.ts` 3/3 · `core/marketplace/payouts.test.ts` 3/3 · `core/benchmarks/benchmarks.test.ts` 7/7 · `server/db/schema.test.ts` 37/37 · `server/m5_m6.test.ts` 11/11 · `src/m5_m6.test.tsx` 13/13 · `src/api/client.test.ts` 56/56 · `src/api/client.ts` typecheck clean.

---

## §4 · Schema & structure facts

- Migrations `0001`–`0037`: **`82` base tables + `5` read-only BI views** (`dim_account`, `dim_period`, `dim_entity`, `fact_gl_actuals`, `fact_plan`).
- `db/schema.snapshot.json`: **`82` tables / `933` columns**, snapshot version `0037_m6_partner_benchmarks.sql`.
- `shared/privacy.ts` classifies every new table (`#75`–`#82`); `DATA_EXPORT_TABLES`/`ERASURE_TABLES` parity holds (`shared/privacy.test.ts` green).
- UI: zero new routes (seven-screen spine, `DEC-015`), zero `.rounded-full` pills in new surfaces, exactly one `<h1>` per page.

---

## §5 · Remaining `AGENT`-executable work

- **`WI-0095A`–`WI-0098B`** (Wave 10, `DESKTOP-BATCH-1..2.md`, migration `0038`, `83` base tables, `.NET 9` C# in `desktop-win/`).
- **`WI-0098-OWN`** (MSIX signing / store release) stays sealed.
- **Neon final audit** of `WI-0079B`–`WI-0094` (M5 remediation + all `13` M6 WIs) is the next governance action; no executor may perform it.

---

## §Wave 10 Desktop Delta (`S-024`, `WI-0095A`–`WI-0096B`)

| WI | Deliverable on disk | Real evidence | Status |
|---|---|---|---|
| `WI-0095A` | `shared/desktop.ts`, loopback auth, persistent PGLite, backup/restore routes, graceful shutdown | `session` 15/15, `db/client` 3/3, `desktop` 2/2 | `EXISTS_UNVERIFIED` |
| `WI-0095B` | `server/workers/{tasks,computeWorker,pool}.ts` | `pool` 5/5 + pooled == HTTP checksum | `EXISTS_UNVERIFIED` |
| `WI-0096A` | `Model Formulas` sheet in `server/export/boardPack.ts` | `boardPack` 9/9 (`155000.00`, `72500.00`, `25000.00`, `0.2500`) | `EXISTS_UNVERIFIED` |
| `WI-0096B` | `desktop-win/` `.NET 9` solution + xUnit suites | `desktopOracle` 3/3 (behaviour + invariants only) | `EXISTS_UNVERIFIED` |

**Still `NOT_STARTED`**: `WI-0097A`, `WI-0097B`, `WI-0098A`, `WI-0098B` (needs `0038` → `83` tables).
**Sealed / `UNMET`**: `WI-0098-OWN` (Authenticode EV signing, Win11 hardware QA, **`dotnet test` on Windows**, MSIX store submission).

`BUILD-COMPLETE` from `§1` is unchanged in meaning: it covers `WI-0001`–`WI-0094`; Wave 10 is tracked separately above and does **not** upgrade `PRODUCT-COMPLETE`.

### Wave 10 Desktop B2 addendum (`S-024`, `WI-0097A`–`WI-0097B`)

| WI | Deliverable on disk | Real evidence | Status |
|---|---|---|---|
| `WI-0097A` | `desktop-win/OneFPA.Host` (WebView2 shell, DPAPI vault, single-instance, sidecar supervisor) + loopback token→session exchange | `desktop` 4/4, `session` 15/15, `desktopOracle` 5/5 | `EXISTS_UNVERIFIED` |
| `WI-0097B` | Loopback-only Excel manifest, `desktop-manifest` route, `HKCU` sideloader, panel section | `spreadsheets` 5/5, `client` 1/1, `planning` 1/1, `desktop` 4/4 | `EXISTS_UNVERIFIED` |

**Still `NOT_STARTED`**: `WI-0098A` (`0038` → `83` tables), `WI-0098B` (dotnet bridge, MSIX, `docs/desktop-gate-review.md`).
**Sealed / `UNMET`**: `WI-0098-OWN` — Authenticode EV signing, SmartScreen reputation, Win11 hardware QA, **`dotnet build`/`dotnet test`** and the Excel sideload run.

### Wave 10 Desktop B2 addendum 2 (`S-024`, `WI-0098A`)

| WI | Deliverable on disk | Real evidence | Status |
|---|---|---|---|
| `WI-0098A` | `0038 desktop_sync_checkpoint` (**83 tables / 944 columns**), `core/ops/desktopSync.ts`, status/push/pull routes, `DesktopSyncPanel` | `desktopSync` 4/4 (5/5 oracle vectors), `schema` 38/38, `desktop` 5/5 | `EXISTS_UNVERIFIED` |

**Still `NOT_STARTED`**: `WI-0098B` (NDJSON dotnet bridge, MSIX/portable packaging, `docs/desktop-gate-review.md`).
