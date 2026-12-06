# Dispatch Packet — `M6-BATCH-3` (Wave 9 Final: `WI-0093A`, `WI-0093B`, `WI-0094` `BUILD-COMPLETE`)

- **Role**: Executor (**Gemini 3.5 Flash Lite**) · **Playbook**: `docs/EXECUTOR_PLAYBOOK.md`
- **Pre-Staged by Neon (`S-016`, `DEC-045`)**:
  - Tables `#81 licensed_benchmark_feed` and `#82 licensed_benchmark_point` (`0037`) unlocked in `scripts/schema-scope.mjs`.
  - Golden oracle `fixtures/oracles/benchmarks/partner_benchmarks_oracle.json` committed.
- **Milestone Completion**: Finishing `WI-0094` completes ALL `AGENT`-executable work items across the entire OneFP&A platform (`BUILD-COMPLETE` awaiting Neon's final M5/M6 verification audit!).

---

## §WI-0093A · Licensed Partner Benchmarks Schema, Ingestion & API (`0037_m6_partner_benchmarks.sql`, `VERT3`)
1. **Inspect**: `fixtures/oracles/benchmarks/partner_benchmarks_oracle.json`.
2. **Create `db/migrations/0037_m6_partner_benchmarks.sql`** (brings total to `82` base tables!):
   - Create `#81 licensed_benchmark_feed`:
     `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `partner_name text NOT NULL`, `license_id text NOT NULL`, `vintage text NOT NULL`, `vertical text NOT NULL`, `payload_sha256 text NOT NULL`, `status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','quarantined'))`, `created_by uuid NOT NULL REFERENCES app_user(id)`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`.
   - Create `#82 licensed_benchmark_point`:
     `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `feed_id uuid NOT NULL`, `metric_key text NOT NULL`, `p25 NUMERIC(28,6) NOT NULL`, `p50 NUMERIC(28,6) NOT NULL`, `p75 NUMERIC(28,6) NOT NULL`, `cohort_size integer NOT NULL CHECK (cohort_size >= 5)`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`, `FOREIGN KEY (company_id, feed_id) REFERENCES licensed_benchmark_feed(company_id, id) ON DELETE CASCADE`.
   - **Recipe A + E**: Register sentinel `'0037_m6_partner_benchmarks.sql': "SELECT to_regclass('public.licensed_benchmark_feed') AS reg"` in `server/db/migrate.ts`, classify `#81` & `#82` in `shared/privacy.ts`, run `npx tsx scripts/schema-parity.ts --update`.
3. **Extend `core/benchmarks/index.ts`, `core/benchmarks/benchmarks.test.ts`, and `shared/benchmarks.ts`**:
   - Pure `computePartnerFeedDigest(points)` using `sha256Hex` over canonical sorted `metricKey|p25|p50|p75|cohortSize` lines.
   - Pure `validatePartnerBenchmarkFeed({ partnerName, licenseId, vintage, points, expectedSha256 })`:
     - If `!partnerName.trim() || !licenseId.trim() || !vintage.trim()` -> `{ ok: false, errorCode: 'BENCHMARK_ATTRIBUTION_REQUIRED' }`.
     - If `expectedSha256 !== computePartnerFeedDigest(points)` -> `{ ok: false, errorCode: 'BENCHMARK_CHECKSUM_MISMATCH' }`.
     - Else `{ ok: true, computedSha256 }`.
4. **Update `server/db/repositories/benchmarks.ts` & `server/app.ts`**:
   - Expose `GET/POST /api/companies/:companyId/benchmarks/partner-feeds` (`owner` writes; validates via `validatePartnerBenchmarkFeed`, rejects missing attribution with `422 BENCHMARK_ATTRIBUTION_REQUIRED` and bad checksum with `422 BENCHMARK_CHECKSUM_MISMATCH`; coexists cleanly with v1 public benchmarks; `viewer` -> `403`; `audit_log`).
5. **Tests**: `core/benchmarks/benchmarks.test.ts` (ties exact to `partner_benchmarks_oracle.json`), `shared/privacy.test.ts`, `server/db/schema.test.ts` (`0037`), `server/server.test.ts` (`"WI-0093A Partner benchmarks"`).
6. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/benchmarks/benchmarks.test.ts shared/privacy.test.ts server/db/schema.test.ts && npx vitest run server/server.test.ts -t "WI-0093A" && npm run verify:fast`.

---

## §WI-0093B · Licensed Partner Benchmarks UI (`/statements?tab=dashboards`, `VERT3`, `TASTE3–4`)
1. **Update `src/api/client.ts`**: add `listPartnerBenchmarkFeeds`, `ingestPartnerBenchmarkFeed` + tests in `src/api/client.test.ts`.
2. **Extend `src/components/BenchmarksPanel.tsx`** (already mounted in `src/pages/StatementsPage.tsx` `?tab=dashboards`, `DEC-015`):
   - Render Licensed Partner Benchmark comparison series displaying mandatory `partnerName`, `licenseId`, `vintage`, and `p25`/`p50`/`p75` (`tabular-nums`) alongside v1 public cohorts, with explicit empty/error states and zero `.rounded-full` pills or extra `<h1>`.
3. **Tests**: `src/api/client.test.ts`, `src/planning.test.tsx` (`"WI-0093B Partner benchmark comparison"`).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run src/api/client.test.ts src/planning.test.tsx && npm run verify:fast`.

---

## §WI-0094 · Final `BUILD-COMPLETE` Deep Audit (`docs/m6-gate-review.md` & `docs/AUDIT_PACKAGE.md`)
1. **Run full verification**: `rm -f bun.lock && npm run verify` -> MUST pass **`17/17` `< 60s`** with zero secrets and zero regressions!
2. **Create `docs/m6-gate-review.md`** and update **`docs/AUDIT_PACKAGE.md`**:
   - Explicitly distinguish **`BUILD-COMPLETE`** (all `AGENT`-executable deliverables `WI-0001`–`WI-0094` implemented & tested in sandbox, pending final Neon M5/M6 audit promotion to `VERIFIED`) from **`PRODUCT-COMPLETE`** (`WI-0094-OWN` commercial GA).
   - Include prominent **`UNMET` OWNER & EXTERNAL GATES BANNER** listing ALL external/owner gates (`WI-0057-EXT`, `WI-0058-EXT`, `WI-0059-OWN`, `WI-0065-EXT`, `WI-0069-OWN`, `WI-0075-EXT`..`WI-0078-OWN`, `WI-0080-EXT`, `WI-0087-EXT`, `WI-0088-OWN`, `WI-0093-OWN`, `WI-0094-OWN`) as honestly **`UNMET`**.
   - Paste REAL `npm run verify` (`17/17`) timing, exact schema count (`82` base tables + `5` BI views across `0001`–`0037`), exact test file / test / assertion totals, and complete `WI-0089A`–`WI-0094` deliverable matrix marked **`EXISTS_UNVERIFIED` (awaiting Neon final audit)**.
   - NEVER use banned phrases (`"Feature Complete"`, `"Production-Ready"`, `"SOC 2 Type II Certified"`).
3. **Final Clean Exit**:
   - Clear `docs/CLAIMS.json` to `{}`.
   - Update `docs/EXECUTOR_LOG.md`, `TASKBOARD.md`, `docs/handover/H-<next>.md` (`<= 2048` bytes), and `docs/SESSION_LOG.md`.
   - Run `rm -f bun.lock && npm run verify && node scripts/session-contract.mjs` -> BOTH MUST exit `0`!
