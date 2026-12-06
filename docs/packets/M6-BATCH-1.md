# Dispatch Packet — `M6-BATCH-1` (Wave 9: `WI-0089A`, `WI-0089B`, `WI-0089C`, `WI-0090A`, `WI-0090B`)

- **Role**: Executor (**Gemini 3.5 Flash Lite**) · **Playbook**: `docs/EXECUTOR_PLAYBOOK.md`
- **Pre-Staged by Neon (`S-016`, `DEC-045`)**:
  - Tables `#75 ma_transaction`, `#76 equity_round_instrument` (`0033`), and `#77 plugin_execution_run` (`0034`) unlocked in `scripts/schema-scope.mjs`.
  - Golden oracles `fixtures/oracles/ma/ma_oracle.json` & `fixtures/oracles/plugins/plugin_vm_oracle.json` committed.
- **Next Batch Immediately After**: `docs/packets/M6-BATCH-2.md` (`WI-0091A` – `WI-0092B`).

---

## §WI-0089A · M&A Purchase Accounting & Cap-Table Dilution Core (`E1`, `E3`, `E11`, `FX4`)
1. **Inspect**: `fixtures/oracles/ma/ma_oracle.json`.
2. **Create `shared/ma.ts`, pure `core/modules/ma.ts` (export from `core/index.ts`), and `core/modules/ma.test.ts`**:
   - Pure `evaluateAcquisitionProForma(input)` using `Decimal` / `money()` (zero JS float math!):
     - Rejects `cashConsideration + stockConsideration !== purchasePrice` with error code `'MA_CONSIDERATION_MISMATCH'`, and rejects `acquirerShares <= 0` or `acquirerSharePrice <= 0` with `'MA_INVALID_SHARE_COUNT'`.
     - Computes:
       - `newSharesIssued = stockConsideration / acquirerSharePrice` (scale 0 integer string)
       - `targetNetIdentifiableAssets = targetIdentifiableAssets - targetLiabilitiesAssumed`
       - `goodwill = purchasePrice - targetNetIdentifiableAssets`
       - `proFormaAssets = acquirerAssets - cashConsideration + targetIdentifiableAssets + goodwill`
       - `proFormaLiabilities = acquirerLiabilities + targetLiabilitiesAssumed`
       - `proFormaEquity = acquirerEquity + stockConsideration`
       - `proFormaImbalance = proFormaAssets - (proFormaLiabilities + proFormaEquity)` (MUST be `"0.00"`)
       - `standaloneEps = acquirerNetIncome / acquirerShares` (scale 2)
       - `afterTaxAdjustment = (preTaxSynergies - incrementalAmortization) * (1 - taxRate)` (scale 2)
       - `proFormaNetIncome = acquirerNetIncome + targetNetIncome + afterTaxAdjustment` (scale 2)
       - `proFormaShares = acquirerShares + newSharesIssued` (scale 0)
       - `proFormaEps = proFormaNetIncome / proFormaShares` (scale 2)
       - `epsDelta = proFormaEps - standaloneEps` (scale 2)
       - `epsDeltaPct = (epsDelta / standaloneEps) * 100` (scale 2; `null` if `standaloneEps === 0`)
       - `accretionStatus`: `'accretive'` if `epsDelta > 0`, `'dilutive'` if `epsDelta < 0`, else `'neutral'`.
   - Pure `evaluateEquityRoundDilution(input)`:
     - Rejects non-positive `preMoneyShares` or negative investment with `'MA_INVALID_SHARE_COUNT'`.
     - `pricedRoundSharePrice = preMoneyValuation / preMoneyShares` (scale 2).
     - `newInvestorShares = newMoneyInvested / pricedRoundSharePrice` (scale 0).
     - `capPrice = safeValuationCap / preMoneyShares`; `discountPrice = pricedRoundSharePrice * (1 - safeDiscountPct / 100)`; `safeConversionPrice = min(capPrice, discountPrice)` (scale 2).
     - `safeShares = safePrincipal / safeConversionPrice` (scale 0).
     - `postRoundTotalShares = preMoneyShares + newInvestorShares + safeShares`.
     - Ownership percentages (`founderOwnershipPct`, `newInvestorOwnershipPct`, `safeHolderOwnershipPct`) computed with largest-remainder `allocate(money('100.00'), weights, 2)` so `totalOwnershipPct === "100.00"` ALWAYS!
3. **Tests (`core/modules/ma.test.ts`)**: load `fixtures/oracles/ma/ma_oracle.json` and assert exact string equality on EVERY expected field of `acquisitionCase`, `dilutionCase`, and both negative error codes.
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/modules/ma.test.ts && npm run verify:fast`.

---

## §WI-0089B · M&A & Fundraising Persistence & API (`0033_m6_ma_fundraising.sql`)
1. **Create `db/migrations/0033_m6_ma_fundraising.sql`** (brings total to `76` base tables):
   - Create `#75 ma_transaction`:
     `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `deal_name text NOT NULL`, `purchase_price NUMERIC(28,6) NOT NULL`, `cash_consideration NUMERIC(28,6) NOT NULL`, `stock_consideration NUMERIC(28,6) NOT NULL`, `goodwill NUMERIC(28,6) NOT NULL`, `pro_forma_eps NUMERIC(28,6) NOT NULL`, `accretion_status text NOT NULL CHECK (accretion_status IN ('accretive','dilutive','neutral'))`, `payload_json jsonb NOT NULL`, `created_by uuid NOT NULL REFERENCES app_user(id)`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`.
   - Create `#76 equity_round_instrument`:
     `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `round_name text NOT NULL`, `pre_money_valuation NUMERIC(28,6) NOT NULL`, `new_money_invested NUMERIC(28,6) NOT NULL`, `post_round_total_shares NUMERIC(28,6) NOT NULL`, `founder_ownership_pct NUMERIC(28,6) NOT NULL`, `payload_json jsonb NOT NULL`, `created_by uuid NOT NULL REFERENCES app_user(id)`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`.
   - **Recipe A + E**: Register sentinel in `server/db/migrate.ts`, classify `#75` & `#76` in `shared/privacy.ts`, run `npx tsx scripts/schema-parity.ts --update`.
2. **Create `server/db/repositories/ma.ts` & Update `server/app.ts`**:
   - Expose `GET/POST /api/companies/:companyId/ma/transactions` and `GET/POST /api/companies/:companyId/ma/rounds` (`owner`/`editor` writes, `viewer` -> `403`, never mutates closed `gl_line` actuals, chained `audit_log`).
3. **Tests**: `shared/privacy.test.ts`, `server/db/schema.test.ts` (`0033`), `server/server.test.ts` (`"WI-0089B HTTP M&A"` — ties to `ma_oracle.json`, `401`, `403` viewer & foreign tenant, `422 MA_CONSIDERATION_MISMATCH`, `verifyCompanyAuditLog`).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run shared/privacy.test.ts server/db/schema.test.ts && npx vitest run server/server.test.ts -t "WI-0089B" && npm run verify:fast`.

---

## §WI-0089C · M&A & Fundraising UI Panel (`/statements?tab=ma`, `DEC-015`)
1. **Update `src/api/client.ts`**: add `listMaTransactions`, `createMaTransaction`, `listEquityRounds`, `createEquityRound` + tests in `src/api/client.test.ts`.
2. **Create `src/components/MaFundraisingPanel.tsx`** and mount inside `src/pages/StatementsPage.tsx` (`?tab=ma`, `DEC-015`):
   - Displays acquisition accretion/dilution waterfall (`goodwill`, `proFormaImbalance`, `standaloneEps` -> `proFormaEps`) and cap-table ownership breakdown (`tabular-nums`, zero client math, zero `.rounded-full` pills, zero extra `<h1>`, 5 UI states).
3. **Tests**: `src/api/client.test.ts`, `src/planning.test.tsx` (`"WI-0089C MaFundraisingPanel"`).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run src/api/client.test.ts src/planning.test.tsx && npm run verify:fast`.

---

## §WI-0090A · Sandboxed Deterministic Plugin VM Core (`EXT2`)
1. **Inspect**: `fixtures/oracles/plugins/plugin_vm_oracle.json`.
2. **Create `shared/plugins.ts`, pure `core/plugins/sandbox.ts` (export from `core/index.ts`), and `core/plugins/sandbox.test.ts`**:
   - Define discriminated AST schema (`PluginExprNode`): `lit` (Decimal string), `var` (identifier name), `add`/`sub`/`mul`/`div` (`left`, `right`), `repeat` (`count`, `body`).
   - Hard-ban `FORBIDDEN_IDENTIFIERS = new Set(['process', 'fetch', 'globalThis', 'eval', 'Function', 'require', 'window', 'document', 'constructor', '__proto__', 'prototype'])`: any `var` matching throws/returns `{ status: 'error', errorCode: 'PLUGIN_SANDBOX_VIOLATION' }`.
   - Enforce `fuelLimit = Math.min(input.fuelLimit, 500)`; decrement fuel by 1 on every node evaluation & repeat step; when fuel hits 0 before completion return `{ status: 'error', errorCode: 'PLUGIN_FUEL_EXCEEDED', fuelUsed }`.
   - `div` by zero returns `null` (never `Infinity`/`NaN`). Zero `eval`, zero `new Function`, zero Node `vm`.
3. **Tests (`core/plugins/sandbox.test.ts`)**: load `fixtures/oracles/plugins/plugin_vm_oracle.json` and assert every case (`gross_margin_expr` -> `"175000.00"`, `div_by_zero_safe_null` -> `null`, `fuel_exhaustion_abort` -> `PLUGIN_FUEL_EXCEEDED`, all 6 `forbiddenIdentifiers` -> `PLUGIN_SANDBOX_VIOLATION`).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/plugins/sandbox.test.ts && npm run verify:fast`.

---

## §WI-0090B · Plugin Runtime API & Studio UI (`0034_m6_plugin_runs.sql`, `EXT1–2`)
1. **Create `db/migrations/0034_m6_plugin_runs.sql`** (brings total to `77` base tables):
   - Create `#77 plugin_execution_run`:
     `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `listing_id uuid NOT NULL`, `fuel_limit integer NOT NULL CHECK (fuel_limit > 0 AND fuel_limit <= 500)`, `fuel_used integer NOT NULL CHECK (fuel_used >= 0)`, `status text NOT NULL CHECK (status IN ('ok','error'))`, `output_json jsonb NOT NULL`, `error_code text`, `executed_by uuid NOT NULL REFERENCES app_user(id)`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`, `FOREIGN KEY (company_id, listing_id) REFERENCES marketplace_listing(company_id, id) ON DELETE CASCADE`.
   - **Recipe A + E**: Register sentinel in `server/db/migrate.ts`, classify `#77` in `shared/privacy.ts`, run `npx tsx scripts/schema-parity.ts --update`.
2. **Create `server/db/repositories/plugins.ts` & Update `server/app.ts`**:
   - Expose `GET /api/companies/:companyId/plugins/runs` and `POST /api/companies/:companyId/plugins/:listingId/evaluate` (`owner`/`editor`; verifies listing exists & active, runs `evaluatePluginAst` strictly as dry-run proposal — NEVER writes to `gl_line`/`plan_line`, persists `plugin_execution_run`, appends `audit_log`; `viewer` -> `403`).
3. **Update `src/api/client.ts` & Create `src/components/PluginStudioPanel.tsx`** (mount inside `src/pages/ModelGridPage.tsx` `?tab=planning`, `DEC-015`):
   - Add `listPluginRuns`, `evaluatePlugin` to `src/api/client.ts` + tests in `src/api/client.test.ts`.
   - `PluginStudioPanel.tsx`: shows dry-run proposal output, fuel meter (`fuelUsed / fuelLimit`), sandbox violation error banners, 5 UI states, zero `.rounded-full` pills, zero extra `<h1>`.
4. **Tests**: `shared/privacy.test.ts`, `server/db/schema.test.ts` (`0034`), `server/server.test.ts` (`"WI-0090B HTTP Plugin VM"`), `src/api/client.test.ts`, `src/planning.test.tsx` (`"WI-0090B PluginStudioPanel"`).
5. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run shared/privacy.test.ts server/db/schema.test.ts src/api/client.test.ts src/planning.test.tsx && npx vitest run server/server.test.ts -t "WI-0090B" && npm run verify:fast`.
