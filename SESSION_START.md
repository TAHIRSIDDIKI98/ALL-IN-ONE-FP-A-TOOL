# OneFP&A — SESSION_START (NEON-ONLY · <=4 KB · DEC-041 · DEC-049)

> Cold-start (Gemini 3.5 Flash Lite): Read `SESSION_START.md` & `docs/EXECUTOR_LOG.md` (`§1E`) first. State `ACK STATE-HASH=<sha256>`, `ACCOUNT=<A|B|C>`, `MODEL`, `ROLE=EXECUTOR` before edits.

## STATE
- **Milestone**: `WAVE 12 W11 REMEDIATION, WIN11 READINESS & ALL-IN-ONE FP&A POLISH (DEC-049)` — `WI-0105A`–`WI-0108`.
- **Baseline**: `123/191` WIs `VERIFIED`, `39` `EXISTS_UNVERIFIED`, `7` `IN_PROGRESS_PARTIAL`; **Wave 12 (`WI-0105A`–`WI-0108`, 7 WIs across 4 `FLASH-*.md` packets)** queued for **Gemini 3.5 Flash Lite** (`S-029+`).
- **Audit Alert**: Neon `S-028` rejected prior Wave 11 / Master Report claims. Never mark any WI done without files on disk + real Vitest/verify output. Keep `86` base SQL tables frozen (`__sys:custom_kpis` in `#86 ai_chat_thread`).
- **Next WI**: `WI-0105A` (`docs/packets/FLASH-W11-FIX.md` §WI-0105A).
- **Test Parallelism**: Reuse `core/metrics/metrics.test.ts`, `core/planning/planning.test.ts`, `server/wave11.test.ts`, `server/compute/dotnetBridge.test.ts`, `src/wave11.test.tsx`, `src/planning.test.tsx`, `src/spine.test.tsx`.
## VERIFY
- **Last Full `verify` (`S-028`)**: `rm -f bun.lock && npm run verify` **17/17 GREEN in `55556ms < 60000ms`** (`plan-check` `191/14`, `docs-sync` `112`, `session-contract` `0`, `secret-scan` `0`).
## RATCHET (`scripts/integrity-ratchet.json`)
- **testFiles**: `74` · **testCases**: `531` · **assertions**: `5223` · **placeholders**: `0` · **suppressions**: `0`

## CLAIMS (`docs/CLAIMS.json` · 4h TTL)
- Active leases: **NONE** (`{}`). Claim active WIs (`<=4h` TTL); clear `{}` on handover.

## OPEN DECISIONS (`docs/DECISIONS.md`)
- **DEC-049**: Wave 12 Remediation, Windows 11 PC Readiness (`WI-0106` closes `WI-0098B`) & All-in-One FP&A Polish ratified.

## UNMET OWNER/EXTERNAL GATES (`15` total)
- M3 (`3`): `WI-0057-EXT`, `WI-0058-EXT`, `WI-0059-OWN` — **UNMET**
- M4 (`6`): `WI-0065-EXT`, `WI-0069-OWN`, `WI-0075-EXT`, `WI-0076-EXT`, `WI-0077-OWN`, `WI-0078-OWN` — **UNMET**
- M5–M6 (`5`): `WI-0080-EXT`, `WI-0087-EXT`, `WI-0088-OWN`, `WI-0093-OWN`, `WI-0094-OWN` — **UNMET**
- Desktop (`1`): `WI-0098-OWN` — **UNMET**

## FORBIDDEN THIS WAVE
- **Out-of-Scope**: Self-marking `VERIFIED` (`SC8`), new SQL tables `#87+`, 8th UI route (`DEC-015`), `.rounded-full` pills, client money math.
- **Locked (`SC7` Neon-only)**: `scripts/*`, `SESSION_START.md`, `docs/WORK_PLAN.{md,csv}`, `docs/SCOPE_REGISTER.md`, `fixtures/oracles/**`, `package*.json`, `.github/workflows/*`, `AGENTS/GEMINI/CLAUDE.md`.

## NEXT PACKET
- **Queue**: `FLASH-W11-FIX.md` -> `FLASH-WIN11-READY.md` -> `FLASH-FPA-POLISH.md` -> `FLASH-AUDIT-CLOSE.md` (`WI-0105A`–`WI-0108`).
- **Playbook**: `docs/EXECUTOR_PLAYBOOK.md` (`Recipe H` & `§4`).

PREVIOUS-STATE-HASHES: 25209e97576e3076308be91da60dc6cb968f536cc8033f03bbf6028cd57c0312, fc6aeeda91a4834a108ae21c6f2d03195ad8f192b5574ca48df7f8badda4e6f7, 49df0bf9dc220f3ace3bf36a039e5ab46c0fd8aeba2d8e53245f5a4b890d567e, 359305641805d8e24742c99470bfcc872b51e223894734adda3edf8f77dd8c6a, 1b9eb61058a20f25d736b6fb17558e47cebf6612e6735957b79344643a927814, e9369b59d7a7f740175c5445cc455d5fd67e759646696964c98976e060f09e2c, c8be3283b8445a8fc0a799e2f68c4914ec48a42a10b013a97ae6dedb180c7d56, 4f77ca095855f616e536750bb90c083bbb315c1ec51d0c804c78f1f60c9e2147
STATE-HASH: 9c8f8f926e774fe2a5214f633912cafc61ad9c776b6a0a45f3f9c7d8317b2024
