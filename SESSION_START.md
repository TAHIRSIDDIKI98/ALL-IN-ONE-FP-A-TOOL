# OneFP&A — SESSION_START (NEON-ONLY · <=4 KB · DEC-041 · DEC-043)

> Cold-start models: Read `SESSION_START.md` + `docs/EXECUTOR_LOG.md` first. State `ACK STATE-HASH=<sha256>`, `ACCOUNT=<A|B|C>`, `MODEL`, and `ROLE=<NEON|EXECUTOR>` before any edit.

## STATE
- **Milestone**: `M4 LAUNCH SCALE (SANDBOX UNLOCKED · DEC-039..044 · 25 AGENT WIs DISPATCHED ACROSS 6 BATCHES)`.
- **Verified Baseline**: `93 / 163` portfolio WIs `VERIFIED` (`WI-0001`–`WI-0061B`) + `8 / 8` Repair Wave (`WI-D1`–`WI-D8` `VERIFIED`); `0` `EXISTS_UNVERIFIED`; `25` M4 Agent WIs `NOT_STARTED` (`WI-0062A`..`WI-0074`).
- **Pre-Staged Neon Artifacts (`DEC-044`)**: All `13` remaining M4 tables (`#54`–`#66`, migrations `0019`–`0025`) unlocked in `schema-scope.mjs`; all `3` M4 golden oracles pre-staged (`ops/alert_payload_oracle.json`, `compliance/sox_oracle.json`, `billing/entitlements_oracle.json`); `SPEC.md §8.3–§8.14` written.
- **Current / Next WI**: Executors check `docs/EXECUTOR_LOG.md` (`§1`) and resume at the FIRST `IN_PROGRESS_PARTIAL` or `NOT_STARTED` WI (starting at `WI-0062A` -> `WI-0062B` -> `WI-0063A` -> `WI-0063B`, then Batches 2–6 nonstop per `DEC-043`).
- **Red Gates / Open Debt**: `0` red sandbox gates; `0` open code/governance debt (`FD-001..005, FD-008..010 CLOSED`); `2` env disclosures (`FD-006` no `.git`/Neon DB locally, `FD-007` CI Chromium).

## VERIFY
- **Sandbox `npm run verify`**: `17/17` gates green (`< 60000ms` budget, `0` secrets, schema `53 tables / 632 cols / 185 idx / 10 triggers`).
- **Sandbox `npm run verify:fast`**: `15/15` checks green (`< 15s`, `< 30000ms` target).
- **Last Green GitHub CI Run**: `45629264032` @ `e3e35c2` (`2026-11-25T13:58Z`, Playwright `3 passed`); `.git` absent locally so push records fresh CI run ID.

## RATCHET (`scripts/integrity-ratchet.json`)
- **testFiles**: `45` · **testCases**: `366` · **assertions**: `4043` · **placeholders**: `0` · **suppressions**: `0`

## CLAIMS (`docs/CLAIMS.json` · 4h TTL)
- Active leases: **NONE** (`{}`). Before editing any WI, claim it in `docs/CLAIMS.json` with `session_id`, `account`, `model`, `claimed_at`, `expires_at` (`<= 4h`).

## OPEN DECISIONS (see `docs/DECISIONS.md`)
- **NONE FOR SANDBOX EXECUTION**: `DEC-039`, `DEC-040`, `DEC-041`, `DEC-042`, `DEC-043` (Multi-WI Batch Execution), and `DEC-044` (Full M4 Waves 4–6 Unlock) were ratified in `S-007` under Owner-delegated Leader authority.

## UNMET OWNER/EXTERNAL GATES (Never Hidden — see `docs/AUDIT_PACKAGE.md §4`)
- `WI-0059-OWN` live design-partner `FX1–5` sign-off (`OWNER`, sandbox M4 unlocked via `DEC-039`) — **UNMET**
- `WI-0057-EXT` (Microsoft AppSource) & `WI-0058-EXT` (Google Workspace OAuth) — **UNMET**
- M4–M6 Owner/External gates (`WI-0065-EXT`, `WI-0069-OWN`, `WI-0075-EXT`..`WI-0094-OWN`) — **UNMET**

## FORBIDDEN THIS WAVE
- **Out-of-Scope**: Any M5/M6 work (`WI-0079`+), self-marking `VERIFIED` (`SC8`), or self-marking `OWNER`/`EXTERNAL` items.
- **Locked Files (Neon-only, `SC7`)**: `scripts/*`, `SESSION_START.md`, `docs/WORK_PLAN.{md,csv}`, `docs/SCOPE_REGISTER.md`, `fixtures/oracles/**`, `package.json`, `package-lock.json`, `.github/workflows/*`, `AGENTS.md`, `GEMINI.md`, `CLAUDE.md`.

## NEXT PACKET
- **Playbook**: `docs/EXECUTOR_PLAYBOOK.md` · **Live Tracker & Audit Log**: `docs/EXECUTOR_LOG.md` · **Queue**: `docs/packets/M4_QUEUE.md`.
- **Dispatch (`WI-0062A` -> `WI-0074`, 25 WIs across 6 Batches)**: `docs/packets/WI-0062A.md` -> `WI-0062B.md` -> `WI-0063A.md` -> `WI-0063B.md` -> `M4-BATCH-2.md` -> `M4-BATCH-3.md` -> `M4-BATCH-4.md` -> `M4-BATCH-5.md` -> `M4-BATCH-6.md`.

PREVIOUS-STATE-HASHES: 25209e97576e3076308be91da60dc6cb968f536cc8033f03bbf6028cd57c0312, fc6aeeda91a4834a108ae21c6f2d03195ad8f192b5574ca48df7f8badda4e6f7
STATE-HASH: 49df0bf9dc220f3ace3bf36a039e5ab46c0fd8aeba2d8e53245f5a4b890d567e
