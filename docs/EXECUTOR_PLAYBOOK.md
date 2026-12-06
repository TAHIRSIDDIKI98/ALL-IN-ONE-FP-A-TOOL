# OneFP&A — Executor Playbook (Literal Step-by-Step Guide · DEC-043 · DEC-045 · DEC-046 · DEC-047)

> **Audience**: **Gemini 3.5 Flash-Lite** (`ROLE=EXECUTOR`).  
> **Golden Rule**: Do NOT invent architecture, schemas, routes, or decisions. Everything up through `WI-0098B` (M5, M6, and Wave 10 Windows 11 Desktop) is already decided by Gemini 4 Neon in `docs/packets/M5_M6_QUEUE.md`, the exact packet file for your WI (`M5-BATCH-1.md`..`M6-BATCH-3.md`, `DESKTOP-BATCH-1.md`..`DESKTOP-BATCH-2.md`), `SPEC.md §9–§11`, and `fixtures/oracles/**`. Follow every recipe literally!

---

## 1. THE NONSTOP SESSION LOOP (Repeat Until 3–4 WIs Done OR Context Pressure Hits)

1. **Cold Start (Read ONLY these small files first)**:
   - Read `AGENTS.md` (contract).
   - Read `SESSION_START.md` and copy its exact 64-hex `STATE-HASH` (required in your `docs/SESSION_LOG.md` row!).
   - Read `docs/m5-audit-notes.md` (if any `IN_PROGRESS_PARTIAL` audit fixes exist, execute them FIRST!).
   - Read `docs/EXECUTOR_LOG.md` (`§1B` + `§1C` Live Queue Tables + last 2 entries of `§2`) to see EVERY completed WI, any `IN_PROGRESS_PARTIAL` WI to finish FIRST, traps hit by prior sessions, and the exact NEXT `NOT_STARTED` WI + packet file.
   - Read `docs/CLAIMS.json` (ensure no unexpired overlapping lease) and the last 5 lines of `docs/SESSION_LOG.md` (to determine your next `S-<nnn>` and `H-<nnn>`).
   - Reference `docs/packets/M5_M6_QUEUE.md` for the full 39-WI roadmap (`WI-0079A` -> `WI-0098B`).
2. **State Your Entry Header** before editing anything:
   `ACK STATE-HASH=<64-hex> ACCOUNT=<A|B|C> MODEL=Gemini 3.5 Flash Lite ROLE=EXECUTOR`
3. **Claim Your Next WI** in `docs/CLAIMS.json` (`expires_at` = `claimed_at` + 4 hours). Never overlap an unexpired claim.
4. **Execute ONE Packet Completely** (read ONLY the packet file + the exact existing source files cited in that packet):
   - Create/edit ONLY the exact files listed in the packet.
   - Run the **Zero-Omission Self-Check (§4 below)** BEFORE logging completion!
   - Run the packet's exact **Vitest command** until 100% green.
   - Run `rm -f bun.lock && npx tsc --noEmit && npm run verify:fast` until 15/15 green.
   - **Update `docs/EXECUTOR_LOG.md` IMMEDIATELY** after this WI:
     - Flip ONLY that WI's row in `§1` to `EXISTS_UNVERIFIED` (or `IN_PROGRESS_PARTIAL` if stopping mid-WI), fill in `Session`, `Account`, and `Neon Audit = PENDING_NEON_AUDIT`.
     - Append the complete structured audit block in `§2` (real pasted Vitest counts & `verify:fast` timing).
   - Update or add that WI's row in `TASKBOARD.md §Work Items` with Status = **`EXISTS_UNVERIFIED`** (NEVER `VERIFIED` — only Neon promotes to `VERIFIED`, `SC8`!) and real test evidence.
   - If `.git/` exists, commit this single WI (`feat(m5|m6): <short title>\n\nWI-#### ...`). If no `.git/`, log `local-sandbox (no .git)`.
   - Remove the completed WI from `docs/CLAIMS.json`.
5. **KEEP GOING NONSTOP TO THE NEXT WI IN `docs/EXECUTOR_LOG.md`!**
   - Do **NOT** stop after 1 WI! Target **3–4+ WIs per session** nonstop through `WI-0098B`, stopping early cleanly ONLY when context/credit limits approach.
6. **Mandatory Clean Exit & Handover (BEFORE Stopping!)**:
   - Run `rm -f bun.lock && npm run verify` and confirm **`17/17` gates green (`< 60s`)**.
   - Clear `docs/CLAIMS.json` to `{}`.
   - Write `docs/handover/H-<next>.md` (**MUST be `<= 2048` bytes!** Verify with `wc -c docs/handover/H-<next>.md`). MUST contain `## DID`, `## EVIDENCE`, `## UNFINISHED`, `## EXACT NEXT STEP`, `## BLOCKERS`, and `## TRAPS HIT`.
   - Append **1 row** to `docs/SESSION_LOG.md` listing ALL WIs completed this session, `EXISTS_UNVERIFIED`, `docs/handover/H-<next>.md`, and the exact `STATE-HASH` from `SESSION_START.md`.
   - Run `rm -f bun.lock && node scripts/session-contract.mjs` -> MUST exit `0`!

---

## 2. HARD FORBIDDEN FILES (`SC7` — NEVER TOUCH THESE!)

If you edit ANY of these files, `session-contract.mjs` (`SC7`) FAILS immediately:
- `scripts/*` (including `scripts/integrity-ratchet.json`, `scripts/schema-scope.mjs`, `scripts/verify.mjs`, `scripts/work-integrity.mjs`)
- `SESSION_START.md`
- `docs/WORK_PLAN.md` and `docs/WORK_PLAN.csv`
- `docs/SCOPE_REGISTER.md`
- `fixtures/oracles/**` (Neon ALREADY pre-staged ALL 11 M5/M6/Desktop oracles for you!)
- `package.json` and `package-lock.json`
- `.github/workflows/*`
- `AGENTS.md`, `GEMINI.md`, `CLAUDE.md`

*(You **ARE ALLOWED** to edit: `core/**`, `shared/**`, `server/**`, `src/**`, `desktop-win/**`, `db/migrations/*.sql`, `db/schema.snapshot.json`, `fixtures/connectors/**`, `fixtures/packs/**`, `public/**`, `index.html`, `e2e/**`, `TASKBOARD.md`, `docs/EXECUTOR_LOG.md`, `docs/SESSION_LOG.md`, `docs/CLAIMS.json`, `docs/handover/H-*.md`, `docs/adr/0007-*.md`, `docs/openapi/v1.json`, `docs/runbooks/*.md`, `docs/m5-gate-review.md`, `docs/m6-gate-review.md`, `docs/desktop-gate-review.md`, `docs/AUDIT_PACKAGE.md`.)*

---

## 3. MANDATORY CODE RECIPES (COPY THESE PATTERNS — ZERO GUESSWORK)

### Recipe A: Adding a New SQL Migration (`0026`..`0038`)
1. Every new base table MUST have:
   - `id uuid PRIMARY KEY`
   - `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`
   - `UNIQUE (company_id, id)` (for composite tenant FKs)
   - `created_at timestamptz NOT NULL DEFAULT now()` (ALWAYS `timestamptz`, NEVER `timestamp` without time zone!)
   - Money / amounts / percentages / weights: `NUMERIC(28,6)` (NEVER `FLOAT`, `REAL`, `DOUBLE PRECISION`!)
2. Add the sentinel entry in `server/db/migrate.ts` (`MIGRATION_SENTINELS`), e.g.:
   `'0026_m5_connectors.sql': "SELECT to_regclass('public.connector_feed_mapping') AS reg",`
3. **CRITICAL — Recipe E (`shared/privacy.ts` Table Registration)**:
   - Immediately add EVERY new base table and all its columns to `shared/privacy.ts` (`DATA_MAP` / `TABLE_CLASSIFICATIONS`).
   - If you skip this, `shared/privacy.test.ts` WILL FAIL immediately!
4. Regenerate `db/schema.snapshot.json` by running:
   `npx tsx scripts/schema-parity.ts --update`
   *(Never hand-edit `db/schema.snapshot.json` and never edit `scripts/schema-parity.ts`.)*
5. Add a migration & cross-tenant FK test in `server/db/schema.test.ts` (never create a new standalone PGlite test file!).

### Recipe B: Adding a Pure `/core` Module
1. **ZERO Node/Browser imports**: NO `node:fs`, `node:crypto`, `process`, `Date.now()`, `Math.random()`. Use `Decimal` from `'decimal.js'`, `money`/`serialize`/`allocate`/`add`/`sub`/`mul`/`div` from `../money/index.js`, and `sha256Hex` from `../audit/sha256.js`.
2. **ZERO float math on money**: NEVER use `Number(amt)`, `parseFloat(amt)`, `Math.abs(amt)`, or JS arithmetic on money variables (`scripts/money-ast.mjs` will fail!).
3. **ALWAYS create a colocated test file** next to every new `.ts` file in `/core/` (e.g., `core/benchmarks/index.ts` -> `core/benchmarks/benchmarks.test.ts`) so `work-integrity.mjs` `S-COVERAGE` stays green.
4. Load Neon's pre-staged oracle JSON from `fixtures/oracles/**` inside your `*.test.ts` and assert exact string equality.
5. Export the new module from `core/index.ts` using `.js` extensions.

### Recipe C: Adding Express API Routes (`server/app.ts`)
1. Copy the exact pattern of existing routes in `server/app.ts`:
   - `requireAuth`, `standardJson` (for POST/PUT/PATCH), `requireCompanyActor(db, { roles: [...] })`
   - Owner-only admin/config writes MUST enforce `roles: ['owner']` (`403 TENANT_FORBIDDEN` for `viewer`/`editor`!).
   - Validate request body with Zod (`422 VALIDATION_FAILED` on invalid input).
   - Wrap mutations in `db.transaction(async (tx) => { ... })` and call `appendAuditLog(tx, { ... })`.
   - Never return secrets, `secret_hash`, or `key_hash` in responses (`SEC4`).
2. Test EVERY new route in `server/server.test.ts`: happy path, `401` unauthenticated, `403` wrong tenant AND `403` non-owner (`viewer`), `422` invalid input, and `verifyCompanyAuditLog`.

### Recipe D: Adding UI Components (`src/pages/*` & `src/components/*`)
1. **EXACT 7 SPINE PAGES ONLY (`DEC-015` — NEVER add an 8th page file under `src/pages/`)**:
   - `src/pages/SignInPage.tsx` (`/sign-in`)
   - `src/pages/SetupWizardPage.tsx` (`/setup`)
   - `src/pages/ImportWizardPage.tsx` (`/import`)
   - `src/pages/CoaMapperPage.tsx` (`/coa-mapper`)
   - `src/pages/ModelGridPage.tsx` (`/model-grid`)
   - `src/pages/StatementsPage.tsx` (`/statements`)
   - `src/pages/BoardPackPage.tsx` (`/board-pack`)
   - Shell: `src/App.tsx`
2. **ZERO `.rounded-full` status pills!** (`TASTE1`). Use `rounded border px-2 py-0.5 text-xs font-medium`.
3. **Single `<h1>` per page** (`U1`). New panels MUST use `<h2>`/`<h3>`, NEVER `<h1>`.
4. **ZERO dead `<button>`s**: Every `<button>` MUST have `type="submit"` inside a `<form>` OR a real non-empty `onClick={...}` handler (NEVER `() => {}`!).
5. **ZERO banned patterns**: NO `any` (even in tests — use `as unknown as ApiClient`), NO `@ts-ignore`/`@ts-expect-error`/`eslint-disable`, NO `TODO`/`FIXME`/`HACK`/`XXX`, NO `console.*`/`debugger`, NO empty `catch {}`, NO client-side money math (`tabular-nums` on numeric cells).
6. **Always add typed methods to `src/api/client.ts` + tests in `src/api/client.test.ts`**, AND mount the panel in its exact spine page, AND test `loading`/`empty`/`error`/populated states in `src/spine.test.tsx` or `src/planning.test.tsx`.

### Recipe F: Windows 11 Desktop & C# `.NET 9` Parity Rules (`Wave 10` · `DEC-047` · `ADR-0006`)
1. **All `.NET 9` / C# code lives strictly under `desktop-win/`** (`OneFPA.Desktop.sln`, `OneFPA.Compute/`, `OneFPA.Compute.Tests/`, `OneFPA.Host/`, `OneFPA.Host.Tests/`, `OneFPA.ExcelBridge/`, `packaging/`). Never add native Node C++ addons (`no-native-deps`).
2. **128-bit `decimal` Only in C#**: Use `decimal` + `MidpointRounding.AwayFromZero` + `CultureInfo.InvariantCulture`. **ZERO `double` or `float`** in financial calculations.
3. **String-Only IPC Boundary (`E11`)**: All Node ↔ `.NET` NDJSON messages pass money values as decimal strings (never JSON floats), and `server/compute/dotnetBridge.ts` ALWAYS falls back cleanly to pure TypeScript `/core` when `dotnet` is unavailable (such as in this Linux sandbox).
4. **Loopback & DPAPI Security (`DESK1`)**: Desktop Express server binds strictly to `127.0.0.1`, requires timing-safe 256-bit `X-OneFPA-Desktop-Token`, and stores optional cloud/connector secrets strictly via Windows DPAPI (`ProtectedData.Protect(..., DataProtectionScope.CurrentUser)`) — zero plaintext secrets on disk or in `localStorage`.
5. **Local Excel Sideloader (`DESK2`)**: Write strictly to `HKCU\Software\Microsoft\Office\16.0\WEF\TrustedCatalogs` (zero admin/UAC) and reuse verified `WI-0057A` `/spreadsheets/excel/{pull,push}` endpoints with zero client arithmetic.

---

## 4. ZERO-OMISSION SELF-CHECK (Lessons from Neon M4 & M5 Audits — `DEC-046`)

Before flipping ANY WI to `EXISTS_UNVERIFIED` in `docs/EXECUTOR_LOG.md`, confirm ALL 7 checks:
1. Every file you list in `EXECUTOR_LOG.md` actually exists on disk (`ls <file>`) — NEVER log an uncreated file (`M4 F-01`).
2. Every UI component you create is ACTUALLY imported and rendered inside its packet-specified `src/pages/*.tsx` (`M4 F-02`).
3. Every admin/config write route rejects `viewer` with `403` and has a passing `403` test in `server/server.test.ts` (`M4 F-03`).
4. Every client state guard / offline banner is ACTUALLY wired into `src/App.tsx` or its page and tested via `renderToStaticMarkup` (`M4 F-04`).
5. Every new SQL table is registered in `shared/privacy.ts` + `server/db/migrate.ts` + `db/schema.snapshot.json` (`Recipe E`, `M5-F05`).
6. Every fixture path in tests matches actual disk path (`fixtures/connectors/m5/` vs `fixtures/oracles/connectors/`) and `tsc --noEmit` exits `0` (`M5-F01`–`M5-F03`).
7. NEVER edit `SPEC.md` (Neon already wrote `§9`–`§11` and synced `/docs/user-guide/`). If `docs-sync` ever flags drift, stop and report under `## BLOCKERS`.
