# Dispatch Packet — `DESKTOP-BATCH-1` (Wave 10: `WI-0095A`, `WI-0095B`, `WI-0096A`, `WI-0096B`)

- **Role**: Executor (**Gemini 3.5 Flash Lite**) · **Playbook**: `docs/EXECUTOR_PLAYBOOK.md` (Recipes A–F + §4 Zero-Omission Self-Check)
- **Authority**: `DEC-047`, `ADR-0006`, `MASTER_PROMPT.md` v1.5 (`§14.10`), `SPEC.md §11.1–§11.4`
- **Pre-Staged by Neon (`S-018`, `DEC-047`)**:
  - `@electric-sql/pglite@0.6.0` promoted to runtime `dependencies` in `package.json`.
  - `'desktop-win'` allowlisted in `scripts/repo-layout.test.ts`.
  - Cross-platform `scripts/verify.mjs` & `scripts/verify-fast.mjs` + `windows-desktop` CI job active in `.github/workflows/ci.yml`.
  - Independent golden oracle committed at `fixtures/oracles/desktop/desktop_parity_oracle.json` (**NEVER EDIT** `fixtures/oracles/**`, `SC7`!).
- **Next Batch Immediately After**: `docs/packets/DESKTOP-BATCH-2.md` (`WI-0097A` – `WI-0098B`).

---

## §WI-0095A · Persistent Disk PGLite, Loopback Auth & Local Backup (`DESK1`, `SEC1`, `SEC2`, `RES1`)
1. **Update `server/db/client.ts` (Persistent Local Filesystem PGLite)**:
   - When `process.env.DATABASE_URL` is unset and `options.dataDir ?? process.env.ONEFPA_DATA_DIR` is non-empty:
     - Call `mkdirSync(dataDir, { recursive: true })` and instantiate `new PGlite(dataDir)` (instead of in-memory `new PGlite()`).
     - Expose `export async function openPersistentPgliteDatabase(dataDir: string): Promise<DatabaseHandle>` reusing the existing PGLite adapter + `db.close()` flush.
   - Preserve default in-memory `openPgliteDatabase()` behavior for all existing tests so zero test slowdown occurs.
2. **Update `server/auth/session.ts`, `server/app.ts`, and `server/index.ts` (Desktop Loopback Auth & Graceful Flush)**:
   - Export pure helper `verifyDesktopLoopbackRequest({ desktopMode, expectedToken, providedToken, hostHeader, remoteAddress })`:
     - Rejects non-loopback `hostHeader` (anything other than `127.0.0.1[:port]` or `localhost[:port]` or `[::1][:port]`) or non-loopback `remoteAddress` (when provided and not `127.0.0.1` / `::1` / `::ffff:127.0.0.1`) with `{ ok: false, status: 403, code: 'DESKTOP_LOOPBACK_ONLY' }`.
     - Rejects missing or wrong `X-OneFPA-Desktop-Token` (compared strictly via `crypto.timingSafeEqual` on equal-length UTF-8 buffers) with `{ ok: false, status: 401, code: 'AUTH_UNAUTHENTICATED' }`.
     - Accepts valid 64-hex token on loopback with `{ ok: true, actor: { uid: 'desktop-local-owner', email: 'local@desktop.onefpa.internal', authMode: 'desktop-local' } }`.
   - In `server/app.ts`: when `appOptions.desktopMode` (or `process.env.ONEFPA_DESKTOP_MODE === '1'`) is active, enforce `verifyDesktopLoopbackRequest` on `/api/*` routes (exempting `/healthz`), binding `req.actor` for desktop-local sessions.
   - Expose owner-only local backup/restore routes on `server/app.ts` (audited via `appendAuditLog`):
     - `POST /api/companies/:companyId/desktop/backup`: exports canonical workspace metadata + latest `audit_log` tip hash + `snapshotSha256` (using `sha256Hex` from `core/audit/sha256.ts`, NEVER raw credentials or `secret_hash`, `SEC4`).
     - `POST /api/companies/:companyId/desktop/restore`: validates Zod backup envelope + `snapshotSha256` integrity (`422 SNAPSHOT_CHECKSUM_MISMATCH` on tamper, `403` for `viewer`, `audit_log` entry).
   - In `server/index.ts`: when `ONEFPA_DESKTOP_MODE=1`, bind strictly to `127.0.0.1` (NEVER `0.0.0.0`), support `PORT=0`, emit `ONEFPA_READY_URL=http://127.0.0.1:<port>` on listen, and register `SIGTERM`/`SIGINT` handlers closing the HTTP server and awaiting `db.close()`.
3. **Tests**:
   - Add persistence reopen test in `server/db/client.test.ts` (write company/audit row to temp `dataDir`, close PGLite, reopen same `dataDir`, assert row & audit chain survive, clean up temp dir).
   - Add loopback negative/positive tests in `server/auth/session.test.ts` matching all 4 `loopbackAuthNegativeCases` in `fixtures/oracles/desktop/desktop_parity_oracle.json`.
   - Add `"WI-0095A Desktop Loopback & Backup"` in `server/server.test.ts` (401 missing/wrong token, 403 non-loopback, 200 backup + restore + tamper `422` + viewer `403` + `verifyCompanyAuditLog`).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run server/db/client.test.ts server/auth/session.test.ts && npx vitest run server/server.test.ts -t "WI-0095A" && npm run verify:fast`.

---

## §WI-0095B · Bounded Node `worker_threads` Offload Pool (`DESK1`, `FC4`, `U10`, `Q4`)
1. **Create `server/workers/pool.ts` & `server/workers/computeWorker.ts`**:
   - Define typed task union: `'montecarlo' | 'scale_rollup' | 'csv_chunk_parse'`.
   - Implement `createComputeWorkerPool({ maxWorkers, enableThreads })`:
     - Defaults `maxWorkers = Math.min(4, Math.max(1, os.cpus().length - 1))`.
     - Queues tasks FIFO, caps concurrent active workers to `maxWorkers`, cleanly rejects failed tasks without swallowing errors (`S-SWALLOW`), and exposes `async shutdown()` that terminates all idle/active workers so zero dangling handles remain.
     - Supports deterministic in-process execution fallback (`mode: 'inline'`) when `enableThreads: false` or when running inside TypeScript/tsx environments without pre-compiled `.js` worker files, while keeping real `node:worker_threads` `Worker` execution verified in unit tests via a small `.mjs` or eval worker test.
   - Ensure Monte Carlo offload calls the exact pure `runMonteCarloSimulation` in `core/montecarlo/index.ts` — ZERO duplicate math (`§2.4`)!
2. **Create `server/workers/pool.test.ts`**:
   - Assert offloaded Monte Carlo matches `fixtures/oracles/montecarlo/mc_oracle.json` byte-for-byte (`P10`/`P50`/`P90`/`resultChecksum`).
   - Assert bounded concurrency (`active <= maxWorkers`), error propagation on invalid payload, and clean `shutdown()` teardown.
3. **Wire optional pool option into `server/app.ts` / `server/server.test.ts`**:
   - Add `"WI-0095B Worker Pool"` test verifying `/simulations` returns byte-identical oracle checksum when backed by the compute pool.
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run server/workers/pool.test.ts && npx vitest run server/server.test.ts -t "WI-0095B" && npm run verify:fast`.

---

## §WI-0096A · Native Formula-Rich `.xlsx` Exports (`DESK2`, `E10`, `A6`, `U5`)
1. **Update `server/export/boardPack.ts`**:
   - Preserve 100% of existing sheet names, headers, row order, and string values so ALL existing `boardPack.test.ts` and `server.test.ts` assertions remain green!
   - Add a dedicated **`Model Formulas`** worksheet (or enrich numeric summary/variance cells where formula references are unambiguous) using `exceljs` formula cell objects:
     `{ formula: 'C2-C3', result: Number(cachedDecimalString) }` (use `parseDecimalForExcelCache(str)` helper outside `/core` — remember `scripts/money-ast.mjs` scans `/core`, `/shared`, `/server`, `/src`, so NEVER use `Number(amt)` or `parseFloat(amt)` on money vars! Instead check how `server/export/boardPack.ts` currently writes numbers/strings and keep string cached results or `Number.parseFloat` ONLY if allowed — better yet, inspect `scripts/money-ast.mjs` rules: in `exceljs`, `{ formula: 'C2-C3', result: '155000.00' }` stores both the live Excel formula string AND the exact string-serialized cached value with ZERO `Number(...)` cast!).
   - Export pure helper `buildFormulaBoardPackSheetData(sample)` that constructs exact formula cells matching `fixtures/oracles/desktop/desktop_parity_oracle.json#xlsxFormulaExpectations`:
     - Gross Profit formula `C2-C3`, cached `'155000.00'`
     - Operating Income formula `C4-C5`, cached `'72500.00'`
     - Gross Margin formula `IF(C2=0,0,C4/C2)`, cached `'0.6200'`
     - BvA Variance formula `C2-D2`, cached `'25000.00'`
     - BvA Variance % formula `IF(D2=0,0,(C2-D2)/D2)`, cached `'0.2500'`
2. **Update `server/export/boardPack.test.ts`**:
   - Add `"WI-0096A Native Live XLSX Formulas"` test: generate `.xlsx` buffer, reload with `ExcelJS.Workbook.xlsx.load(buffer)`, assert every formula cell has BOTH the exact expected `.formula` string AND exact cached `.result` tying to `fixtures/oracles/desktop/desktop_parity_oracle.json#xlsxFormulaExpectations`, and confirm all prior `A6` tie-out tests stay 100% green.
3. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run server/export/boardPack.test.ts && node scripts/money-ast.mjs && npm run verify:fast`.

---

## §WI-0096B · C# `.NET 9` OpenXML Streaming Reader & 128-bit `decimal` Parity PoC (`DESK3`, `E1`, `E3`, `E11`)
> **Note (Recipe F)**: The Linux AI sandbox has no `dotnet` CLI — write clean, compiler-accurate C# `.NET 9` code under `desktop-win/` that builds & passes `dotnet test` cleanly on GitHub Actions `windows-latest` CI, AND add a TypeScript structural/parity verification test in `server/compute/desktopOracle.test.ts` validating both the TypeScript side AND the C# project files locally!
1. **Create `desktop-win/OneFPA.Desktop.sln`** referencing `OneFPA.Compute/OneFPA.Compute.csproj` and `OneFPA.Compute.Tests/OneFPA.Compute.Tests.csproj`.
2. **Create `desktop-win/OneFPA.Compute/OneFPA.Compute.csproj`**:
   - `<TargetFramework>net9.0</TargetFramework>`, `<OutputType>Exe</OutputType>`, `<Nullable>enable</Nullable>`, `<ImplicitUsings>enable</ImplicitUsings>`, `<TreatWarningsAsErrors>true</TreatWarningsAsErrors>`.
   - PackageReference: `DocumentFormat.OpenXml` Version `3.3.0`.
3. **Create C# sources under `desktop-win/OneFPA.Compute/`** (STRICT RULE: **ZERO `double` or `float`** anywhere in financial math — use C# 128-bit `decimal` + `MidpointRounding.AwayFromZero` + `CultureInfo.InvariantCulture` + string-only JSON serialization!):
   - `DecimalEngine.cs`:
     - `public static string RoundHalfUp(string input, int scale)`: parses via `decimal.Parse(input, CultureInfo.InvariantCulture)`, rounds with `Math.Round(val, scale, MidpointRounding.AwayFromZero)`, formats strictly with `"F" + scale` and `CultureInfo.InvariantCulture`.
     - `public static string[] AllocateLargestRemainder(string totalStr, string[] weightStrs, int scale)`: exact largest-remainder allocation using `decimal` matching `/core/money#allocate` (handles negative totals via signed step `-1m / 10^scale` without `Math.Abs` sign loss).
   - `OpenXmlGlReader.cs`:
     - `public sealed record GlStreamRow(string EntryRef, string PostingDate, string AccountCode, string Debit, string Credit);`
     - `public sealed record GlStreamSummary(int RowCount, string TotalDebit, string TotalCredit, bool Balanced, IReadOnlyList<string> AccountCodes);`
     - `public static GlStreamSummary SummarizeRows(IEnumerable<GlStreamRow> rows, int scale = 2)`: sums `decimal` debits & credits preserving leading-zero `AccountCode` strings.
     - `public static GlStreamSummary ReadStreamingXlsx(Stream xlsxStream, int scale = 2)`: uses `SpreadsheetDocument.Open(xlsxStream, false)` + `OpenXmlReader.Create(worksheetPart)` (streaming forward-only reader, NEVER `worksheet.Descendants<Row>()`!) to parse rows with shared-string resolution and feed `SummarizeRows`.
   - `Program.cs`:
     - Reads NDJSON lines from `Console.In` (`{ "op": "round_half_up" | "allocate" | "summarize_gl", "payload": ... }`) and writes string-only JSON responses to `Console.Out` so `WI-0098B` `dotnetBridge.ts` can invoke it directly!
4. **Create `desktop-win/OneFPA.Compute.Tests/OneFPA.Compute.Tests.csproj` & `ParityOracleTests.cs`**:
   - `<TargetFramework>net9.0</TargetFramework>`, PackageReferences: `Microsoft.NET.Test.Sdk` `17.12.0`, `xunit` `2.9.2`, `xunit.runner.visualstudio` `2.8.2`.
   - `ParityOracleTests.cs`: loads `fixtures/oracles/desktop/desktop_parity_oracle.json` by walking up from `AppContext.BaseDirectory`, asserts EVERY `decimalRoundingVectors` case (`USD`/`JPY`/`KWD`, positive & negative), EVERY `allocationParityVectors` case, and `openXmlGlStreamingCase` (both `SummarizeRows` and a dynamically created OpenXML in-memory `.xlsx` stream parsed via `ReadStreamingXlsx`!).
5. **Create `server/compute/desktopOracle.test.ts`**:
   - Verifies `/core/money` matches every vector in `fixtures/oracles/desktop/desktop_parity_oracle.json` (`decimalRoundingVectors`, `allocationParityVectors`, `openXmlGlStreamingCase`).
   - Statically verifies `desktop-win/OneFPA.Desktop.sln`, `OneFPA.Compute.csproj`, `DecimalEngine.cs`, `OpenXmlGlReader.cs`, `Program.cs`, and `ParityOracleTests.cs` exist, use `MidpointRounding.AwayFromZero` + `OpenXmlReader`, and contain **zero** `double`/`float` financial types!
6. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run server/compute/desktopOracle.test.ts scripts/repo-layout.test.ts && npm run verify:fast`.
