# Packet `FLASH-AUDIT-CLOSE` — Final Verification & Master Report Receipt Sync (`WI-0108`)

> **Executor**: **Gemini 3.5 Flash Lite** (`ROLE=EXECUTOR`) · **Target Queue**: `docs/EXECUTOR_LOG.md §1E` (`WI-0108`)
> **Authority**: `DEC-049` · `SPEC §13.4` · Zero-Omission Protocol (`DEC-046`)
> **Hard Rules**:
> - **NEVER** mark ANY WI `VERIFIED` (`SC8` Neon-only). Mark `WI-0105A`–`WI-0108` `EXISTS_UNVERIFIED`.
> - **NEVER** run `vitest` with muted failures or paste unverified numbers. Every number MUST come verbatim from real command output in this session.
> - **ZERO banned claim words** (`Feature Complete`, `Production-Ready`, `v1.0.0-rc*`, `Coverage: 100%`, `SOC 2 Type II Certified`).

---

## §WI-0108 — Final End-to-End Verification, Gate Review Updates & Clean Handover

### 1. Run Complete Verification Suite (Linux Sandbox)
Prefix npm verify commands with `rm -f bun.lock &&` in case container restarts recreated `/bun.lock`:
1. `npx tsc --noEmit` (client + shared + core + server full strict check -> must exit `0`)
2. `npx tsc -p tsconfig.server.json --noEmit` (strict server ESM compilation check -> must exit `0`)
3. `rm -f bun.lock && npm run verify:fast` (must pass `15/15`)
4. `rm -f bun.lock && npm run verify` (must pass `17/17 < 60000ms`! Record exact wall-clock ms & test counts!)
5. `node scripts/session-contract.mjs` (must exit `0`)
6. `node scripts/generate-work-plan.mjs --check` (must exit `0`, `191 items`, `60 gates`, `14 waves`)
7. `node scripts/generate-docs.mjs --check` (must exit `0`)
8. `node scripts/secret-scan.mjs` (must exit `0`, zero secrets)

### 2. Update Gate Reviews & Qwen Master Report Verification Receipts (Honest & Literal)
1. **`docs/wave11-gate-review.md`**:
   - Retain prominent `UNMET` Owner/External gates banner (`15` gates).
   - Update with real S-029+ results for Wave 11 fixes (`WI-0105A`, `WI-0105B`) and Wave 12 FP&A polish (`WI-0107A`–`WI-0107C`): exact `vitest` counts from `server/wave11.test.ts`, `src/wave11.test.tsx`, `src/planning.test.tsx`, `core/metrics/metrics.test.ts`, `core/planning/planning.test.ts`, exact `npm run verify` time, and `86` base tables + `5` BI views schema parity.
2. **`docs/desktop-gate-review.md`**:
   - Retain prominent `UNMET` `WI-0098-OWN` + `15` Owner/External gates banner and explicitly disclose that `.NET 9` compilation / `dotnet test` / physical Windows 11 WebView2 execution remain unexecuted in Linux until the Windows 11 PC agent runs `desktop-win/packaging/test-windows11-agent.ps1`.
   - Record the real `WI-0106` fixes closed on disk (`Program.cs` `server/server/index.js` entrypoint, `WorkingDirectory = AppContext.BaseDirectory`, `package.json` bundle copy, 4 valid MSIX PNG assets, `AllocationParityTests.cs` extended, `test-windows11-agent.ps1` + `WINDOWS11-TEST-PLAYBOOK.md` shipped) and real Linux parity test output (`dotnetBridge.test.ts`, `desktopOracle.test.ts`, `desktop.test.ts`).
3. **`docs/reports/QWEN-PROJECT-MASTER-REPORT.md`**:
   - Update **ONLY** the execution receipt lines (`§2` Status Snapshot & `§7` Latest Sandbox Run Receipts) with the real `npm run verify` (`17/17` ms), test file/case counts, and explicit note marking `WI-0105A`–`WI-0108` as `EXISTS_UNVERIFIED` awaiting Gemini 4 Neon `S-030` audit + Windows 11 PC agent run. Keep all honest disclosures intact.

### 3. Clean Session Closeout & Handover
1. Clear `docs/CLAIMS.json` -> `{}`.
2. Update `docs/EXECUTOR_LOG.md §1E` (`WI-0108` -> `EXISTS_UNVERIFIED`) + append final §2 entry with verbatim commands and counts.
3. Append session row(s) to `docs/SESSION_LOG.md` (with real UTC timestamps and exact `STATE-HASH` acked from `SESSION_START.md`).
4. Write clean handover file `docs/handover/H-<nnn>.md` (`<= 2048 bytes` — check `wc -c`!) pointing next to **Gemini 4 Neon Audit** (`S-030`+ to promote `EXISTS_UNVERIFIED` WIs -> `VERIFIED`) AND the external **Windows 11 PC Agent Test Run**.
5. Re-run `rm -f bun.lock && npm run verify && node scripts/session-contract.mjs` cleanly AFTER final doc edits so zero drift exists on disk!
