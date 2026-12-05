# Dispatch Packet — `M4-BATCH-3` (Wave 5: `WI-0066A`..`WI-0067C` · SOX & Privacy/DSR)

- **Role**: Executor (**Gemini 3.5 Flash-Lite**) · **Playbook**: `docs/EXECUTOR_PLAYBOOK.md`
- **Pre-Staged by Neon (`S-007`)**: Tables `approval_matrix_rule`, `control_attestation` (`0022`), `dsr_request` (`0023`) are ALREADY unlocked in `scripts/schema-scope.mjs`; golden oracle `/fixtures/oracles/compliance/sox_oracle.json` is ALREADY committed!
- **Status on Finish**: Mark each completed WI **`EXISTS_UNVERIFIED`** in `TASKBOARD.md` (NEVER `VERIFIED`).
- **Next Batch Immediately After**: `docs/packets/M4-BATCH-4.md` (`WI-0068A`..`WI-0069C`).

---

## §WI-0066A · Pure SOX Segregation of Duties & Decimal Threshold Kernel
1. **Read**: `fixtures/oracles/compliance/sox_oracle.json`, `core/money/index.ts`.
2. **Create `shared/sox.ts`**, pure **`core/compliance/sox.ts`** (export from `core/index.ts`), and colocated **`core/compliance/sox.test.ts`**:
   - Role rank: `viewer = 1`, `editor = 2`, `approver = 3`, `owner = 4`.
   - `evaluateSoxApproval({ preparerId, approverId, approverRole, actionKind, amount, rules })`:
     - If `!preparerId.trim() || !approverId.trim()` -> throw `Error('SOX_INVALID_ACTOR')`.
     - Parse `amount` via `parseDecimal(amount)` -> if `< 0` throw `Error('SOX_INVALID_AMOUNT')`.
     - If `preparerId === approverId` -> return `{ allowed: false, code: 'SOX_SOD_VIOLATION', requiredRole: null }`.
     - Find matching rule for `actionKind` where `amount >= minAmount` and (`maxAmount === null` or `amount <= maxAmount`).
     - Compare `rank(approverRole) >= rank(rule.requiredRole)`; if insufficient -> `{ allowed: false, code: 'SOX_THRESHOLD_ROLE_INSUFFICIENT', requiredRole: rule.requiredRole }`.
     - Otherwise -> `{ allowed: true, code: null, requiredRole: rule?.requiredRole ?? null }`.
   - In `core/compliance/sox.test.ts`, load `fixtures/oracles/compliance/sox_oracle.json` and assert EVERY `sodCases` and `negativeCases` entry passes 100%!
3. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/compliance/sox.test.ts && npm run verify:fast`.

---

## §WI-0066B · SOX API (`0022_m4_sox.sql`), SoD Enforcement & Control Attestations
1. **Create `db/migrations/0022_m4_sox.sql`**:
   - Table `#58 approval_matrix_rule`: `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `action_kind text NOT NULL CHECK (action_kind IN ('plan_approval', 'period_unlock', 'rectification'))`, `min_amount NUMERIC(28,6) NOT NULL CHECK (min_amount >= 0)`, `max_amount NUMERIC(28,6)`, `required_role text NOT NULL CHECK (required_role IN ('approver', 'owner'))`, `created_by uuid NOT NULL REFERENCES app_user(id)`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`.
   - Table `#59 control_attestation`: `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `fiscal_period_code text NOT NULL`, `control_key text NOT NULL`, `statement_text text NOT NULL`, `attested_by uuid NOT NULL REFERENCES app_user(id)`, `attested_at timestamptz NOT NULL`, `sha256_digest text NOT NULL`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`.
   - Register `'0022_m4_sox.sql': "SELECT to_regclass('public.approval_matrix_rule') AS reg"` in `server/db/migrate.ts` & run `npx tsx scripts/schema-parity.ts --update`.
2. **Create `server/db/repositories/sox.ts`** & wire **`server/app.ts`**:
   - `GET/POST /api/companies/:companyId/sox/rules` (`owner` write, `audit_log`)
   - `GET/POST /api/companies/:companyId/sox/attestations` (`owner`/`approver` write, computes canonical SHA-256 digest, `audit_log`)
   - `POST /api/companies/:companyId/sox/evaluate` (evaluates SoD + matrix rule and returns `403 SOX_SOD_VIOLATION` or `403 SOX_THRESHOLD_ROLE_INSUFFICIENT` on violation).
   - Also enforce `preparerId !== approverId` inside `transitionApprovalTask` when `toStatus === 'approved'` (`403 SOX_SOD_VIOLATION` when creator approves own submitted task; preserve existing non-self-approval tests!).
3. **Tests**: `server/db/schema.test.ts` (`0022`), `server/server.test.ts` (`WI-0066B`: self-approval `403 SOX_SOD_VIOLATION`, threshold enforcement, attestation audit chain).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run server/db/schema.test.ts && npx vitest run server/server.test.ts -t "WI-0066B" && npm run verify:fast`.

---

## §WI-0066C · `SoxControlsPanel` inside `/model-grid?tab=close`
1. **Update `src/api/client.ts`**: add `listSoxRules`, `createSoxRule`, `listControlAttestations`, `createControlAttestation`.
2. **Create `src/components/SoxControlsPanel.tsx`** and mount inside `/model-grid?tab=close` (`src/pages/ModelGridPage.tsx`, `DEC-015` — zero 8th route): displays threshold matrix (`tabular-nums`), explicit SoD notice (`"Segregation of Duties enforced: preparers cannot approve their own submissions"`, `TASTE3`), quarterly attestation sign-off form, zero `.rounded-full` pills, single `<h1>`, 5 UI states.
3. **Tests**: `src/api/client.test.ts`, `src/planning.test.tsx` (`WI-0066C`).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run src/api/client.test.ts src/planning.test.tsx && npm run verify:fast`.

---

## §WI-0067A · Machine-Checked Schema Data Map & Pure DSR SLA State Machine
1. **Create `shared/privacy.ts`** + **`shared/privacy.test.ts`**:
   - Define `DataClassificationSchema = z.enum(['pii', 'financial', 'system', 'secret'])`.
   - Export `TABLE_DEFAULT_CLASSIFICATION: Record<string, DataClassification>` covering EVERY table in `db/schema.snapshot.json` (plus `COLUMN_CLASSIFICATION_OVERRIDES` marking `email`, `display_name`, `author_id`, `subject_email_hash` as `'pii'`, `secret_hash`/`credential_hash`/`key_hash` as `'secret'`).
   - Export `classifySchemaColumn(tableName, columnName): DataClassification`.
   - In `shared/privacy.test.ts`, read `db/schema.snapshot.json` and assert **100% of tables and columns** resolve to a valid classification (fails if any table is missing from `TABLE_DEFAULT_CLASSIFICATION`!).
2. **Create pure `core/compliance/dsr.ts`** (export from `core/index.ts`) + colocated **`core/compliance/dsr.test.ts`**:
   - DSR kinds: `'access' | 'rectify' | 'port' | 'erase'`.
   - Transitions: `submitted -> in_review | rejected`, `in_review -> completed | rejected` (terminal states reject further transitions with `DSR_INVALID_TRANSITION`).
   - `computeDsrDueDateIso(submittedAtIso: string, slaDays = 30): string` (pure ISO date math, zero `Date.now()`).
3. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run shared/privacy.test.ts core/compliance/dsr.test.ts && npm run verify:fast`.

---

## §WI-0067B · DSR Erasure Cascade API (`0023_m4_dsr.sql`)
1. **Create `db/migrations/0023_m4_dsr.sql`**:
   - Table `#60 dsr_request`: `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `request_kind text NOT NULL CHECK (request_kind IN ('access', 'rectify', 'port', 'erase'))`, `subject_email_hash text NOT NULL`, `status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'in_review', 'completed', 'rejected'))`, `requested_by uuid NOT NULL REFERENCES app_user(id)`, `due_at timestamptz NOT NULL`, `completed_at timestamptz`, `result_summary_json jsonb NOT NULL DEFAULT '{}'::jsonb`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`.
   - Register `'0023_m4_dsr.sql': "SELECT to_regclass('public.dsr_request') AS reg"` in `server/db/migrate.ts` & run `npx tsx scripts/schema-parity.ts --update` (and add `dsr_request` to `shared/privacy.ts`!).
2. **Create `server/db/repositories/dsr.ts`** & wire **`server/app.ts`**:
   - `GET /api/companies/:companyId/dsr` (`owner` only -> `403` for non-owners)
   - `POST /api/companies/:companyId/dsr` (`owner` only, hashes `subjectEmail` via SHA-256, sets 30-day `due_at`, `audit_log`)
   - `POST /api/companies/:companyId/dsr/:id/execute` (`owner` only): for `access`/`port` returns structured subject data export; for `erase` replaces matching `app_user.display_name` & `comment.body` PII for that subject with `[REDACTED-DSR-<id>]` while NEVER touching `audit_log` rows (proving `verifyCompanyAuditLog` remains 100% valid!), appends `dsr.executed` to `audit_log`.
3. **Tests**: `server/db/schema.test.ts` (`0023`), `shared/privacy.test.ts`, `server/server.test.ts` (`WI-0067B`: erasure redacts PII AND `verifyCompanyAuditLog` still passes!).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run shared/privacy.test.ts server/db/schema.test.ts && npx vitest run server/server.test.ts -t "WI-0067B" && npm run verify:fast`.

---

## §WI-0067C · Privacy & DSR Portal UI (`/setup`)
1. **Update `src/api/client.ts`**: add `listDsrRequests`, `createDsrRequest`, `executeDsrRequest`.
2. **Create `src/components/PrivacyDsrPanel.tsx`** and mount inside **`src/pages/CompanySetupPage.tsx`** (`DEC-015`): owner submits `access`/`port`/`erase` DSR requests, erasure button stays disabled until user types the exact company name (`L6`), displays SLA due date & status, zero `.rounded-full` pills, 5 UI states.
3. **Tests**: `src/api/client.test.ts`, `src/spine.test.tsx` (`WI-0067C`).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run src/api/client.test.ts src/spine.test.tsx && npm run verify:fast`.
