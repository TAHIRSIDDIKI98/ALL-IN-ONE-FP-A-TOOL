# OneFP&A — SESSION_START (NEON-ONLY · <=4 KB · DEC-041 · DEC-047)

> Cold-start: Read `SESSION_START.md`, `docs/m5-audit-notes.md`, & `docs/EXECUTOR_LOG.md` (`§1B–§1C`) first. State `ACK STATE-HASH=<sha256>`, `ACCOUNT=<A|B|C>`, `MODEL`, `ROLE=<NEON|EXECUTOR>` before edits.

## STATE
- **Milestone**: `M5, M6 & WAVE 10 WINDOWS 11 DESKTOP UNLOCKED (DEC-045..047 · ADR-0006 · 39 AGENT WIs / 9 BATCHES)`.
- **Baseline**: `118/172` WIs `VERIFIED` (M0–M4) + `8/8` Repair `VERIFIED`; `1` `EXISTS_UNVERIFIED` (`WI-0079A`); `3` `IN_PROGRESS_PARTIAL` (`WI-0079B`, `WI-0080A`, `WI-0080B` — fix `docs/m5-audit-notes.md` `M5-F01`–`M5-F05` FIRST); `35` `NOT_STARTED` (`WI-0081A`..`WI-0098B`); `15` `OWNER`/`EXTERNAL` gates `UNMET`.
- **Pre-Staged (`DEC-045`, `DEC-047`)**: `17` tables (`#67`–`#83`, `0026`–`0038`) unlocked; `desktop-win` allowlisted; `@electric-sql/pglite@0.6.0` in `dependencies`; `windows-desktop` CI job active; `11` oracles (`desktop_parity_oracle.json`); `SPEC §9–§11` & guides (`100` secs) synced; `WI-0087A` -> `ADR-0007`.
- **Next WI**: Fix `M5-F01`–`M5-F05` (`docs/m5-audit-notes.md`) -> finish `WI-0079B`/`0080A`/`0080B` -> nonstop `WI-0081A`..`WI-0098B` (`DEC-043`).
- **Debt / Audit**: Turn-7 interrupted Executor break (`5` fixes in `docs/m5-audit-notes.md`, Executor-owned per `DEC-046`); all Neon governance/script gates `100%` green (`S-018`).

## VERIFY
- **Last Full `npm run verify`**: `17/17` green in `S-017` (`53077ms`); currently awaiting Flash Lite's Turn-7 `M5-F01`–`M5-F05` fixes (`tsc`, `integrations.test.ts`, `0027` snapshot).
- **Neon Governance Gates (`S-018`)**: `constitution-check`, `docs-sync`, `plan-check`, `session-contract`, `no-native-deps`, `license-check`, `schema-scope`, `secret-scan`, `readme-claims`, `repo-layout`, `gates.test.ts` all EXIT `0`.
- **CI**: `45629264032` @ `e3e35c2` (`Playwright 3 passed`); `windows-desktop` job staged; no `.git` or `.NET 9` locally.

## RATCHET (`scripts/integrity-ratchet.json`)
- **testFiles**: `56` · **testCases**: `405` · **assertions**: `4294` · **placeholders**: `0` · **suppressions**: `0`

## CLAIMS (`docs/CLAIMS.json` · 4h TTL)
- Active leases: **NONE** (`{}`). Claim each WI (`session_id`, `account`, `model`, `claimed_at`, `expires_at` <=4h).

## OPEN DECISIONS (`docs/DECISIONS.md`)
- **NONE FOR SANDBOX**: `DEC-045` (M5/M6), `DEC-046` (Zero-Omission Audit), & `DEC-047` (`ADR-0006` Win11 Desktop & Hybrid `.NET 9`, `MASTER_PROMPT` v1.5) ratified.

## UNMET OWNER/EXTERNAL GATES (`15` total)
- M3 (`3`): `WI-0057-EXT`, `WI-0058-EXT`, `WI-0059-OWN` — **UNMET**
- M4 (`6`): `WI-0065-EXT`, `WI-0069-OWN`, `WI-0075-EXT`, `WI-0076-EXT`, `WI-0077-OWN`, `WI-0078-OWN` — **UNMET**
- M5–M6 (`5`): `WI-0080-EXT`, `WI-0087-EXT`, `WI-0088-OWN`, `WI-0093-OWN`, `WI-0094-OWN` — **UNMET**
- Desktop (`1`): `WI-0098-OWN` (Authenticode EV signing & Win11 hardware QA) — **UNMET**

## FORBIDDEN THIS WAVE
- **Out-of-Scope**: Self-marking `VERIFIED` (`SC8`), self-marking `OWNER`/`EXTERNAL` gates, 8th UI route (`DEC-015`), or `double`/`float` in C# math (`DESK3`).
- **Locked (`SC7` Neon-only)**: `scripts/*`, `SESSION_START.md`, `docs/WORK_PLAN.{md,csv}`, `docs/SCOPE_REGISTER.md`, `fixtures/oracles/**`, `package*.json`, `.github/workflows/*`, `AGENTS/GEMINI/CLAUDE.md`.

## NEXT PACKET
- **Fix First**: `docs/m5-audit-notes.md` (`M5-F01`–`M5-F05`) · **Playbook**: `docs/EXECUTOR_PLAYBOOK.md` (Recipes A–F + §4) · **Queue**: `docs/packets/M5_M6_QUEUE.md` · **Log**: `docs/EXECUTOR_LOG.md` (`§1B–§1C`).
- **Dispatch (`WI-0079B`..`WI-0098B`)**: `M5-BATCH-1..4.md` -> `M6-BATCH-1..3.md` -> `DESKTOP-BATCH-1..2.md`.

PREVIOUS-STATE-HASHES: 25209e97576e3076308be91da60dc6cb968f536cc8033f03bbf6028cd57c0312, fc6aeeda91a4834a108ae21c6f2d03195ad8f192b5574ca48df7f8badda4e6f7, 49df0bf9dc220f3ace3bf36a039e5ab46c0fd8aeba2d8e53245f5a4b890d567e, 359305641805d8e24742c99470bfcc872b51e223894734adda3edf8f77dd8c6a
STATE-HASH: 1b9eb61058a20f25d736b6fb17558e47cebf6612e6735957b79344643a927814
