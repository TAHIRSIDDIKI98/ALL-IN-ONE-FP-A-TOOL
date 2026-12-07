# Phase 5 — Documentation and Governance Drift Review (current HEAD)

**Target:** committed HEAD `f5dd74af4ca935292a87c3be68838698f5bab6f2` on `arena/1676b81d-all-in-one-fp-a-tool`. Checks below ran against a temporary extraction of committed HEAD, not the modified shared working tree. No generated files were written.

## Current-HEAD checks

The following read-only checks passed against the committed tree:

- `node scripts/generate-docs.mjs` — 100 SPEC sections match generated user-guide artifacts; source SHA-256 prefix `1a8ca2c68563`.
- `node scripts/constitution-check.mjs` — GOV1–GOV3, VER1, and VER3 passed.
- `node scripts/readme-claims.mjs` — root README claims pass the repository's current claim/milestone validator.
- `node scripts/generate-work-plan.mjs --check` — 172 plan items across 12 waves/60 gate families match generated WORK_PLAN artifacts.
- Static route-to-OpenAPI comparison for `/v1` — all five server route registrations map to the five OpenAPI operations after accounting for the OpenAPI server base `/v1` and `{dataset}` path-template syntax. This comparison is a small source scan, not a generated OpenAPI contract test.

The bundle-size gate was also attempted from committed HEAD, but `dist/` is absent; it exits with “dist/ build output not found.” This is an unavailable build measurement, not a size-budget pass/fail.

## Governance and documentation qualifications

- `AUD-004` remains: the current generated plan and task/executor ledgers disagree on 34 WI statuses (13 M5, 13 M6, 8 desktop), as detailed in the HEAD reconciliation artifact. Passing deterministic plan generation proves the plan files match their generator source; it does not reconcile the separate status ledgers or prove completion.
- `AUD-002` remains: the expected `.github/workflows/ci.yml` is absent from committed HEAD despite governance/docs describing Windows CI support. This pass did not inspect GitHub-hosted workflow configuration or run CI.
- `AUD-012` remains: oracle companion READMEs contain stale source/consumer paths; see Phase 2 artifact and HEAD revalidation. The generated user guide itself has no current generator drift.
- `/docs/openapi/v1.json` has route/path coverage for the five `/v1` handlers, but endpoint schemas/responses are sparse and this check only confirmed operation/path presence, not semantic parity or generated contract testing.

## AUD-030 — Public OpenAPI contract is path-only rather than client-usable

A focused comparison of committed `docs/openapi/v1.json` with `/v1` route handlers in `server/app.ts:4526-4613` confirms five matching GET paths, but each operation has only a summary and a response description. No operation declares query/path parameters, response content/schema, or error responses. The trial-balance and statements handlers read optional `period` query parameters; `/bi/exports/{dataset}` uses a required path parameter and additionally requires the `read:bi-exports` API-key scope. The OpenAPI document does not describe these conditions. Existing route/path coverage therefore confirms inventory coverage only, not a usable request/response contract. No OpenAPI validator, generated client, or contract test was run as part of this review.

**Disposition:** document parameters, success/error payloads, and BI scope requirements from the shared/server contracts; validate OpenAPI and add contract or generated-client tests. No docs or product files were modified.

## AUD-028 — Master Prompt current-phase instruction contradicts TASKBOARD

`MASTER_PROMPT.md:35` contains a mandatory startup instruction saying the repository is currently in “M3 xP&A + INTELLIGENCE.” Current committed `TASKBOARD.md:13-15` identifies “M6 BUILD-COMPLETE (SANDBOX, EXISTS_UNVERIFIED) -> WAVE 10 WINDOWS 11 DESKTOP” as the current milestone and names a Wave 10 desktop WI. The discrepancy is not merely historical milestone content: it appears in the banner directing every session to determine the active phase. The `constitution-check` passed, but the checker validates section references, versions, ADR structure, and changelog rather than comparing this prose with the taskboard. This can misdirect work-item selection or cut-line decisions. Remove the fixed phase assertion or make it dynamically reference the authoritative ledger, then add a cross-document drift check. No docs were edited.

Passing local consistency gates do not establish historical claim truth, owner/external gate completion, remote CI state, or accuracy of every prose statement. No product code or governance ledger was edited.
