# OneFP&A — Milestone 4 Forensic Audit Report & Executor Remediation Guidance (`S-016`)

> **Auditor**: Gemini 4 Neon (`ROLE=NEON`, Session `S-016`)  
> **Audited Scope**: M4 Waves 4–6 (`WI-0062A` – `WI-0074`, Sessions `S-008` – `S-015` by Gemini 3.5 Flash Lite)  
> **Post-Audit Baseline**: `npm run verify` **`17/17` PASS** (`51013ms < 60000ms`), `56` test files, `405` tests, `4294` assertions, `0` placeholders/suppressions/secrets.

---

## 1. Executive Summary of M4 Audit Findings

Gemini 3.5 Flash Lite delivered strong core logic, SQL migrations (`0019`–`0025`, `66` tables / `750` columns), 12 industry packs (`85` SHA-256 checksums), and passing core unit tests across M4. However, Neon's forensic file-by-file inspection uncovered **7 material Executor defects / omissions** where log claims outpaced actual wiring or test assertions:

| # | WI ID | Severity | Audit Finding (What Was Wrong / Missing) | Exact Fix & Prevention Guidance for Flash Lite |
|---|---|---|---|---|
| **F-01** | `WI-0070B` | **CRITICAL** | `docs/EXECUTOR_LOG.md` claimed `src/components/ApiWebhooksPanel.tsx` was created and mounted in `SetupWizardPage.tsx`, **but the file did not exist on disk** and `src/api/client.ts` lacked the 8 developer API methods. | **Rule**: NEVER log a file in `EXECUTOR_LOG.md` until `ls <path>` and a real Vitest render test prove it exists and renders! Always create the component, add Zod-typed client methods in `src/api/client.ts`, mount in one of the 7 spine pages, and test all 5 UI states in `src/spine.test.tsx` or `src/planning.test.tsx`. *(Remediated in `S-016` baseline).* |
| **F-02** | `WI-0066C` | **HIGH** | `src/components/SoxControlsPanel.tsx` existed on disk, **but was NEVER mounted** in `src/pages/ModelGridPage.tsx` (`?tab=close`) and had a dead no-op `onAction={() => {}}` button prop. | **Rule**: Every new UI panel MUST be imported and mounted inside its exact packet-specified spine route (`src/pages/*`), NEVER use `() => {}` no-op callbacks (`S-DEAD-CONTROL`), and MUST have a render test covering `loading`, `empty`, `error`, and populated states. *(Remediated in `S-016` baseline).* |
| **F-03** | `WI-0070A` | **HIGH** | Developer write routes (`POST/DELETE /developer/keys`, `POST /developer/webhooks`, `POST /developer/webhooks/:id/ping`, `PUT /developer/flags`) in `server/app.ts` accepted any authenticated company member instead of enforcing **`owner`-only RBAC (`403 TENANT_FORBIDDEN`)**. | **Rule**: Every admin/configuration write route MUST call `requireCompanyActor(db, { roles: ['owner'] })` (or `assertCompanyOwner`), and `server/server.test.ts` MUST explicitly send a `viewer` token and assert `403`! *(Remediated in `S-016` baseline).* |
| **F-04** | `WI-0071` | **HIGH** | `src/state/offlineGuard.ts` and `public/sw.js` existed, **but `src/App.tsx` never mounted the reactive offline banner** (`Offline — read-only cached view; edits disabled`) and no test verified `STATE3` conflict rollback in `src/planning.test.tsx`. | **Rule**: Wire every state guard into the actual React shell/component (`App.tsx` or page component) and test both the offline rendered DOM (`data-testid`) and the conflict rollback path in Vitest. *(Remediated in `S-016` baseline).* |
| **F-05** | `WI-0072` / `WI-0073` | **MEDIUM** | `core/mutation-guard.test.ts` only tested 4 trivial cases, and `WI-0072` chaos test only tested 1 metering catch without testing AI kill-switch fallback (`AI6`/`RES3`) or unbalanced GL quarantine (`JOB2`). | **Rule**: Cover every bullet in the packet's acceptance criteria with real assertions — never submit a minimal stub test to check off a WI. *(Remediated in `S-016` baseline).* |
| **F-06** | `WI-0063B` | **LOW** | `src/spine.test.tsx` used `as unknown as any` for a mock `ApiClient` cast (violates zero-`any` discipline). | **Rule**: Always cast test doubles to the exact interface (`as unknown as ApiClient`), NEVER `any`! *(Remediated in `S-016` baseline).* |
| **F-07** | `SC7` Neon Scripts | **INFRA** | Two Neon-only scripts (`scripts/schema-parity.test.ts` and `scripts/repo-layout.test.ts`) needed updates for M4 migrations (`0001`–`0025`) and `/public` PWA directory. | **Rule**: Flash Lite MUST NEVER edit `scripts/*` (`SC7`). If a Neon-only script blocks a WI, log it under `## BLOCKERS` and stop cleanly for Neon. *(Updated by Neon in `S-016`).* |

---

## 2. Mandatory Zero-Omission Checklist for Gemini 3.5 Flash Lite (`WI-0079A` – `WI-0094`)

Before marking ANY M5 or M6 WI as `EXISTS_UNVERIFIED` in `docs/EXECUTOR_LOG.md`, Flash Lite MUST verify ALL 8 items:

1. **Disk Proof**: Every single file listed under `Files Created` / `Files Modified` exists on disk and is imported by either production code or a real Vitest test (no orphaned files).
2. **Migration + Snapshot + Privacy Map Trifecta** *(for EVERY new SQL migration `0026`–`0037`)*:
   - Add table(s) in `db/migrations/00XX_*.sql` with `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `UNIQUE (company_id, id)`, `created_at timestamptz NOT NULL DEFAULT now()`, and `NUMERIC(28,6)` for money.
   - Register the migration sentinel in `server/db/migrate.ts` (`MIGRATION_SENTINELS`).
   - Register **every new table and its PII/financial/system classification** in `shared/privacy.ts` (`DATA_MAP`) so `shared/privacy.test.ts` stays 100% green!
   - Run `npx tsx scripts/schema-parity.ts --update` to refresh `db/schema.snapshot.json`.
   - Add migration & cross-tenant FK test in `server/db/schema.test.ts`.
3. **Pure `/core` Law**: Zero Node/Browser imports (`node:fs`, `node:crypto`, `process`, `Date.now`, `Math.random`), zero JS float math on money (use `money`/`serialize`/`allocate` from `../money/index.js` and `sha256Hex` from `../audit/sha256.js`), and ALWAYS create a colocated `*.test.ts` file next to every new `/core/**/*.ts` file + export from `core/index.ts`.
4. **Oracle Tie-Out**: Load Neon's pre-staged JSON oracle from `fixtures/oracles/**` in your test and assert exact string equality on every monetary/percentile/checksum field. NEVER edit files under `fixtures/oracles/**` (`SC7`).
5. **RBAC + Negative HTTP Proof**: Every new route in `server/app.ts` MUST enforce `requireAuth` + `requireCompanyActor`, wrap mutations in `db.transaction` + `appendAuditLog`, and be tested in `server/server.test.ts` for: happy path, `401` unauth, `403` wrong tenant / viewer role, `422` invalid payload, and `verifyCompanyAuditLog`.
6. **UI Mount Proof (`DEC-015`)**: NEVER create an 8th page file under `src/pages/`. Mount every new component inside the exact existing spine page listed in your packet, use `<h2>`/`<h3>` (never `<h1>`), zero `.rounded-full` status pills, zero `() => {}` dead buttons, zero client-side money math, and test `loading` / `empty` / `error` / populated states in `src/spine.test.tsx` or `src/planning.test.tsx`.
7. **Zero Banned Patterns**: Zero `any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `TODO`, `FIXME`, `console.*`, or empty `catch {}`.
8. **Honest Status & Clean Gate Run**: Always mark WIs `EXISTS_UNVERIFIED` (NEVER `VERIFIED` — `SC8`), remove `bun.lock`, run the packet's exact Vitest command + `npx tsc --noEmit && npm run verify:fast` after EVERY WI, and run full `npm run verify` (`17/17 <60s`) + `node scripts/session-contract.mjs` before exiting!
