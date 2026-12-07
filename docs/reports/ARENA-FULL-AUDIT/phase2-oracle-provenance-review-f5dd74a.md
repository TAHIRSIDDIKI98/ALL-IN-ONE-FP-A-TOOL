# Oracle provenance and companion-document review — HEAD `f5dd74a`

## Scope and method

Read the three tracked companion READMEs and all four tracked `CHECKSUMS.json` manifests at `f5dd74af4ca935292a87c3be68838698f5bab6f2`; regenerated JSON inventory/test-path scan from Git blobs at that HEAD. No oracle values were changed. All counts are static inventory evidence, not proof of correctness or independence.

## Inventory and manifest results

- 66 JSON files in `fixtures/oracles/`: 47 filename-based `oracle`/`expected` candidates, 15 input/other fixtures, 4 manifests. All 66 parse as JSON.
- Four manifests enumerate 32 files total; direct HEAD-blob SHA-256 recomputation found zero missing paths and zero mismatches.
- Manifests cover 14 of the 47 candidate JSON files. These manifests carry source repository/commit, port class and `approvedDate`; they also hash their companion README files. In particular, the calendar, CoA and statement manifests identify source commit `6f6f72f5b681` and approval date `2026-11-24`.
- Embedded candidate metadata: 17 have both derivation and approval fields, 1 approval field only, 29 neither. Of the 33 candidates not hashed by a manifest, 15 have both embedded fields, 1 approval only, and 17 neither. Therefore the specific provenance gap remains 18 candidates with incomplete embedded derivation/approval metadata and no manifest coverage. Paths are in the inventory CSV; the 18 are the AI evaluation, billing entitlements, capex, SOX, desktop parity, lineage, dashboard KPIs, SaaS, Monte Carlo, alert payload, LRP, profitability, sales, two spreadsheet oracles, treasury, variance, and workforce oracles.
- The three manifests with READMEs hash those companion files and include pack-level source/approval details. This strengthens provenance for their covered files, but a pack-level record does not supply a per-file derivation description beyond what its README says.

## README-to-HEAD reconciliation

The calendar, CoA and statement README documents contain stale consumer/source paths:

- `fixtures/oracles/calendar/README.md:8,13-20` refers to absent `core/calendar.rs` and `src/test/calendar-fixtures.test.ts`; the live HEAD test is `core/calendar/calendar.test.ts` and loads the NRF oracle and both structural expected files.
- `fixtures/oracles/coa/README.md:7,31-40` refers to absent Rust `src-tauri/src/commands/coa.rs`, `commands/coa.rs`, and `src/test/coa-fixtures.test.ts`. The live HEAD test is `core/statements/statements.test.ts`, which loads the CoA fixtures/expected outcomes.
- `fixtures/oracles/statements/README.md:20-21` refers to absent `src/test/statement-fixtures.test.ts` and `commands/statement.rs`. The live HEAD test is `core/statements/statements.test.ts`, which consumes P&L, BS, CF and rounding expected values.

This is stale documentation, not evidence of absent tests: HEAD has direct consumers for these cases. See `AUD-012` for the documentation-drift finding. Current filename/path scan still reports the BI star-schema oracle as the only JSON path without any tracked test match (`phase2-oracle-test-usage-f5dd74a.csv`).

## Artifacts

- `phase2-oracle-inventory-f5dd74a.csv`: per-file HEAD hash, parse, recursive metadata, manifest/hash status and WI links.
- `phase2-oracle-test-usage-f5dd74a.csv`: heuristic tracked-test filename/path matches.
- `phase2-checksum-validation.log`: prior validation output; the current-HEAD recomputation above was made directly from `git show HEAD:<path>` blobs, so that older log is not the basis for this checkpoint.

## Limitations

A SHA-256 manifest proves equality to the manifest's stated bytes only. It does not prove that expected values were independently derived, that source text itself was authorized, or that an oracle's tests exercise the full intended behavior. Historical source repository access and owner approval records were not independently fetched/validated in this pass.
