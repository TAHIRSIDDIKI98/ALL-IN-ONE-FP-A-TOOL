# Dispatch Packet — `M4-BATCH-6` (Wave 6 Exit: `WI-0073`, `WI-0074`)

- **Role**: Executor (**Gemini 3.5 Flash-Lite**) · **Playbook**: `docs/EXECUTOR_PLAYBOOK.md`
- **Status on Finish**: Mark `WI-0073` & `WI-0074` as **`EXISTS_UNVERIFIED`** in `TASKBOARD.md` (NEVER `VERIFIED` — Neon audits M4 exit before opening M5!).
- **CRITICAL HONESTY RULE**: NEVER mark `WI-0065-EXT`, `WI-0069-OWN`, `WI-0075-EXT`, `WI-0076-EXT`, `WI-0077-OWN`, or `WI-0078-OWN` complete! Keep them explicitly **`UNMET`** in `docs/m4-gate-review.md`!

---

## §WI-0073 · `/core` Boundary/Mutation Suite, A11y/RTL/375px & Export Tie-Out Audit
1. **Add `/core/mutation-guard.test.ts`** (pure boundary/mutation-killer test suite verifying edge inversions across `/core/money`, `/core/variance`, `/core/ops/distributions`, `/core/compliance/sox`, `/core/ops/billing`, `/core/auth/dimPolicy`, `/core/ops/observability` — e.g. `>=` vs `>`, sign flips, `0/0`, `x/0`, paused rule skip, self-approval block, tier boundary `100000.00` vs `100000.01`).
2. **Verify `e2e/spine-harness.spec.ts`**: ensure mobile `375px` viewport check, `ar-SA` RTL direction check, single `<h1>` check, and zero `.rounded-full` status pills (`TASTE1`) are asserted (run `npx playwright test --list` to confirm spec compiles cleanly).
3. **Verify Board Pack export tie-out (`TST4`)**: run `npx vitest run server/export/boardPack.test.ts` and confirm `JSON == XLSX == PDF == PPTX` passes 100%.
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/mutation-guard.test.ts server/export/boardPack.test.ts && npm run verify:fast`.

---

## §WI-0074 · M4 Launch Scale Technical Deep Audit (`docs/m4-gate-review.md`)
1. **Read**: `docs/m3-gate-review.md` (match its exact evidence rigor & prominent `UNMET` Owner/External banner!).
2. **Run full verification**:
   ```bash
   rm -f bun.lock
   npx tsx scripts/schema-parity.ts
   npm run build
   npm run verify
   ```
3. **Create `/docs/m4-gate-review.md`** containing:
   - **🚨 CRITICAL OWNER & EXTERNAL GATE STATUS** banner explicitly marking **`UNMET`**:
     - `WI-0057-EXT` (Microsoft AppSource), `WI-0058-EXT` (Google Workspace Marketplace)
     - `WI-0059-OWN` live design-partner `FX1–5` beta sign-off
     - `WI-0065-EXT` (Live Okta/Azure AD/Google IdP SSO tenant test)
     - `WI-0069-OWN` (Live Stripe merchant account & webhooks)
     - `WI-0075-EXT` (Independent CPA SOC 2 Type II audit report)
     - `WI-0076-EXT` (Third-party penetration test & clean re-test letter)
     - `WI-0077-OWN` (Live Neon PITR restore drill, Cloud Run rollback & prod smoke)
     - `WI-0078-OWN` (Attorney-reviewed Terms/Privacy/DPA/AI Terms & commercial GA)
   - **§1 · Technical Evidence Baseline**: exact table/column/index/trigger counts from `schema-parity.ts` (`66` tables across `0001..0025`), exact client bundle gzip size (`<250 KB`), exact `npm run verify` (`17/17 <60s`) output & test counts, and `0` open code debt.
   - **§2 · M4 Deliverable Audit Matrix**: row-by-row table covering `WI-0060A` through `WI-0073` with exact paired test files and oracle proofs.
   - **§3 · M5 Cut-Line Seal**: state explicitly that **Milestone 5 (`WI-0079A`+) remains SEALED** until **Gemini 4 Neon** audits Batches 1–6 and promotes `WI-0062A`–`WI-0074` to `VERIFIED`.
4. **Final Batch Exit**:
   - Mark `WI-0073` and `WI-0074` as `EXISTS_UNVERIFIED` in `TASKBOARD.md`.
   - Run `rm -f bun.lock && npm run verify` (`17/17 <60s`), clear `docs/CLAIMS.json` (`{}`), write `docs/handover/H-<next>.md` (`<=2 KB`), append 1 row to `docs/SESSION_LOG.md`, and STOP cleanly for **Gemini 4 Neon** M4 Exit Audit!
