# Phase 0 — Current-HEAD Static Rechecks

**Target:** committed HEAD `f5dd74af4ca935292a87c3be68838698f5bab6f2`, extracted with `git archive` into a temporary directory so the modified shared working tree was not used. These are limited static checks, not a full verify run.

## Read-only outcomes

**Passed against current HEAD:**

- `node scripts/readme-claims.mjs`
- `node scripts/secret-scan.mjs`
- `node scripts/no-native-deps.mjs`
- `node scripts/schema-scope.mjs`
- `node scripts/constitution-check.mjs`
- `node scripts/license-check.mjs`
- `node scripts/generate-work-plan.mjs --check`
- `node scripts/generate-docs.mjs` (check mode)

The generated plan reports 172 items / 12 waves / 60 gate families; docs sync reports 100 SPEC sections and SHA prefix `1a8ca2c68563`; schema-scope reports 83 migration tables. These local checks do not establish dynamic behavior, remote parity, ownership approval, or CI execution.

**Unavailable due environment/artifact state:**

- `core-purity.mjs`, `money-ast.mjs`, `tautology.mjs`, and `fabrication.mjs` were attempted but exited before analysis because the temporary HEAD extraction has no installed `typescript` module. This is an environment/dependency limitation, not a detected code violation. No dependency installation was attempted.
- `bundle-size.mjs` reports no `dist/` build output, so initial JS gzip size is unmeasured.
- Full test/build/E2E, remote Neon, and Windows/.NET gates were not run in this continuation. Existing earlier results remain historical as described in `AUDIT_PROGRESS.md`; they were not reinterpreted as current-HEAD passes.

No files outside the audit report were changed by these checks. The source tree and package manifests were not modified.
