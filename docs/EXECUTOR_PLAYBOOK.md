# OneFP&A — Executor Playbook (Literal Step-by-Step Guide · DEC-043 · DEC-044)

> **Audience**: **Gemini 3.5 Flash-Lite** (`ROLE=EXECUTOR`).
> **Golden Rule**: Do NOT invent architecture, schemas, routes, or decisions. Everything is already decided in `docs/packets/M4_QUEUE.md`, the packet file for your WI, and `SPEC.md §8.3–§8.14`. Follow the recipe step by step!

---

## 1. THE NONSTOP SESSION LOOP (Repeat Until 3–4 WIs Done OR Context Pressure Hits)

1. **Cold Start (Read ONLY these 4 small files first)**:
   - Read `SESSION_START.md` and note `STATE-HASH` (you MUST copy this exact 64-hex hash into your `docs/SESSION_LOG.md` row!).
   - Read `docs/EXECUTOR_LOG.md` (§1 Queue Table + last 2 entries of §2) to see EVERY completed WI, any `IN_PROGRESS_PARTIAL` WI to finish first, traps hit by previous sessions, and the exact NEXT `NOT_STARTED` WI + packet file!
   - Read `docs/CLAIMS.json` (ensure no unexpired overlapping lease) and the last 5 lines of `docs/SESSION_LOG.md` (to determine your next `S-<nnn>` and `H-<nnn>` numbers).
   - If you need the full batch overview, check `docs/packets/M4_QUEUE.md`.
2. **State Your Entry Header** in your internal plan:
   `ACK STATE-HASH=<64-hex> ACCOUNT=<A|B|C> MODEL=Gemini 3.5 Flash Lite ROLE=EXECUTOR`
3. **Claim Your Next WI** in `docs/CLAIMS.json` (`expires_at` = `claimed_at` + 4 hours). Never overlap an unexpired claim.
4. **Execute ONE Packet Completely** (read ONLY the packet file + the exact existing files listed in that packet):
   - Create/edit ONLY the exact files listed in the packet.
   - Run the packet's exact **Vitest command** until 100% green.
   - Run `rm -f bun.lock && npx tsc --noEmit && npm run verify:fast` until 100% green.
   - **Update `docs/EXECUTOR_LOG.md` IMMEDIATELY** after this WI:
     - Flip that WI's row in `§1` to `EXISTS_UNVERIFIED` (or `IN_PROGRESS_PARTIAL` if stopping mid-WI), fill in `Session`, `Account`, and `Neon Audit = PENDING_NEON_AUDIT`.
     - Append the full structured audit block in `§2` (files created/modified, migration/snapshot, exact pasted Vitest + `verify:fast` outputs, key checks verified, traps/deviations, commit SHA).
   - Update that WI's row in `TASKBOARD.md` (add the row if not yet in `TASKBOARD.md §Work Items`) with Status = **`EXISTS_UNVERIFIED`** (NEVER `VERIFIED` — only Neon promotes to `VERIFIED`!) and paste real Vitest output in `Evidence`.
   - If `.git/` exists, commit this single WI (`feat(m4): <short title>\n\nWI-#### ...`). If no `.git/`, note `local-sandbox (no .git)`.
5. **KEEP GOING NONSTOP TO THE NEXT WI IN `docs/EXECUTOR_LOG.md`!**
   - Do **NOT** stop after 1 WI! Claim and execute the next `NOT_STARTED` WI in `docs/EXECUTOR_LOG.md` (`Batch 1` -> `Batch 2` -> ...).
   - Target **3–4 WIs per session** (or stop early cleanly ONLY when context/credit pressure approaches).
6. **Mandatory Exit & Handover Sequence (BEFORE Stopping!)**:
   - Run `rm -f bun.lock && npm run verify` and confirm `17/17` gates green (`< 60s`).
   - Confirm `docs/EXECUTOR_LOG.md` (`§1` + `§2`) records EVERY WI you touched (including `IN_PROGRESS_PARTIAL` if interrupted mid-WI!).
   - Clear your completed claims from `docs/CLAIMS.json` (`{}`).
   - Write `docs/handover/H-<next>.md` (**MUST be `<= 2048` bytes!** Check with `wc -c docs/handover/H-<next>.md`). MUST contain `## UNFINISHED` and `## EXACT NEXT STEP` headings.
   - Append **1 row** to `docs/SESSION_LOG.md` listing ALL WIs you completed (e.g. `WI-0062A, WI-0062B, WI-0063A, WI-0063B`), status `EXISTS_UNVERIFIED`, handover path `docs/handover/H-<next>.md`, and the exact `STATE-HASH` from `SESSION_START.md`.
   - Re-run `rm -f bun.lock && node scripts/session-contract.mjs` -> MUST exit `0`!

---

## 2. HARD FORBIDDEN FILES (`SC7` — NEVER TOUCH THESE!)

If you edit ANY of these files, `session-contract.mjs` (`SC7`) FAILS immediately:
- `scripts/*` (including `scripts/integrity-ratchet.json`, `scripts/schema-scope.mjs`, `scripts/verify.mjs`)
- `SESSION_START.md`
- `docs/WORK_PLAN.md` and `docs/WORK_PLAN.csv`
- `docs/SCOPE_REGISTER.md`
- `fixtures/oracles/**` (Neon ALREADY pre-staged all M4 oracles for you!)
- `package.json` and `package-lock.json`
- `.github/workflows/*`
- `AGENTS.md`, `GEMINI.md`, `CLAUDE.md`

*(You **ARE ALLOWED** to edit: `core/**`, `shared/**`, `server/**`, `src/**`, `db/migrations/*.sql`, `db/schema.snapshot.json`, `fixtures/packs/**`, `public/**`, `index.html`, `e2e/**`, `TASKBOARD.md`, `docs/EXECUTOR_LOG.md`, `docs/SESSION_LOG.md`, `docs/CLAIMS.json`, `docs/handover/H-*.md`, `docs/openapi/v1.json`, `docs/runbooks/*.md`, `docs/m4-gate-review.md`.)*

---

## 3. MANDATORY CODE RECIPES (COPY THESE PATTERNS — ZERO GUESSWORK)

### Recipe A: Adding a New SQL Migration (`0019`..`0025`)
1. Every table MUST have:
   - `id uuid PRIMARY KEY`
   - `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`
   - `UNIQUE (company_id, id)` (for composite tenant FKs)
   - `created_at timestamptz NOT NULL DEFAULT now()` (ALWAYS `timestamptz`, NEVER `timestamp` without time zone!)
   - Money / thresholds / amounts: `NUMERIC(28,6)` (NEVER `FLOAT`, `REAL`, `DOUBLE PRECISION`!)
2. Add the sentinel entry in `server/db/migrate.ts` (`MIGRATION_SENTINELS`), e.g.:
   `'0019_m4_distributions.sql': "SELECT to_regclass('public.report_schedule') AS reg",`
3. Update the schema snapshot by running:
   `npx tsx scripts/schema-parity.ts --update`
   *(This updates `db/schema.snapshot.json` — allowed! Never edit `scripts/schema-parity.ts`.)*
4. Add a migration test in `server/db/schema.test.ts` (asserting table exists + composite tenant FK rejects cross-company reference).

### Recipe B: Adding a Pure `/core` Module
1. **ZERO Node/Browser imports**: NO `node:fs`, `node:crypto`, `process`, `Date.now()`, `Math.random()`. Use `Decimal` from `'decimal.js'` or helpers from `../money/index.js`, and `sha256Hex` from `../audit/sha256.js`.
2. **ZERO float math on money**: NEVER use `Number(amt)`, `parseFloat(amt)`, `Math.abs(amt)`, or `.toFixed()` on money variables (`scripts/money-ast.mjs` will fail!). Always use `parseDecimal(x)` / `formatDecimal(d, scale)` from `../money/index.js`.
3. **ALWAYS create a colocated test file** right next to every new `.ts` file in `/core/` (e.g., `core/ops/distributions.ts` MUST have `core/ops/distributions.test.ts` — `work-integrity.mjs` `S-COVERAGE` enforces this!).
4. Export the new module from `core/index.ts` using `.js` extension (`export * from './ops/distributions.js';`).

### Recipe C: Adding Express API Routes (`server/app.ts`)
1. Copy the exact pattern of `/simulations` or `/archiving` in `server/app.ts`:
   - `requireAuth`, `standardJson` (for POST/PATCH/PUT), `requireCompanyActor(db, { roles: [...] })`
   - Validate request body with Zod (`parseOrThrow` / `AppError('VALIDATION_FAILED', ...)` returning `422`)
   - Perform writes inside `db.transaction(async (tx) => { ... })` and call `appendAuditLog(tx, { companyId, actorId, action, targetTable, targetId, oldPayload, newPayload, occurredAt })`.
   - Never return secrets or `secret_hash` in responses (`SEC4`).
2. Test every new route in `server/server.test.ts`: happy path, `401` unauthenticated, `403` wrong tenant / wrong role (`viewer`), `422` invalid input, and `verifyCompanyAuditLog`.

### Recipe D: Adding UI Components (`src/pages/*` & `src/components/*`)
1. **NEVER add an 8th route!** (`DEC-015`). Mount every new UI inside the existing 7 screens specified in your packet (`/coa-mapper`, `/board-pack`, `/setup`, `/sign-in`, `/statements`, `/model-grid?tab=close`).
2. **ZERO `.rounded-full` status pills!** (`TASTE1`). Use crisp `rounded-sm border px-2 py-0.5 text-xs font-medium` badges instead.
3. **Single `<h1>` per page** (`U1`). New panels MUST use `<h2>` / `<h3>`, NEVER `<h1>`.
4. **ZERO dead `<button>`s**: Every `<button>` MUST have `type="submit"` inside a `<form>` OR a real non-empty `onClick={...}` handler (`work-integrity.mjs` `S-DEAD-CONTROL`).
5. **ZERO banned code patterns** (checked by `work-integrity.mjs`):
   - NO `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`
   - NO `TODO`, `FIXME`, `HACK`, `XXX`, `"not implemented"`
   - NO `console.log`, `console.error`, `console.warn`, `console.debug`, `debugger`
   - NO empty `catch {}` blocks (always handle error state or explicitly inspect `error`)
   - NO floating-point calculations in UI (`tabular-nums` on all numeric cells)
   - Every `it(...)` test MUST contain real `expect(...)` assertions.
6. **Always remove stray `bun.lock`** before running verify (`rm -f bun.lock`).
7. **NEVER mark a WI `VERIFIED`** (`SC8`) — ALWAYS set `EXISTS_UNVERIFIED` in `TASKBOARD.md` and `docs/SESSION_LOG.md`.
8. **NEVER touch `SPEC.md` without running `node scripts/generate-docs.mjs --write`** (prefer NOT touching `SPEC.md` at all — Neon already wrote `§8.3–§8.14`!).
