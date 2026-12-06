# OneFP&A — SESSION_START (NEON-ONLY · <=4 KB · DEC-041 · DEC-047)

> Cold-start (Gemini 3.5 Flash Lite OR Arena.ai/Agent): Read `SESSION_START.md`, `docs/m5-audit-report.md`, & `docs/EXECUTOR_LOG.md` (`§1B–§1C`) first. State `ACK STATE-HASH=<sha256>`, `ACCOUNT=<A|B|C>`, `MODEL`, `ROLE=<NEON|EXECUTOR>` before edits.

## STATE
- **Milestone**: `WAVE 10 WINDOWS 11 DESKTOP (DEC-047 · ADR-0006)` — `WI-0095A`–`WI-0096B` delivered.
- **Baseline**: `123/172` WIs `VERIFIED` (M0–M4 + `8` Repair + `5` M5 Core); `21` M5/M6 WIs `EXISTS_UNVERIFIED` incl. `WI-0089A`–`WI-0094`; `6` Desktop WIs `EXISTS_UNVERIFIED` (`WI-0095A`–`WI-0097B`); `2` `NOT_STARTED` (`WI-0098A`/`WI-0098B`); `15` `OWNER`/`EXTERNAL` gates `UNMET`.
- **Audit Alert**: Never mark a WI done without files on disk + real passing Vitest output (`M6-FABRICATED` precedent).
- **Next WI**: `WI-0098A` (`docs/packets/DESKTOP-BATCH-2.md`, `0038` -> `83` tables) -> `WI-0098B`; Neon final audit of `WI-0079B`–`WI-0096B` is Neon-only (`SC8`).
- **Test Parallelism**: M5/M6 HTTP tests -> `server/m5_m6.test.ts`; Wave 10 -> `server/desktop.test.ts`, `server/workers/pool.test.ts`, `server/compute/`; UI -> `src/m5_m6.test.tsx`.
## VERIFY
- **Last Full `vitest` (`S-024`)**: `511 passed / 3 failed` (environmental only: `scripts/repo-layout.test.ts` PR5 ×2 — no `.github/` here — and `gates.test.ts` SC6/SC7 on the squashed history); `npm run verify` -> 8/9 gates PASS, `work-integrity` `S-COMMIT` only (7 sandbox commits, history squashed at `3d90c0a`).
- **Desktop**: `dotnet` SDK absent -> `desktop-win/` is compile-`UNVERIFIED`; `dotnet test` on Windows is `WI-0098-OWN`.
## RATCHET (`scripts/integrity-ratchet.json`)
- **testFiles**: `72` · **testCases**: `518` · **assertions**: `5124` · **placeholders**: `0` · **suppressions**: `0`

## CLAIMS (`docs/CLAIMS.json` · 4h TTL)
- Active leases: **NONE** (`{}`). Claim each WI (`session_id`, `account`, `model`, `claimed_at`, `expires_at` <=4h); clear `{}` on handover so Arena.ai/Agent or next Flash Lite session resumes cleanly.

## OPEN DECISIONS (`docs/DECISIONS.md`)
- **NONE FOR SANDBOX**: `DEC-045` (M5/M6), `DEC-046` (Zero-Omission Audit), & `DEC-047` (`ADR-0006` Win11 Desktop `.NET 9`) ratified.

## UNMET OWNER/EXTERNAL GATES (`15` total)
- M3 (`3`): `WI-0057-EXT`, `WI-0058-EXT`, `WI-0059-OWN` — **UNMET**
- M4 (`6`): `WI-0065-EXT`, `WI-0069-OWN`, `WI-0075-EXT`, `WI-0076-EXT`, `WI-0077-OWN`, `WI-0078-OWN` — **UNMET**
- M5–M6 (`5`): `WI-0080-EXT`, `WI-0087-EXT`, `WI-0088-OWN`, `WI-0093-OWN`, `WI-0094-OWN` — **UNMET**
- Desktop (`1`): `WI-0098-OWN` (Authenticode EV signing & Win11 hardware QA) — **UNMET**

## FORBIDDEN THIS WAVE
- **Out-of-Scope**: Self-marking `VERIFIED` (`SC8`), self-marking `OWNER`/`EXTERNAL` gates, 8th UI route (`DEC-015`), `.rounded-full` pills, or `double`/`float` in C# math (`DESK3`).
- **Locked (`SC7` Neon-only)**: `scripts/*`, `SESSION_START.md`, `docs/WORK_PLAN.{md,csv}`, `docs/SCOPE_REGISTER.md`, `fixtures/oracles/**`, `package*.json`, `.github/workflows/*`, `AGENTS/GEMINI/CLAUDE.md`.

## NEXT PACKET
- **Fix First**: `docs/m5-audit-report.md` (`M5-A01`–`M5-A09`) · **Playbook**: `docs/EXECUTOR_PLAYBOOK.md` (Recipes A–F + §4) · **Log**: `docs/EXECUTOR_LOG.md` (`§1B–§1C`).
- **Dispatch (`WI-0089A`..`WI-0098B`)**: `M6-BATCH-1..3.md` -> `DESKTOP-BATCH-1..2.md`.

PREVIOUS-STATE-HASHES: 2fda14115a00020cba264cbfee74d4754c8cce98cbb905a1be221c5a50441fba, e9369b59d7a7f740175c5445cc455d5fd67e759646696964c98976e060f09e2c, 25209e97576e3076308be91da60dc6cb968f536cc8033f03bbf6028cd57c0312, fc6aeeda91a4834a108ae21c6f2d03195ad8f192b5574ca48df7f8badda4e6f7, 49df0bf9dc220f3ace3bf36a039e5ab46c0fd8aeba2d8e53245f5a4b890d567e, 359305641805d8e24742c99470bfcc872b51e223894734adda3edf8f77dd8c6a, 1b9eb61058a20f25d736b6fb17558e47cebf6612e6735957b79344643a927814
STATE-HASH: be414967a22781b5cb92596443f859865f1eabd006d32c6a3f47fa52db242870
