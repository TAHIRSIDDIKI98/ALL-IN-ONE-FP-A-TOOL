# Phase 2 — Consolidation and Report Calculation Review (current HEAD)

**Target:** committed HEAD `f5dd74af4ca935292a87c3be68838698f5bab6f2`. Static source/test review only; no tests were run in this continuation.

## Consolidation

`core/consolidation/consolidation.test.ts` contains a hand-computed oracle tie-out covering translated multi-entity balances, CTA, NCI, revenue/expenses/net income, elimination totals and unmatched intercompany residuals, group trial-balance balance, and accounting-equation balance. Additional test cases cover realized versus unrealized monetary revaluation, journal balance, missing-rate rejection, unbalanced entity input, and empty entity lists. The implementation uses Decimal-backed money operations and explicitly rejects missing rates; source comments describe ASC 830 / IAS 21 computed CTA and residual quarantine (`core/consolidation/index.ts`).

These are meaningful on-disk assertions, not a fresh pass. The oracle's derivation/independence is not established merely by its name or by a matching checksum. This inspection did not cover every ownership topology, method combination, currency scale, translation-rate chronology, IC rule, rounding edge, or database-to-core mapping.

## Report calculation

`server/db/repositories/reports.test.ts` contains assertions for trial-balance totals and row accounting against the corpus oracle, drill-to-source tie-out, batch replacement/idempotency, period scoping and ambiguous periods, cross-company isolation, statement-to-oracle P&L/BS/CF/retained-earnings values, monthly YTD articulation, and paged result behavior. Its paging case asserts response size, ordering, totals, balance, and `queryDurationMs < 300` on the test fixture. The read path applies SQL `LIMIT`/`OFFSET` to account rows while separately aggregating scoped posting totals (`server/db/repositories/reports.ts`).

The test assertion is not a production latency result. No representative large tenant dataset or database query plan was run; unbalanced-entry IDs and import-source metadata are returned by separate unpaged queries in the report path, so their behavior under unusually large/corrupt datasets still merits measurement. This is recorded as a scale-validation question, not a new defect finding without workload evidence.

## Candidate reviewed — `cost` consolidation method (not registered as a finding)

The shared schema and migration accept `cost`, while the pure core has explicit calculation branches for `full` and `equity` and does not add the cost-method entity's lines into group totals. Initially this looked like an unimplemented accepted method. However, cost method ordinarily leaves the investee's underlying accounts out of consolidation while the investor's cost-basis investment and dividend income remain in the investor's own books; those investor-book entries are already part of the parent's input lines. The committed audit scope did not provide a specific `cost`-method expected-output contract or fixture. Without that contract, omission of the investee's lines is not sufficient evidence of a financial misstatement. Keep as a validation gap: add an independently sourced cost-method scenario defining the expected parent investment, dividend, and consolidated outputs. No finding is claimed here, and no runtime test was run.

## AUD-034 — Multiple parent relationships are accepted but collapsed to one

The `entity_ownership` table's unique key is `(company_id, parent_entity_id, child_entity_id)`, permitting separate parent rows for one child (`db/migrations/0007_m3_consolidation.sql:40-43`). `upsertEntityOwnership` checks that both entities exist and are distinct, but does not reject another parent for that child; it upserts only the requested pair and overwrites the child's single `entity.parent_id` (`server/db/repositories/consolidation.ts:405-455`). Consolidation's ownership fetch is ordered by parent code, child code, and effective date (`:162-175`); the runner retains only the first effective relationship for each child (`:828-838`), and the pure core also stores a single relation per child in a `Map` (`core/consolidation/index.ts:350-360`). Thus two accepted parent records do not both contribute: one parent percentage/method is silently ignored. Existing consolidation tests cover one NCI relation, not competing parents. No endpoint/database execution was run.

**Disposition:** either enforce a single-parent ownership invariant at the schema/API boundary and return a validation error for a second parent, or model all applicable ownership interests explicitly; add competing-parent and effective-date tests. No product code or WI status was changed.

## AUD-035 — Ownership upsert overwrites effective-dated history

`entity_ownership` has `effective_from` but only a unique key on `(company_id, parent_entity_id, child_entity_id)` (`db/migrations/0007_m3_consolidation.sql:37-43`). A second upsert for the same pair runs `ON CONFLICT` and replaces the percentage, method, and effective date (`server/db/repositories/consolidation.ts:426-445`), so the old effective ownership is not retained. The consolidation runner filters records to `effectiveFrom <= asOfDate` (`:828-838`), and the pure core defaults an entity with no applicable ownership record to `full` / 100% (`core/consolidation/index.ts:424-426`). Consequently, after a later-dated ownership update, rerunning a period before that date can lose the previous percentage and calculate the subsidiary as 100% owned, affecting historical NCI and group totals. This is a static effective-date dataflow finding; no route/database historical rerun test was executed.

**Disposition:** store ownership changes as effective-dated versions (or explicitly constrain historical recalculation semantics) and test runs immediately before and after an ownership change. No product code or WI status was changed.

## AUD-036 — Equity-method pickup is classified as revenue

For `method === 'equity'`, `consolidateGroup` calculates the ownership share of translated net income and adds it to `groupTotalRevenue` (`core/consolidation/index.ts:617-621`). It also creates synthetic TB account `4850` with `accountType: 'revenue'` (`:632-640`). `consolidatedNetIncome` is subsequently derived as `groupTotalRevenue - groupTotalExpenses` (`:811-812`), so the pickup can preserve net income while inflating reported `totalRevenue`/top-line. The method is accepted by the shared API schema (`shared/consolidation.ts:31,65`), and `totalRevenue` is part of the consolidated result. Current tests do not exercise equity-method statement classification. This is a static financial presentation finding; no endpoint/runtime test was run.

**Disposition:** keep equity-method income separate from operating/top-line revenue and prove it with a test asserting that equity pickup affects net income but not revenue. No product code or WI status was changed.

## Disposition

Phase 2 review remains open. AUD-006/007/010/011 and AUD-034–036 are static financial/concurrency risks requiring adversarial or endpoint reproduction. AUD-008/009 remain oracle linkage/provenance limitations. Cost-method behavior remains an unverified contract question, not a finding. Full multi-currency/property/concurrency tests and exact-HEAD runtime execution are outstanding. No code or WI status was changed.
