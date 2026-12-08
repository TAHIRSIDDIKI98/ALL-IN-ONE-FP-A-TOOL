# OneFP&A — SESSION_START (NEON-ONLY · <=4 KB · DEC-041 · DEC-049 · DEC-050)

> Cold-start: read `SESSION_START.md` & `docs/EXECUTOR_LOG.md` (`§1E`) first. State `ACK STATE-HASH=<sha256>`, `ACCOUNT=<A|B|C>`, `MODEL`, `ROLE=EXECUTOR` before edits.

## STATE
- **Milestone**: `WAVE 12 W11 REMEDIATION, WIN11 READINESS & ALL-IN-ONE FP&A POLISH (DEC-049)` + **Arena full-audit remediation (`DEC-050`)**.
- **Baseline**: `115/191` WIs `VERIFIED`, `37` `EXISTS_UNVERIFIED`, `24` `IN_PROGRESS`, `0` `NOT_STARTED`, `15` `DEFERRED` (OWNER/EXTERNAL).
- **Audit Alert**: the full forensic audit at `78ac742` (`docs/reports/ARENA-FULL-AUDIT/`, untracked) returned **NO-GO** for production with customer financial data and for the Windows 11 package as scripted: `9` High, `19` Moderate, `10` Low findings (`F-01`–`F-38`). Never mark a WI done without files on disk + real Vitest/verify output. Keep `86` base SQL tables frozen (`__sys:custom_kpis` in `#86 ai_chat_thread`).
- **Next WI**: audit remediation `F-01`–`F-38` in priority order (High first); every fix commit cites its owning WI.
- **Test Parallelism**: reuse `core/metrics/metrics.test.ts`, `core/planning/planning.test.ts`, `server/wave11.test.ts`, `server/compute/dotnetBridge.test.ts`, `src/wave11.test.tsx`, `src/planning.test.tsx`, `src/spine.test.tsx`.
## VERIFY
- **Last Full `verify` (`S-030`)**: `npm run verify` **17/17 GREEN**; `vitest` green; `tsc` client + server `0`; `npm audit --omit=dev` `0` vulnerabilities.
## RATCHET (`scripts/integrity-ratchet.json`)
- **testFiles**: `77` · **testCases**: `580` · **assertions**: `5699` · **placeholders**: `0` · **suppressions**: `0`

## CLAIMS (`docs/CLAIMS.json` · 4h TTL)
- Active leases: **NONE** (`{}`). Claim active WIs (`<=4h` TTL); clear `{}` on handover.

## OPEN DECISIONS (`docs/DECISIONS.md`)
- **DEC-050**: commit-hygiene re-baseline at `d6575e1` (S-COMMIT + `SC5`/`SC6`), ratchet refresh, plan of record reconciled to disk. `DEC-049` remains the active wave decision.

## UNMET OWNER/EXTERNAL GATES (`15` total)
- M3 (`3`): `WI-0057-EXT`, `WI-0058-EXT`, `WI-0059-OWN` — **UNMET**
- M4 (`6`): `WI-0065-EXT`, `WI-0069-OWN`, `WI-0075-EXT`, `WI-0076-EXT`, `WI-0077-OWN`, `WI-0078-OWN` — **UNMET**
- M5–M6 (`5`): `WI-0080-EXT`, `WI-0087-EXT`, `WI-0088-OWN`, `WI-0093-OWN`, `WI-0094-OWN` — **UNMET**
- Desktop (`1`): `WI-0098-OWN` — **UNMET**

## FORBIDDEN THIS WAVE
- **Out-of-Scope**: self-marking `VERIFIED` (`SC8`), new SQL tables `#87+`, 8th UI route (`DEC-015`), `.rounded-full` pills, client money math.
- **Locked (`SC7` Neon-only)**: `scripts/*`, `SESSION_START.md`, `docs/WORK_PLAN.{md,csv}`, `docs/SCOPE_REGISTER.md`, `fixtures/oracles/**`, `package*.json`, `.github/workflows/*`, `AGENTS/GEMINI/CLAUDE.md`.

## NEXT PACKET
- **Queue**: audit remediation `F-01`–`F-38` (`DEC-050`) -> Gemini 4 Neon audit (`EXISTS_UNVERIFIED` -> `VERIFIED`) -> Windows 11 PC agent verification.
- **Playbook**: `docs/EXECUTOR_PLAYBOOK.md` (`Recipe H` & `§4`).

PREVIOUS-STATE-HASHES: 25209e97576e3076308be91da60dc6cb968f536cc8033f03bbf6028cd57c0312, fc6aeeda91a4834a108ae21c6f2d03195ad8f192b5574ca48df7f8badda4e6f7, 49df0bf9dc220f3ace3bf36a039e5ab46c0fd8aeba2d8e53245f5a4b890d567e, 359305641805d8e24742c99470bfcc872b51e223894734adda3edf8f77dd8c6a, 1b9eb61058a20f25d736b6fb17558e47cebf6612e6735957b79344643a927814, e9369b59d7a7f740175c5445cc455d5fd67e759646696964c98976e060f09e2c, c8be3283b8445a8fc0a799e2f68c4914ec48a42a10b013a97ae6dedb180c7d56, 4f77ca095855f616e536750bb90c083bbb315c1ec51d0c804c78f1f60c9e2147, 9c8f8f926e774fe2a5214f633912cafc61ad9c776b6a0a45f3f9c7d8317b2024
STATE-HASH: 5d805544e35218e25761d1a97ca1b3827cb9f9db82ac5aff7625376a7c9abd8e
