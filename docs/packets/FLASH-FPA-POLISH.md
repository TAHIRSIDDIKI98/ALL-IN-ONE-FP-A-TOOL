# Packet `FLASH-FPA-POLISH` — All-in-One FP&A Analyst Polish (`WI-0107A` -> `WI-0107C`)

> **Executor**: **Gemini 3.5 Flash Lite** (`ROLE=EXECUTOR`) · **Target Queue**: `docs/EXECUTOR_LOG.md §1E` (`WI-0107A`, `WI-0107B`, `WI-0107C`)
> **Authority**: `DEC-049` · `SPEC §13.3` · Oracle: `fixtures/oracles/wave12/fpa_polish_oracle.json`
> **Hard Rules**:
> - **ZERO new SQL migrations / tables** (stay frozen at `86` base tables + `5` BI views). Custom KPI definitions persist cleanly in `#86 ai_chat_thread` under reserved `thread_id = '__sys:custom_kpis'` (filtered out of chat lists per `WI-0105A`).
> - **ZERO client-side monetary/financial math**: Sliders MUST call existing server `/api/companies/:companyId/planning/drivers/preview`; Budget extraction MUST parse/sum via server `/core/budget`; Formula Builder MUST evaluate purely inside `/core/metrics` using `Decimal` (ZERO `eval`, ZERO `Function`).
> - **ZERO 8th UI routes (`DEC-015`), ZERO `.rounded-full` status pills (`TASTE1`), single `<h1>` (`U1`), ZERO `any`/`console.*`**.
> - Reuse existing test suites (`core/metrics/metrics.test.ts`, `server/wave11.test.ts`, `src/wave11.test.tsx`, `src/planning.test.tsx`).

---

## §WI-0107A — AI Document-to-Budget Extraction Workflow (`/import`)

1. **Schemas (`shared/wave11Sync.ts` or `shared/planning.ts`)**:
   - Export `BudgetExtractRequestSchema`: `{ companyId?: z.string().uuid().optional(), documentText: z.string().min(1).max(500_000), currency: z.enum(['USD', 'EUR', 'GBP', 'JPY', 'KWD', 'CAD', 'AUD']).default('USD'), periodHint: z.string().optional(), prompt: z.string().optional() }`.
   - Export `BudgetExtractResponseSchema`: `{ disclosure: z.literal('AI-drafted — verify before use'), extractionMode: z.enum(['structured_csv', 'gemini_extracted']), currency: z.string(), scale: z.number().int(), lines: z.array(z.object({ rowNo: z.number().int(), accountCode: z.string(), periodCode: z.string(), amountStorage: z.string(), amountDisplay: z.string() })), totalStorage: z.string(), totalDisplay: z.string(), issues: z.array(z.object({ rowNo: z.number().int(), reason: z.string() })) }`.
2. **Backend Endpoint (`server/api/aiSuite.ts`)**:
   - Register `POST /api/ai/extract-budget` behind `requireAuth` + `standardJson` + optional `requireCompanyActor` when `companyId` supplied.
   - If `documentText` parses cleanly directly via `parseBudgetCsv(documentText)` (headers present & `lines.length > 0 || issues.length > 0` without `MISSING_COLUMN`), use `extractionMode: 'structured_csv'` and compute totals with `sumBudgetAmounts` + `serialize(..., scale)` (`0` for `JPY`, `3` for `KWD`, `2` otherwise).
   - Otherwise (unstructured memo/table text), call Gemini (`gemini-3.1-flash-lite` / `gemini-4-hydrogen`) with structured JSON/CSV normalization instruction asking ONLY for canonical `account_code,period,amount` CSV rows, then validate EVERY Gemini-emitted row through `parseBudgetCsv` & `sumBudgetAmounts` (outside `NODE_ENV === 'test'`, fail closed with `503` if `GEMINI_API_KEY` missing — never fabricate lines!).
   - ALWAYS include `disclosure: 'AI-drafted — verify before use'`.
3. **Frontend API & UI (`src/api/client.ts`, `src/components/BudgetImportPanel.tsx`, `src/pages/ImportWizardPage.tsx`)**:
   - Add `extractBudgetFromDocument(...)` in `src/api/client.ts`.
   - Add an `"AI Document-to-Budget Extract"` section in `src/components/BudgetImportPanel.tsx`:
     - File upload (`.csv`, `.txt`, `.tsv`, `.md`) or paste textarea -> `"Extract Budget Lines (AI Preview)"` button.
     - Displays `"AI-drafted — verify before use"` warning banner (`AID1`), `tabular-nums` preview table (`accountCode`, `periodCode`, `amountDisplay`), any row-level `issues`, and an explicit `"Confirm & Stage into Budget Import"` button that populates the existing `csvText` staging state cleanly (human confirms import — never silent auto-commit!).
4. **Tests (`server/wave11.test.ts` + `src/wave11.test.tsx`)**:
   - Prove `usdSample` (`185500.750000` / `'185500.75'`), `jpySample` (`2100000.000000` / `'2100000'`), and `invalidSample` (`INVALID_PERIOD:P99`, `NOT_NUMERIC`) from `fpa_polish_oracle.json` tie 100%, `401` unauth / `403` foreign tenant, and UI confirm flow populates import state without auto-committing.

---

## §WI-0107B — Interactive What-If Sensitivity Sliders (`/model-grid?tab=planning`)

1. **Frontend API Check (`src/api/client.ts`)**:
   - Verify existing `previewDriverPlan` (`POST /api/companies/:companyId/planning/drivers/preview`) and `commitDriverPlan` (`POST /api/companies/:companyId/planning/drivers/commit`) support `DriverPlanPreviewRequest` cleanly; no backend route changes needed (`FC1`, `FC3`, `E11`) unless a typed helper simplifies delta formatting.
2. **Frontend UI (`src/pages/ModelGridPage.tsx` inside `PlanningView`)**:
   - Add a collapsible/card section `"Interactive What-If Sensitivity Sliders"` inside `PlanningView`:
     - Range sliders (`<input type="range" min="-50" max="50" step="1" ... />`) for **Revenue Driver Sensitivity (%)** and **COGS / Cost Driver Sensitivity (%)**, plus `"Reset 0%"`, `"Preview Impact"`, and `"Save Shocked Scenario"` buttons (`data-testid="sensitivity-rev-slider"`, `data-testid="sensitivity-cogs-slider"`).
     - Note: When scaling driver strings for preview request (`amount` / `baseAmount`), build decimal factor server-side OR send scaled decimal string? **IMPORTANT (`E1` / `core` law)**: Zero floating-point financial math in `src/`! Wait: to obey `"ZERO client-side money math"`, build a tiny pure decimal percent-adjust helper in `/core/planning/index.ts` OR apply slider shocks cleanly as explicit server-computed `DriverDefinitionInput`? Even cleaner: export a pure helper in `/core/planning/index.ts` (`applyPercentageShockToDrivers(drivers, shocks)` using `/core/money` `mul`/`add` — and let client EITHER pass percentages cleanly via an optional `shocks` map on `POST .../planning/drivers/preview` OR call the `/core` helper? Wait: `src/` MUST NOT do monetary math itself (`E1`). Putting optional `shocks?: { revenuePct?: string; cogsPct?: string }` OR scaling in server handler via `applyPercentageShockToDrivers` from `/core/planning` keeps **ZERO money math in `src/`**!).
     - Let's do it that exact cleanest way:
       1. Add pure `applySensitivityShocks(drivers, { revenuePct, cogsPct })` in `core/planning/index.ts` (using `/core/money`).
       2. Accept optional `shocks` field on `DriverPlanPreviewRequestSchema` & `DriverPlanCommitRequestSchema` in `shared/planning.ts`, applied server-side inside existing `POST /planning/drivers/preview` & `.../commit` routes!
       3. UI simply passes `{ scenarioId, name, periods, drivers, shocks: { revenuePct: String(revPct), cogsPct: String(cogsPct) } }` and renders baseline vs shocked period amounts & deltas returned by the server (`tabular-nums`, zero `.rounded-full`, zero browser arithmetic)!
3. **Tests (`core/planning/planning.test.ts` + `src/planning.test.tsx`)**:
   - Assert exact tie-out to `sensitivitySliderVectors` in `fpa_polish_oracle.json` (`+10%` revenue -> `110000.00` / `+30000.00` total; `-5%` cogs -> `38000.00` / `-6000.00` total).
   - Verify UI renders sliders, calls `previewDriverPlan`, never mutates saved plan until `"Save Shocked Scenario"` is clicked (`commitDriverPlan`).

---

## §WI-0107C — Custom KPI Formula Builder (`/statements?tab=dashboards`)

1. **Pure Decimal AST Formula Evaluator (`core/metrics/index.ts`)**:
   - Export `evaluateCustomKpiFormula(params: { formula: string; variables: Readonly<Record<string, string>>; scale?: 0 | 2 | 3 })`:
     - Strict recursive-descent tokenizer + parser supporting **ONLY**:
       - Numeric literals (`\d+(?:\.\d+)?`)
       - Scoped FP&A variable identifiers (`[a-zA-Z][a-zA-Z0-9_.]*`)
       - Operators: `+`, `-` (binary & unary), `*`, `/`, and parentheses `(`, `)`
       - Bounded AST/token limit (`<= 128` tokens, `<= 16` paren depth)
     - **ZERO `eval`, `new Function`, `vm`, method calls, brackets, quotes, or semicolons**: any disallowed character/token or paren/call like `process.exit(1)` or `foo()` returns `{ ok: false, errorCode: 'UNSAFE_TOKEN', message: ... }` (or syntax error)!
     - Unknown variable not in `variables` returns `{ ok: false, errorCode: 'UNKNOWN_IDENTIFIER', ... }`.
     - Division by `0` returns `{ ok: true, value: null, note: 'n/m' }` (`RPT1` honest `'n/m'`).
     - All arithmetic evaluated with `/core/money` (`money`, `add`, `sub`, `mul`, `div`, `serialize(..., scale)`).
2. **Backend Endpoints (`server/app.ts` / `server/api/aiSuite.ts` + `server/db/repositories/wave11Sync.ts`)**:
   - Add `POST /api/companies/:companyId/kpis/custom/evaluate` (requireCompanyActor): validates `{ formula, variables, scale }`, executes `evaluateCustomKpiFormula` using real company metric values + optional test overrides, returns `200 { ok, value, note }` or `422` on invalid/unsafe formula.
   - Add `GET /api/companies/:companyId/kpis/custom` & `POST /api/companies/:companyId/kpis/custom` (owner/editor write, viewer `403`!): evaluates first (rejects unsafe/syntax formulas `422`), then saves `{ id, key, label, formula, unit, scale, lastValue }` array inside **`ai_chat_thread`** (`#86`, 86 tables unchanged!) under reserved `thread_id = '__sys:custom_kpis'` via `upsertAiChatThread` + audited in `audit_log`. Confirm `listAiChatThreads` excludes `'__sys:%'`.
3. **Frontend API & UI (`src/api/client.ts` + `src/components/DashboardsPanel.tsx`)**:
   - Add `evaluateCustomKpi`, `listCustomKpis`, `saveCustomKpi` in `src/api/client.ts`.
   - Mount `"Custom KPI Formula Builder"` inside `src/components/DashboardsPanel.tsx` (`/statements?tab=dashboards`): inputs for KPI Label, Formula expression (helper chips showing allowed tokens like `pl.revenue`, `pl.cogs`, `pl.ebitda` using `rounded border`, NEVER `.rounded-full`!), `"Evaluate"` button, live `"Saved Formula KPIs"` table (`tabular-nums`, `'n/m'` on null), and read-only guard for `viewer`.
4. **Tests (`core/metrics/metrics.test.ts` + `server/wave11.test.ts` + `src/wave11.test.tsx`)**:
   - Prove all 5 `customKpiFormulaVectors` (`gross_margin_pct` -> `'64.00'`, `ebitda_margin_jpy` -> `'30.00'`, `divide_by_zero_null` -> `null / 'n/m'`, `reject_unsafe_token` -> `'UNSAFE_TOKEN'`, `reject_unknown_variable` -> `'UNKNOWN_IDENTIFIER'`).
   - Prove `POST .../kpis/custom` persists in `#86`, does NOT appear in `GET /api/ai/threads/:companyId`, rejects `viewer` (`403`) & `401`/`403` cross-tenant, and UI evaluates + saves cleanly in `/statements?tab=dashboards`.

### Batch Exit for `FLASH-FPA-POLISH`
- Run: `npx tsc --noEmit && npx vitest run core/metrics/metrics.test.ts core/planning/planning.test.ts server/wave11.test.ts src/wave11.test.tsx src/planning.test.tsx && npm run verify:fast`
- Update `docs/EXECUTOR_LOG.md §1E` (`WI-0107A`, `WI-0107B`, `WI-0107C` -> `EXISTS_UNVERIFIED`) + append §2 entries, then proceed IMMEDIATELY to **`docs/packets/FLASH-AUDIT-CLOSE.md`**.
