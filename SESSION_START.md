# OneFP&A — SESSION_START (NEON-ONLY · <=4 KB · DEC-041 · DEC-045)

> Cold-start models: Read `SESSION_START.md` + `docs/EXECUTOR_LOG.md` (§1B) first. State `ACK STATE-HASH=<sha256>`, `ACCOUNT=<A|B|C>`, `MODEL`, and `ROLE=<NEON|EXECUTOR>` before any edit.

## STATE
- **Milestone**: `M5 & M6 SANDBOX UNLOCKED (DEC-045..046 · 31 AGENT WIs ACROSS 7 BATCHES)`.
- **Baseline**: `118/163` portfolio WIs `VERIFIED` (`WI-0001`–`WI-0074`, M0–M4 Agent complete) + `8/8` Repair Wave `VERIFIED`; `0` `EXISTS_UNVERIFIED`; `31` M5/M6 WIs `NOT_STARTED` (`WI-0079A`..`WI-0094`); `14` `OWNER`/`EXTERNAL` gates `UNMET`.
- **Pre-Staged (`DEC-045`)**: `16` M5/M6 tables (`#67`–`#82`, `0026`–`0037`) unlocked in `schema-scope.mjs`; `benchmarks`/`marketplace` unlocked in `work-integrity.mjs`; `10` M5/M6 oracles pre-staged; `SPEC.md §9–§10` written & guides synced (`91` sections).
- **Next WI**: Scan `docs/EXECUTOR_LOG.md` (§1B) and resume at FIRST `IN_PROGRESS_PARTIAL` or `NOT_STARTED` (`WI-0079A` -> `WI-0094` nonstop per `DEC-043`).
- **Debt / Audit**: `0` red gates; `0` open `FD-*` debt; M4 audit findings (`F-01`–`F-07`) & prevention guide in `docs/m4-audit-report.md` (`DEC-046`).

## VERIFY
- **Sandbox `npm run verify`**: `17/17` green (`51013ms < 60s`, `0` secrets, `66 tables / 750 cols / 185 idx / 18 triggers`).
- **Sandbox `npm run verify:fast`**: `15/15` green (`< 20s`).
- **Last CI**: `45629264032` @ `e3e35c2` (`Playwright 3 passed`); no `.git` locally.

## RATCHET (`scripts/integrity-ratchet.json`)
- **testFiles**: `56` · **testCases**: `405` · **assertions**: `4294` · **placeholders**: `0` · **suppressions**: `0`

## CLAIMS (`docs/CLAIMS.json` · 4h TTL)
- Active leases: **NONE** (`{}`). Claim each WI with `session_id`, `account`, `model`, `claimed_at`, `expires_at` (`<= 4h`).

## OPEN DECISIONS (`docs/DECISIONS.md`)
- **NONE FOR SANDBOX**: `DEC-045` (M5/M6 Unlock `WI-0079A`–`WI-0094`) & `DEC-046` (Zero-Omission Audit Protocol) ratified in `S-016`.

## UNMET OWNER/EXTERNAL GATES (Never Hidden — see `docs/m4-gate-review.md`)
- M3 (`3`): `WI-0057-EXT`, `WI-0058-EXT`, `WI-0059-OWN` (live partner `FX1–5`) — **UNMET**
- M4 (`6`): `WI-0065-EXT`, `WI-0069-OWN`, `WI-0075-EXT`, `WI-0076-EXT`, `WI-0077-OWN`, `WI-0078-OWN` — **UNMET**
- M5–M6 (`5`): `WI-0080-EXT`, `WI-0087-EXT`, `WI-0088-OWN`, `WI-0093-OWN`, `WI-0094-OWN` — **UNMET**

## FORBIDDEN THIS WAVE
- **Out-of-Scope**: Self-marking `VERIFIED` (`SC8`), self-marking `OWNER`/`EXTERNAL` gates, or adding an 8th UI route (`DEC-015`).
- **Locked (`SC7` Neon-only)**: `scripts/*`, `SESSION_START.md`, `docs/WORK_PLAN.{md,csv}`, `docs/SCOPE_REGISTER.md`, `fixtures/oracles/**`, `package*.json`, `.github/workflows/*`, `AGENTS/GEMINI/CLAUDE.md`.

## NEXT PACKET
- **Playbook & Audit**: `docs/EXECUTOR_PLAYBOOK.md` (Recipes A–E + §4) · `docs/m4-audit-report.md` · **Queue**: `docs/packets/M5_M6_QUEUE.md` · **Log**: `docs/EXECUTOR_LOG.md` (§1B).
- **Dispatch (`WI-0079A` -> `WI-0094`)**: `M5-BATCH-1.md`..`M5-BATCH-4.md` -> `M6-BATCH-1.md`..`M6-BATCH-3.md`.

PREVIOUS-STATE-HASHES: 25209e97576e3076308be91da60dc6cb968f536cc8033f03bbf6028cd57c0312, fc6aeeda91a4834a108ae21c6f2d03195ad8f192b5574ca48df7f8badda4e6f7, 49df0bf9dc220f3ace3bf36a039e5ab46c0fd8aeba2d8e53245f5a4b890d567e
STATE-HASH: 359305641805d8e24742c99470bfcc872b51e223894734adda3edf8f77dd8c6a
