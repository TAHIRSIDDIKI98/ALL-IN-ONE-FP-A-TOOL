# OneFP&A — Fabrication & Verification Debt Register

> Authority: `MASTER_PROMPT.md` v1.4 (`§13.1`, `§13.7`, `§14.8`) · `ADR-0005` (`DEC-026`, `DEC-027`).
> Ledger Rule (`ORCHESTRATOR PROMPT v2 §5`): Every defect, unverified disk artifact, debug remnant, environment gap, or unimplemented sub-slice discovered during audit MUST appear here with an explicit owner repair slice. Items leave `OPEN` **only** when the named remediation slice passes Neon Post-Slice Audit (`PE5`) with fresh command evidence.

---

## §1 · Debt Summary Metrics

| Category | Open Count | Closed Count | Status Policy |
|---|---:|---:|---|
| Product Code & Test Debt (`FD-001`–`FD-005`) | **0** | **5** | Cleared to **0** in Wave 0 (`WI-R1`–`WI-R7`); Wave 1 (`WI-0049A`/`WI-0050A`) unlocked |
| Sandbox / Environment Attestation Gaps (`FD-006`–`FD-007`) | **2** | 0 | Explicitly non-code sandbox limits; verified in CI (`github.com`) & Owner staging (local Chromium smoke passed via `playwright-cli`) |
| Structural / Hygiene Debt (`FD-008`–`FD-009`) | **0** | **2** | `FD-008` (`/bun.lock`, `WI-R1`) & `FD-009` (ratchet, `WI-R4`) closed |
| Governance & Traceability Debt (`FD-010`) | **0** | **1** | `FD-010` **CLOSED (`WI-D8` `S-006`)**: `WI-D1`–`WI-D8` `VERIFIED`; `WI-0061A/B` retained as `EXISTS_UNVERIFIED` pending `WI-0059-OWN` & `Q-004` |

---

## §2 · Fabrication & Verification Debt Items

| Debt ID | Severity | Affected Artifacts | Evidence / Root Cause | Repair WI | Target Gate(s) | Status |
|---|---|---|---|---|---|---|
| `FD-001` | **HIGH** | `server/app.ts` (`POST /api/companies/:companyId/ai/*`) | Rate-limit invocation passed literal `currentRequestCount: 0`. **Remediated in `WI-R2`**: `countAiEgressLastHour` live SQL count enforced -> `429 RATE_LIMITED` proven in `server/server.test.ts` (`33/33`). | `WI-R2` | `AI8, SEC6` | `CLOSED` (`WI-R7 PE5`) |
| `FD-002` | **HIGH** | `server/db/repositories/ai.ts` | Read `statements.pnl[lineKey]` directly. **Remediated in `WI-R2`**: `resolveStatementFact` reads `statements.pnl.byKey` / `balanceSheet.byKey` / `SUMMARY_METRIC_ALIASES`, resolving `pl.revenue.product` (`12500.00`). | `WI-R2` | `AI5, AIF1, E11` | `CLOSED` (`WI-R7 PE5`) |
| `FD-003` | **HIGH** | `server/app.ts`, `server/server.test.ts` | Unverified `WI-0048B` draft left `3` `console.error(...)` and `3` `console.log(...)` statements. **Remediated in `WI-R2` + `WI-R3`**: all `6` calls removed and `S-DEBUG` hardened across product + test AST (`gates.test.ts` `16/16`). | `WI-R2`, `WI-R3` | `INT7, SEC10` | `CLOSED` (`WI-R7 PE5`) |
| `FD-004` | **MEDIUM** | `server/ai/chokepoint.ts`, `server/export/boardPack.test.ts` | `chokepoint.ts` lacked `checkEgressPolicy` + Gemini fetch transport and `NAR2` export filter lacked proof. **Remediated in `WI-R2`**: `checkEgressPolicy` + fetch + `attachApprovedCommentariesToRows` proven across XLSX/PDF/PPTX (`boardPack.test.ts` `6/6`). | `WI-R2` | `AI1, AI6, NAR2` | `CLOSED` (`WI-R7 PE5`) |
| `FD-005` | **HIGH** | `src/api/client.ts`, `src/components/AiIntelligencePanel.tsx`, `src/pages/StatementsPage.tsx` (`WI-0048C`) | `WI-0048C` was previously missing on disk. **Remediated in `WI-R6`**: 6 string-only Zod AI client methods, `AiIntelligencePanel` (`"AI-drafted — verify before use"`, clickable `[cite:...]` drill buttons, kill-switch/consent toggle, NLQ, guarded formula dry-run, 5 UI states, zero `rounded-full` pills), and `/statements?tab=ai` proven in `client.test.ts` (`32/32`), `planning.test.tsx` (`23/23`), `spine.test.tsx` (`9/9`), live Chromium visual check, and `verify` (`16/16`). | `WI-R6` (`WI-0048C`) | `AI3, AI5, AID1, AID3, U2, TASTE1, TASTE4` | `CLOSED` (`WI-R7 PE5`) |
| `FD-006` | **INFO (ENV)** | Sandbox `.git` directory & GitHub Actions runner | Local AI Studio container lacks `.git/` metadata and remote Neon DB credentials (`DATABASE_URL` unset), so `S-COMMIT` git history traversal (`work-integrity.mjs` skips cleanly when `.git` absent) and live Neon migration parity (`Q-004`) require CI execution against GitHub `main`. | `WI-R7` / CI | `INT8, D1, S3` | `OPEN (ENV)` |
| `FD-007` | **INFO (ENV)** | Chromium / Playwright runtime (`Q-006`) | Playwright headless browser binaries are unavailable in the local container (`npm run verify` validates test discovery via `--list`, while live Chromium rendering executes on GitHub Actions CI). | `WI-R5` / CI | `U7, Q6, S7` | `OPEN (ENV)` |
| `FD-008` | **LOW** | Root `/bun.lock` | Stray `bun.lock` violated §3.3 strict root layout & `S1` lockfile hygiene (`package-lock.json` is sole authoritative lockfile). Deleted and formally verified by `WI-R1` (`repo-layout.test.ts` `4/4`, `license-check`, `no-native-deps`, `verify` `16/16`). *(Note: container may regenerate `bun.lock` between sessions; delete before verify).* | `WI-R1` | `S1, LIC1, SEC9` | `CLOSED` (`WI-R1`) |
| `FD-009` | **MEDIUM** | `scripts/integrity-ratchet.json` | Reconciled baseline (`37 test files / 279 tests / 2840 assertions`, `0` suppressions, `0` placeholders) verified against `WI-R2`/`WI-R3` (`verify:fast` `14/14` `22375ms`, `verify` `16/16` `53063ms < 60s`). | `WI-R4` | `INT6, INT13` | `CLOSED` (`WI-R4`) |
| `FD-010` | **HIGH (GOV)** | Dec 1–4 commits, `WI-0061A/B` (`0018_m4_archiving.sql`, `core/archiving`, `ColdArchivePanel.tsx`), `core/lineage/index.ts`, `spreadsheets.ts`, `package-lock.json` (`@babel/*`), `docs/m3-gate-review.md` | Six days of multi-account sessions produced untraceable commits, 4-touch lineage thrash (`D3`), potential spreadsheet duplication (`D4`), undocumented `@babel/*` pinning (`D2`), untraceable `WI-0061A/B` on disk (`D1`), and conditional M4 opening (`D5`). **Remediated in `WI-D1`–`WI-D8` (`S-002`–`S-006`)**: continuity system (`DEC-041`), forensic audits (`docs/reports/*`), M3 gate rigor (`docs/m3-gate-review.md`), and Neon `S-006` audit verified; `WI-0061A/B` remains explicitly `EXISTS_UNVERIFIED` (`DEC-040`) awaiting `WI-0059-OWN` & remote Neon soak (`Q-004`). | `WI-D1`–`WI-D8` | `INT8, GOV3, PE5, K3` | `CLOSED` (`WI-D8 S-006`) |

---

## §3 · Resolved Historical Debt Ledger (Retained for Traceability)

| Original Issue | Resolution | Closed By |
|---|---|---|
| M1 defect: GL `commitImport` accepted `kind: 'budget'` polluting Trial Balance | Refuses non-`actuals` on GL commit (`422 VALIDATION_FAILED`) + `actuals` read filter | `WI-0024` |
| Bulk `S-COMMIT` exemptions in initial baseline | Replaced with `enforcedFrom` SHA & `DEC-007` / `DEC-021` ancestor validation | `WI-0021A`, `WI-0044` |
| Unbounded monolith `TASKBOARD.md` (`302 KB` > `80 KB` Phase A threshold) | Archived M0–M2 closed ledgers into `docs/taskboard-archive.md` keeping M3+ active `< 80 KB` | Phase A (`ADR-0005` / `DEC-027`) |
| Unchecked M4+ vision scope & 7 missing enterprise gate prefixes | Reconciled in `docs/SCOPE_REGISTER.md` + deterministic `scripts/generate-work-plan.mjs` | Phase A (`DEC-027`) |
