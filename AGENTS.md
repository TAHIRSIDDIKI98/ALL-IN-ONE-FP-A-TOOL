# OneFP&A Session Contract (MASTER_PROMPT.md v1.4 · DEC-041 · DEC-043)

1. COLD START: Read `SESSION_START.md` (<=4 KB) & `docs/EXECUTOR_LOG.md`. State `ACK STATE-HASH=<sha256>`, `ACCOUNT=<A|B|C>`, `MODEL`, `ROLE=<NEON|EXECUTOR>` before edits.
2. LEASE: Check `docs/CLAIMS.json` (4h TTL); never overlap an active lease.
3. BATCH EXECUTION (`DEC-043`): Executors follow `docs/EXECUTOR_PLAYBOOK.md`, execute 2–4 queued WIs nonstop (`verify:fast` + update `docs/EXECUTOR_LOG.md` per WI), NEVER edit FORBIDDEN files (`scripts/*`, `SESSION_START.md`, `docs/WORK_PLAN.*`, `docs/SCOPE_REGISTER.md`, `fixtures/oracles/**`, `package*.json`, `.github/workflows/*`, `AGENTS/GEMINI/CLAUDE.md`), and never mark `VERIFIED` (Neon-only).
4. VERIFY: Run `rm -f bun.lock && npm run verify` (<60s); 1 commit per WI if `.git` exists.
5. HANDOVER: Update `docs/EXECUTOR_LOG.md`, append `docs/SESSION_LOG.md`, write `docs/handover/H-<nnn>.md` (<=2 KB: `UNFINISHED` + `EXACT NEXT STEP`), clear `docs/CLAIMS.json`.
