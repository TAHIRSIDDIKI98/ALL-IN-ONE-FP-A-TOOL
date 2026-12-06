# Dispatch Packet — `M6-BATCH-2` (Wave 9: `WI-0091A`, `WI-0091B`, `WI-0091C`, `WI-0092A`, `WI-0092B`)

- **Role**: Executor (**Gemini 3.5 Flash Lite**) · **Playbook**: `docs/EXECUTOR_PLAYBOOK.md`
- **Pre-Staged by Neon (`S-016`, `DEC-045`)**:
  - Tables `#78 ai_copilot_session` (`0035`), `#79 publisher_account`, and `#80 marketplace_usage_payout` (`0036`) unlocked in `scripts/schema-scope.mjs`.
  - Golden oracles `fixtures/oracles/ai/copilot_eval_oracle.json` & `fixtures/oracles/marketplace/payout_oracle.json` committed.
- **Next Batch Immediately After**: `docs/packets/M6-BATCH-3.md` (`WI-0093A` – `WI-0094` Final `BUILD-COMPLETE`).

---

## §WI-0091A · AI Copilot Multi-Step Proposal Core (`AI_EXT1–3`, `AI5`, `AI7`)
1. **Inspect**: `fixtures/oracles/ai/copilot_eval_oracle.json` and `core/ai/index.ts`.
2. **Create `core/ai/copilot.ts` (export from `core/ai/index.ts` & `core/index.ts`), `core/ai/copilot.test.ts`, and extend `shared/ai.ts`**:
   - `buildCopilotStressProposal({ statementLineKey, periodCode, baseAmount, stressPct, maxSteps = 5, requestedSteps = 3 })`:
     - If `requestedSteps > maxSteps || maxSteps > 5` -> throw typed error code `'COPILOT_MAX_STEPS_EXCEEDED'`.
     - Computes exact Decimal `deltaAmount = baseAmount * (stressPct / 100)` (scale 2) and `proposedAmount = baseAmount + deltaAmount` (scale 2).
     - Builds 3 explicit deterministic trace steps (`inspect_actuals`, `compute_driver_delta`, `propose_scenario_diff`), each carrying citation `[cite:${statementLineKey}:${periodCode}]`.
     - Sets `mutatesDatabaseOnPropose: false`, `allNumeralsCited: true`, `disclosure: 'AI-drafted — verify before use'`.
   - `validateCitedCopilotOutput(text: string)`: scans for monetary/numeric tokens (`/\b\d+\.\d{2}\b/`) and ensures the sentence contains a `[cite:...]` token; if any numeral lacks a citation throws/returns `{ ok: false, errorCode: 'COPILOT_UNCITED_NUMERAL' }`.
3. **Tests (`core/ai/copilot.test.ts`)**: load `fixtures/oracles/ai/copilot_eval_oracle.json` and assert exact tie-out on `revenue_stress_minus_10pct`, `max_steps_exceeded`, and `uncited_numeral_rejected`.
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/ai/copilot.test.ts && npm run verify:fast`.

---

## §WI-0091B · AI Copilot Persistence & Chokepoint API (`0035_m6_copilot.sql`, `AI_EXT1–3`, `AI8`)
1. **Create `db/migrations/0035_m6_copilot.sql`** (brings total to `78` base tables):
   - Create `#78 ai_copilot_session`:
     `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `prompt_summary text NOT NULL`, `step_count integer NOT NULL CHECK (step_count >= 1 AND step_count <= 5)`, `steps_json jsonb NOT NULL`, `proposal_diff_json jsonb NOT NULL`, `status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','applied','dismissed'))`, `applied_by uuid REFERENCES app_user(id)`, `applied_at timestamptz`, `created_by uuid NOT NULL REFERENCES app_user(id)`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`.
   - **Recipe A + E**: Register sentinel in `server/db/migrate.ts`, classify `#78` in `shared/privacy.ts`, run `npx tsx scripts/schema-parity.ts --update`.
2. **Create `server/db/repositories/copilot.ts` & Update `server/app.ts`**:
   - Expose `GET /api/companies/:companyId/ai/copilot/sessions`, `POST /api/companies/:companyId/ai/copilot/propose` (MUST NOT mutate `gl_line` or `plan_line`! Records `ai_egress_audit` + `ai_copilot_session` with `status = 'proposed'` + `audit_log`), and `POST /api/companies/:companyId/ai/copilot/:sessionId/apply` (`owner`/`editor` explicit commit updating session status to `'applied'` + `audit_log`; `viewer` -> `403`).
3. **Tests**: `shared/privacy.test.ts`, `server/db/schema.test.ts` (`0035`), `server/server.test.ts` (`"WI-0091B HTTP AI Copilot"` — verify zero `plan_line`/`gl_line` mutation on propose, `ai_egress_audit` row recorded, explicit apply works for owner, `403` viewer, `422 COPILOT_MAX_STEPS_EXCEEDED`, `verifyCompanyAuditLog`).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run shared/privacy.test.ts server/db/schema.test.ts && npx vitest run server/server.test.ts -t "WI-0091B" && npm run verify:fast`.

---

## §WI-0091C · AI Copilot Multi-Step Investigation Drawer (`/statements?tab=ai`, `AID1`, `AI_EXT2`)
1. **Update `src/api/client.ts`**: add `listCopilotSessions`, `proposeCopilotStress`, `applyCopilotSession` + tests in `src/api/client.test.ts`.
2. **Extend `src/components/AiIntelligencePanel.tsx`** (already mounted inside `src/pages/StatementsPage.tsx` `?tab=ai`, `DEC-015`):
   - Add Cited Multi-Step Investigation trace section displaying `"AI-drafted — verify before use"` (`AID1`), step-by-step `[cite:...]` tags, Review-Before-Apply scenario diff table (`baseAmount` -> `proposedAmount` / `deltaAmount` in `tabular-nums`), and explicit `"Apply Proposal"` button (`owner`/`editor` only, NEVER auto-applied!). Zero `.rounded-full` pills, zero extra `<h1>`.
3. **Tests**: `src/api/client.test.ts`, `src/planning.test.tsx` (`"WI-0091C AI Copilot trace"` testing loading/empty/error/populated proposal diff states + zero `.rounded-full`).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run src/api/client.test.ts src/planning.test.tsx && npm run verify:fast`.

---

## §WI-0092A · Ecosystem Billing, Revenue-Share Payouts & Instant Revocation (`0036_m6_ecosystem_payouts.sql`, `EXT4`, `BIL3`)
1. **Inspect**: `fixtures/oracles/marketplace/payout_oracle.json`.
2. **Create `db/migrations/0036_m6_ecosystem_payouts.sql`** (brings total to `80` base tables):
   - Create `#79 publisher_account`:
     `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `publisher_key text NOT NULL`, `display_name text NOT NULL`, `kyc_status text NOT NULL DEFAULT 'pending' CHECK (kyc_status IN ('pending','verified','rejected'))`, `status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked'))`, `revoked_at timestamptz`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`, `UNIQUE (company_id, publisher_key)`.
   - Create `#80 marketplace_usage_payout`:
     `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `publisher_id uuid NOT NULL`, `period_code text NOT NULL`, `gross_amount NUMERIC(28,6) NOT NULL`, `publisher_amount NUMERIC(28,6) NOT NULL`, `platform_amount NUMERIC(28,6) NOT NULL`, `payout_status text NOT NULL CHECK (payout_status IN ('eligible','deferred_below_threshold','paid'))`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`, `FOREIGN KEY (company_id, publisher_id) REFERENCES publisher_account(company_id, id) ON DELETE CASCADE`.
   - **Recipe A + E**: Register sentinel in `server/db/migrate.ts`, classify `#79` & `#80` in `shared/privacy.ts`, run `npx tsx scripts/schema-parity.ts --update`.
3. **Create `core/marketplace/payouts.ts` (export from `core/index.ts`), `core/marketplace/payouts.test.ts`, and extend `shared/marketplace.ts`**:
   - Pure `computePublisherPayoutSplit({ grossAmount, publisherShareBps, platformShareBps, minPayoutThreshold = '25.00', publisherStatus })`:
     - If `publisherStatus === 'revoked'` -> throw/return `{ ok: false, errorCode: 'PUBLISHER_REVOKED' }`.
     - Uses largest-remainder `allocate(money(grossAmount), [{ key: 'publisher', weight: money(String(publisherShareBps)) }, { key: 'platform', weight: money(String(platformShareBps)) }], 2)` so `publisherAmount + platformAmount === grossAmount` ALWAYS (zero penny drift!).
     - If `money(publisherAmount).lt(money(minPayoutThreshold))` -> `payoutStatus = 'deferred_below_threshold'`, else `'eligible'`.
4. **Update `server/db/repositories/marketplace.ts`, `server/db/repositories/plugins.ts`, & `server/app.ts`**:
   - Expose `GET/POST /api/companies/:companyId/marketplace/publishers`, `POST /api/companies/:companyId/marketplace/publishers/:publisherId/revoke` (owner kill-switch: sets `publisher_account.status = 'revoked'`, marks active installs for that `publisher_key` as `'revoked'`, and blocks `POST .../plugins/:listingId/evaluate` immediately with `403 PUBLISHER_REVOKED`!), and `GET/POST /api/companies/:companyId/marketplace/payouts` (zero writes to `gl_line` `BIL3`, `owner` only, `audit_log`).
5. **Tests**: `core/marketplace/payouts.test.ts` (ties exact to `payout_oracle.json`), `shared/privacy.test.ts`, `server/db/schema.test.ts` (`0036`), `server/server.test.ts` (`"WI-0092A Ecosystem payouts & revocation"` — split, instant revocation blocking plugin evaluation `403`, zero GL rows written, viewer `403`, `verifyCompanyAuditLog`).
6. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/marketplace/payouts.test.ts shared/privacy.test.ts server/db/schema.test.ts && npx vitest run server/server.test.ts -t "WI-0092A" && npm run verify:fast`.

---

## §WI-0092B · Ecosystem Admin Controls UI (`/coa-mapper`, `EXT4`, `DEC-015`)
1. **Update `src/api/client.ts`**: add `listPublishers`, `createPublisher`, `revokePublisher`, `listMarketplacePayouts`, `createMarketplacePayout` + tests in `src/api/client.test.ts`.
2. **Extend `src/components/MarketplaceDrawer.tsx`** (`/coa-mapper`, `DEC-015`):
   - Add Ecosystem Admin section displaying Publisher KYC status, Payout Statement table (`tabular-nums`), and owner `"Revoke Publisher"` kill-switch control (disabled/read-only for non-owners). Zero `.rounded-full` pills, zero extra `<h1>`.
3. **Tests**: `src/api/client.test.ts`, `src/spine.test.tsx` (`"WI-0092B Ecosystem admin"`).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run src/api/client.test.ts src/spine.test.tsx && npm run verify:fast`.
