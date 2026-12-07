# Phase 2 — Financial Engine Review (Initial Static Pass)

Historical target was committed HEAD `2ac1a24a49871723f95073463e1a92e18582550b`, not uncommitted shared-worktree edits. The current continuation checkout is shallow HEAD `f5dd74af4ca935292a87c3be68838698f5bab6f2`; the old target object is unavailable here. Treat the review below as historical pending a fresh check of every cited path/value at the current HEAD. No product file was changed.

## Scope inspected

- `core/money/{index,parse,allocate,serialize}.ts`
- `core/money/money.test.ts`
- `core/import/index.ts`, `core/import/import.test.ts`
- `server/db/repositories/import.ts`, `server/db/repositories/import.test.ts`
- `shared/setup.ts`, `shared/spine.ts`, `MASTER_PROMPT.md` §5.2–§5.4 and §7.6
- `server/audit/index.ts`, `core/audit/index.ts`, `db/migrations/0001_m1_spine.sql`, `server/db/client.ts`
- `core/close/index.ts`, `server/db/repositories/close.ts`, period-guard paths in `server/db/repositories/import.ts`
- `core/consolidation/index.ts`, `server/db/repositories/consolidation.ts`, and statement/report calculation path in `core/statements/index.ts` and `server/db/repositories/reports.ts`

## Positive evidence (static)

- Money construction is Decimal/string-based; direct floating-point money construction and unsafe numeric minor units are rejected. Currency scales are explicit (0/2/3). `div` requires explicit scale and rounding mode and returns null for zero denominator. Nullable aggregation retains missing-count disclosure and returns null when all inputs are null.
- Parsing has explicit `value | null | quarantine` results; blank values do not become zero; ambiguous unknown-locale values such as `1,234` are quarantined. Preview and commit reuse the same classifier path.
- Allocation uses Decimal arithmetic, deterministic remainder ordering with key tie-break, symmetric negative allocation and explicit all-zero-weight failure. The test suite includes hand-authored allocation oracle cases, 10,000 seeded allocation invariants, independent BigInt minor-unit sums, and 1,000 seeded algebraic-law checks.
- The import classifier accounts for blank, malformed, unmapped, duplicate and unbalanced rows with explicit quarantine reasons. The repository groups journals and quarantines groups that do not balance; the committed messy-export fixture exercises explicit duplicate detection.
- At the Phase 0 run, the full Vitest suite recorded 525 passing tests; it failed only the two repo-layout assertions for the absent CI workflow. This is historical execution evidence for the same HEAD, not a fresh Phase 2 run. Dependencies are absent in the current continuation workspace, so current targeted execution was not possible.

## Open financial risks

- `AUD-006`: import duplicate fingerprints hard-code 2-decimal serialization, despite supported 3-decimal currencies. Distinct 3dp amounts may collide and be discarded as duplicate rows. Need a regression test at currency scale and an explicit identity policy.
- `AUD-007`: postability groups solely by `entryRef`; no documented global uniqueness contract was found. Reused references on separate dates can combine and offset imbalanced groups. Confirm source identity semantics, then test/revise grouping.
- These are static risks, not reported as runtime reproductions. Both need adversarial test cases before final disposition.

## Posting controls, audit chain, consolidation and reports (static checkpoint)

- Period close state transitions are application-validated and persist `fiscal_period.lock_status`, `audit_log`, and `period_lock_event` in the same transaction. A HEAD-wide tracked-source search for `INSERT INTO gl_entry`/`gl_line` finds production inserts only in `server/db/repositories/import.ts`; tests also insert rows directly. The import route computes the shared period write guard and blocks hard-closed targets in ordinary flow. However, the import classification/guard reads are not visibly serialized with the close transition, and the reviewed GL schema has no insert-time period-lock trigger. `AUD-011` records the resulting TOCTOU race as a static risk, not a reproduced event. This search narrows the application posting path to import, but do not infer there are no out-of-repository/database-admin writes.
- Audit events are built from canonical JSON and verified by walking hash links from the genesis hash; the database append-only trigger is positive tamper-resistance evidence. In contrast, `appendAuditLog` chooses a tail without company-scoped serialization, and schema lacks unique chain-predecessor protection. Concurrent transactions can persist sibling children, after which verification flags the chain invalid and ordinary mutation is forbidden. This is `AUD-010`; no concurrency test ran.
- Consolidation repository selects active-batch GL through the requested period, then stores the calculated snapshot and audit entry together. Core computes CTA, NCI, eliminations, and separately exposes trial-balance/accounting-equation tie-out booleans and unmatched-IC quarantine status. A deep independent multi-currency/ownership/elimination oracle review is still pending; no new correctness conclusion is claimed here.
- Financial statements are explicitly year-to-date: the repository derives fiscal-year start, includes earlier periods through the requested period as activity, and builds opening balance-sheet positions from prior periods. The core `buildTrialBalance` checks entry and aggregate balance; the report passes active-account definitions and active-batch GL rows into the calculation. Adversarial period/currency/account-merge/report tests remain to be reviewed.

## Oracle inventory checkpoint

- Indexed 66 tracked JSON files under `fixtures/oracles/` at HEAD; all 66 parse as valid JSON. Hashes, sizes, top-level shape, metadata keys and WI links are recorded in `phase2-oracle-inventory.csv`.
- Tracked-test filename/path scan finds consumers for 65/66 JSON files; two corpus oracles are referenced by full path in `fixtures/corpus/corpus.test.ts`, while the BI star-schema oracle is the sole file with no test-path match. Its missing numeric tie-out test is recorded as `AUD-008`. Per-file matches are in `phase2-oracle-test-usage.csv`.
- Of the 66 JSON files, 15 are input/other fixtures and 4 are checksum manifests; among 47 filename-based oracle/expected candidates, 17 have both derivation and approval metadata, 1 has approval only, and 29 have neither. Four manifests cover 32 files and verify with zero missing files/hash mismatches; 14 candidates are covered. Eighteen candidates have incomplete embedded metadata and no manifest hash coverage. Companion READMEs/historical provenance need reconciliation (`AUD-009`).
- JSON parse validity/presence and checksum integrity do not establish oracle independence or correctness. Missing embedded metadata is not automatically proof that no external provenance exists.

## Remaining Phase 2 work

- Resolve the role/provenance of 47 oracle/expected candidates and 4 checksum manifests; verify expected values are independent, referenced, and tested; resolve the 26 multi-reference plan entries in `wi-reference-normalization.csv` by context.
- Deep-read posting/write transactions, reversals, period locks, audit hash-chain verification, multi-entity/multi-currency consolidation and report calculations; trace canonical decimal strings through schema and HTTP boundaries.
- Run targeted tests only after dependencies are restored in a controlled way; do not use bare `npx` (it selected an unpinned Vitest version in this environment). Record every skipped external Neon/native gate as unverifiable.
