# Dispatch Packet — `M5-BATCH-3` (Wave 8: `WI-0084A`, `WI-0084B`, `WI-0085A`, `WI-0085B`)

- **Role**: Executor (**Gemini 3.5 Flash Lite**) · **Playbook**: `docs/EXECUTOR_PLAYBOOK.md`
- **Pre-Staged by Neon (`S-016`, `DEC-045`)**:
  - Tables `#71 residency_policy_event` (`0030`) and `#72 public_benchmark_series` (`0031`) unlocked in `scripts/schema-scope.mjs`.
  - `'benchmarks'` unlocked in `scripts/work-integrity.mjs`.
  - Golden oracle `fixtures/oracles/benchmarks/benchmarks_v1_oracle.json` committed.
- **Next Batch Immediately After**: `docs/packets/M5-BATCH-4.md` (`WI-0086A` – `WI-0088`).

---

## §WI-0084A · Data Residency Pinning Schema & Pure Egress Guard (`0030_m5_residency.sql`, `GEO1–3`)
1. **Create `db/migrations/0030_m5_residency.sql`** (brings total to `71` base tables):
   - `ALTER TABLE company ADD COLUMN IF NOT EXISTS data_region text NOT NULL DEFAULT 'us' CHECK (data_region IN ('us', 'eu', 'ap'));`
   - Create `#71 residency_policy_event`:
     `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `event_kind text NOT NULL CHECK (event_kind IN ('egress_check','backup_verify','override_approved'))`, `source_region text NOT NULL CHECK (source_region IN ('us','eu','ap'))`, `target_region text NOT NULL CHECK (target_region IN ('us','eu','ap'))`, `allowed boolean NOT NULL`, `reason text NOT NULL`, `actor_id uuid NOT NULL REFERENCES app_user(id)`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`.
   - **Recipe A + E**: Register `'0030_m5_residency.sql': "SELECT to_regclass('public.residency_policy_event') AS reg"` in `server/db/migrate.ts`, update `shared/privacy.ts` (add `data_region` on `company` + new table `residency_policy_event`!), run `npx tsx scripts/schema-parity.ts --update`.
2. **Create `shared/residency.ts`, pure `core/compliance/residency.ts` (export from `core/index.ts`), and `core/compliance/residency.test.ts`**:
   - `DataRegionSchema = z.enum(['us', 'eu', 'ap'])`.
   - `evaluateRegionEgress({ companyRegion, targetRegion, explicitOverrideReason })`:
     - If `companyRegion === targetRegion` -> `{ allowed: true, code: null, requiresAuditOverride: false }`.
     - If mismatch and no non-empty `explicitOverrideReason` -> `{ allowed: false, code: 'RESIDENCY_EGRESS_BLOCKED', requiresAuditOverride: true }` (`GEO2`).
     - If mismatch with explicit override reason -> `{ allowed: true, code: 'RESIDENCY_OVERRIDE_LOGGED', requiresAuditOverride: true }`.
   - `verifyBackupRegionParity(companyRegion, backupManifestRegion)` -> returns `{ valid: companyRegion === backupManifestRegion, code: ... }` (`GEO3`).
3. **Tests**: `core/compliance/residency.test.ts`, `shared/privacy.test.ts`, `server/db/schema.test.ts` (`0030` column + table + invalid region CHECK reject).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/compliance/residency.test.ts shared/privacy.test.ts server/db/schema.test.ts && npm run verify:fast`.

---

## §WI-0084B · Data Residency API & Setup Panel (`GEO1–2`, `DEC-015`)
1. **Create `server/db/repositories/residency.ts` & Update `server/app.ts`**:
   - Allow optional `dataRegion` (`'us' | 'eu' | 'ap'`, default `'us'`) on `POST /api/companies` company creation.
   - Expose `GET /api/companies/:companyId/residency` (returns `{ dataRegion, events }`), `PATCH /api/companies/:companyId/residency` (ALWAYS rejects post-creation region change with `409 REGION_IMMUTABLE`!), and `POST /api/companies/:companyId/residency/check` (`owner` only — evaluates `evaluateRegionEgress`, persists `residency_policy_event`, appends `audit_log`; `viewer` -> `403`).
2. **Update `src/api/client.ts` & Create `src/components/ResidencyPanel.tsx`** (mount inside `src/pages/SetupWizardPage.tsx` `/setup`, `DEC-015`):
   - Add `getResidencyOverview`, `checkResidencyEgress` to `src/api/client.ts` + tests in `src/api/client.test.ts`.
   - `ResidencyPanel.tsx`: displays pinned `dataRegion` (crisp rectangular badge, NEVER `.rounded-full`), immutability notice, egress check form for owners, and recent policy events across `loading`/`empty`/`error`/populated states; zero extra `<h1>`.
3. **Tests**: `server/server.test.ts` (`"WI-0084B HTTP Residency"` — EU company blocks US egress, `409 REGION_IMMUTABLE`, `401`, `403` viewer, `verifyCompanyAuditLog`), `src/api/client.test.ts`, `src/spine.test.tsx` (`"WI-0084B ResidencyPanel"`).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run src/api/client.test.ts src/spine.test.tsx && npx vitest run server/server.test.ts -t "WI-0084B" && npm run verify:fast`.

---

## §WI-0085A · Public Benchmarks v1 Pure k-Anonymity Core (`VERT2`)
1. **Inspect**: `fixtures/oracles/benchmarks/benchmarks_v1_oracle.json`.
2. **Create `shared/benchmarks.ts`, pure `core/benchmarks/index.ts` (export from `core/index.ts`), and `core/benchmarks/benchmarks.test.ts`**:
   - `computeBenchmarkCohort({ metricKey, vertical, samples, minCohortSize = 5 })`:
     - Parses all `samples` using `money()` from `../money/index.js` (zero float math!).
     - If `samples.length < minCohortSize` -> returns `{ metricKey, vertical, status: 'suppressed', cohortSize: samples.length, errorCode: 'INSUFFICIENT_COHORT_SIZE', p25: null, p50: null, p75: null, mean: null }` (NEVER emits percentiles for `k < 5`!).
     - Sorts ascending with Decimal `.comparedTo()`.
     - Computes linear-interpolation percentile at index `pos = (n - 1) * p` (`lo = Math.floor(pos)`, `hi = Math.ceil(pos)`, `frac = pos - lo`, `val = sorted[lo] + (sorted[hi] - sorted[lo]) * frac`) using pure `Decimal` arithmetic (`HALF_UP` scale 2).
     - Computes `mean = sum(samples) / n` (`HALF_UP` scale 2).
     - Returns `{ status: 'published', cohortSize: n, errorCode: null, p25, p50, p75, mean }` as scale-2 Decimal strings.
3. **Tests (`core/benchmarks/benchmarks.test.ts`)**: load `fixtures/oracles/benchmarks/benchmarks_v1_oracle.json` and assert exact string equality for `saas_gross_margin_k5`, `saas_nrr_k7`, and `suppressed_k4` (`INSUFFICIENT_COHORT_SIZE`), plus empty array and malformed Decimal rejection.
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/benchmarks/benchmarks.test.ts && npm run verify:fast`.

---

## §WI-0085B · Public Benchmarks v1 Persistence, API & Dashboard Overlay (`0031_m5_benchmarks.sql`)
1. **Create `db/migrations/0031_m5_benchmarks.sql`** (brings total to `72` base tables):
   - Create `#72 public_benchmark_series`:
     `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `vertical text NOT NULL`, `metric_key text NOT NULL`, `cohort_size integer NOT NULL CHECK (cohort_size >= 0)`, `p25 NUMERIC(28,6)`, `p50 NUMERIC(28,6)`, `p75 NUMERIC(28,6)`, `mean_value NUMERIC(28,6)`, `status text NOT NULL CHECK (status IN ('published','suppressed'))`, `vintage text NOT NULL`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`.
   - **Recipe A + E**: Register sentinel in `server/db/migrate.ts`, classify `#72` in `shared/privacy.ts`, run `npx tsx scripts/schema-parity.ts --update`.
2. **Create `server/db/repositories/benchmarks.ts` & Update `server/app.ts`**:
   - Expose `GET /api/companies/:companyId/benchmarks` and `POST /api/companies/:companyId/benchmarks/publish` (`owner` writes; runs `computeBenchmarkCohort`; persists suppressed or published cohort without ever storing individual company identifiers; `403` for `viewer`; `audit_log`).
3. **Update `src/api/client.ts` & Create `src/components/BenchmarksPanel.tsx`** (mount inside `src/pages/StatementsPage.tsx` `?tab=dashboards`, `DEC-015`):
   - Add `listBenchmarks`, `publishBenchmarkCohort` to `src/api/client.ts` + tests in `src/api/client.test.ts`.
   - `BenchmarksPanel.tsx`: displays vertical/metric `p25`/`p50`/`p75`/`mean` with `tabular-nums`, cohort size `k`, and explicit honest suppression banner when `status === 'suppressed'` (`INSUFFICIENT_COHORT_SIZE`); supports `loading`/`empty`/`error`/populated states, zero `.rounded-full` pills, zero extra `<h1>`.
4. **Tests**: `shared/privacy.test.ts`, `server/db/schema.test.ts` (`0031`), `server/server.test.ts` (`"WI-0085B HTTP Benchmarks"`), `src/api/client.test.ts`, `src/planning.test.tsx` (`"WI-0085B BenchmarksPanel"`).
5. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run shared/privacy.test.ts server/db/schema.test.ts src/api/client.test.ts src/planning.test.tsx && npx vitest run server/server.test.ts -t "WI-0085B" && npm run verify:fast`.
