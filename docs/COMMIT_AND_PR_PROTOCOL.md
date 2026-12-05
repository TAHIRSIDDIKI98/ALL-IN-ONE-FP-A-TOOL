# OneFP&A Commit & Pull Request Protocol (`WI-D6`)

- **Author**: Executor (Account A, Gemini 3.5 Flash Lite) · **Neon Audit & Correction**: Gemini 4 Neon (`S-006` / `WI-D8`)
- **Session**: `S-005` (`WI-D6`), audited in `S-006` (`WI-D8`)
- **Date**: 2026-12-04
- **Milestone**: M3/M4 Continuity Repair (`DEC-041` / `WI-D6`)

## 1. Conventional Commit & WI Citation Format
Every authored code/feature commit on the repository must strictly follow Conventional Commits format with a mandatory single Work Item (WI) citation in the commit body (and matching row in `docs/SESSION_LOG.md`):
```text
feat(model-grid): implement paged trial balance cursor

WI-0061A · Evidence: vitest & npm run verify 17/17 green.
```
- **Allowed Types** (strictly enforced by `S-COMMIT` regex `/^(?:feat|fix|test|docs|chore)\([a-z0-9-]+\):\s+\S+/`): `feat`, `fix`, `test`, `docs`, `chore`. *(Do NOT use `refactor` — it fails `S-COMMIT`!)*
- **WI Body Citation**: Feature/code commits must cite `WI-####[A-Z]?` (`S-COMMIT` `WI_CITATION_RE`) and match `SC5`/`SC6` (`WI-####[A-Z]? | WI-D\d+ | WI-R\d+`) in `scripts/session-contract.mjs`.
- **Evidence Commits**: Gate/verification evidence snapshots use `docs(verify): <summary>` citing the verified WI id in the commit body.

## 2. Branch & PR Workflow
1. **Branch Naming**: `wi/<id>-<slug>` (e.g., `wi/D1-retro-trace`, `wi/0061A-cold-archive`).
2. **Pull Request**: Open PR against `main`. Zero direct pushes to `main`.
3. **CI Pipeline**: GitHub Actions job `Sandbox Gates, Build & Playwright E2E` (`.github/workflows/ci.yml` -> `npm run verify`, `schema-parity`, Playwright E2E) must pass green.
4. **Neon Audit**: Transitioning items to `VERIFIED` requires a Gemini 4 Neon audit record (`SC8_NEON_AUDIT`).
5. **Merge**: Squash or merge only after green CI and Owner/Neon review.

## 3. Owner GitHub Branch-Protection Checklist (`TAHIRSIDDIKI98/ALL-IN-ONE-FP-A-TOOL`)
- [ ] Require a pull request before merging (minimum 1 approving review).
- [ ] Require status checks to pass before merging (`Sandbox Gates, Build & Playwright E2E`).
- [ ] Require branches to be up to date before merging.
- [ ] Disallow force pushes and repository deletions on `main`.
- [ ] Enforce all above settings for administrators.

## 4. Cross-Account Rotation Procedure (Accounts A, B, C)
When rotating sessions across rotating AI Studio Pro accounts:
1. Push local work branch to remote origin.
2. Update `docs/CLAIMS.json` to release prior claims and claim the next WI.
3. Append 1 row to `docs/SESSION_LOG.md` and write the corresponding handover file (`docs/handover/H-<nnn>.md`).
4. Next account cold starts by reading `SESSION_START.md` and resuming execution.
