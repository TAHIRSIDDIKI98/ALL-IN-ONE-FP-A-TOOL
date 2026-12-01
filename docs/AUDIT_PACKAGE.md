# OneFP&A — Phase C Audit Package & Evidence Index

> Authority: `MASTER_PROMPT.md` v1.4 (`Parts 1–14`) · `ADR-0005` (`DEC-026`, `DEC-027`) · `docs/SCOPE_REGISTER.md`.
> Purpose: Self-contained evidence dossier preparing Phase C deep review (owner-run on `arena.ai/agent` + external Claude adversarial audit) and external security/certification assessments.

---

## §1 · Honest Release Posture & Sandbox Boundary Disclosure

- **Current Milestone**: `M3 xP&A + AI` (Wave 0 Repairs Active).
- **Verified Code Baseline**: `WI-0001` through `WI-0048A` (`52 / 52` baseline work items `VERIFIED`).
- **Open Unverified Code**: `WI-0048B` (`EXISTS_UNVERIFIED` on disk with `FD-001`..`FD-004` cataloged) and `WI-0048C` (`NOT_STARTED` / `FD-005`).
- **Pre-Wave-1 Hard Gate**: Wave 0 (`WI-R1`–`WI-R7`) MUST reach 100% `VERIFIED` and clear all 5 open product code debt items before `WI-0049A` dispatches.
- **Local Sandbox Environment Caveats (Explicit, Never Masked)**:
  1. **`.git` absent locally**: Local AI Studio workspace does not carry `.git/`. `git pull` / `git log` / `S-COMMIT` commit inspection run in CI against `github.com/TAHIRSIDDIKI98/ALL-IN-ONE-FP-A-TOOL` (enforced via `scripts/commit-baseline.json` `DEC-007` + `DEC-021`).
  2. **Remote Neon Postgres absent locally**: Schema and trigger constraints are executed via real PGLite migrations (`0001`..`0008`), while Neon Postgres parity (`scripts/schema-parity.ts` against `db/schema.snapshot.json`) executes in GitHub Actions with `DATABASE_URL` secret (`Q-004`).
  3. **Chromium binary absent locally**: Playwright test files are discovered and type-checked locally (`--list`), while live browser E2E assertions run in GitHub Actions Chromium CI (`Q-006`).

---

## §2 · Claim → Evidence Verification Matrix

| Claim / Capability | Authoritative Mechanism / Code Path | Paired Test / Gate Script | Oracle / Fixture Proof | Status |
|---|---|---|---|---|
| **Zero-Float Decimal & Allocation (`E1–E4`, `E11`)** | `core/money/index.ts` (Decimal.js + BigInt largest-remainder allocator) | `core/money/money.test.ts` + `scripts/money-ast.mjs` | `fixtures/oracles/allocation/allocation_oracles.json` (10k cases exact) | `VERIFIED` |
| **Fiscal Calendars & NRF 2024–2028 (`E9`)** | `core/calendar/index.ts` | `core/calendar/calendar.test.ts` | `fixtures/oracles/calendar/nrf-*.json` (incl. 2028 W53) | `VERIFIED` |
| **A1–A5 Statement Articulation & EBITDA (`E5–E7`)** | `core/statements/index.ts`, `core/invariants/index.ts`, `core/variance/index.ts` | `core/statements/statements.test.ts`, `core/variance/variance.test.ts` | `fixtures/oracles/expected/corpus_expected.json` (`0.00` tie-out) | `VERIFIED` |
| **Tamper-Evident Audit Chain (`D7`, `P11`)** | `core/audit/index.ts` (pure FIPS 180-4 SHA-256 canonical JSON) + `gl_line` immutability triggers | `core/audit/audit.test.ts`, `server/db/schema.test.ts` | Hand-computed SHA-256 vectors + negative mutation triggers | `VERIFIED` |
| **Tenant Isolation & DB Constraints (`D1–D9`, `SEC2`)** | Composite `(company_id, ...)` FKs + `requireCompanyActor` | `server/db/schema.test.ts`, `server/server.test.ts` | Tenant A vs Tenant B isolation suite (`WI-0041`) | `VERIFIED` |
| **Close Locks & 28 Exceptions (`CLS1–4`, `EXC-001..028`)** | `db/migrations/0005`..`0006`, `core/close/index.ts`, `core/exceptions/index.ts` | `core/close/close.test.ts`, `core/exceptions/exceptions.test.ts`, `server/server.test.ts` | `fixtures/oracles/exceptions/exceptions_oracle.json` (100% recall, 0 FP) | `VERIFIED` |
| **ASC 830 FX Consolidation (`FX1–FX5`)** | `db/migrations/0007_m3_consolidation.sql`, `core/consolidation/index.ts` | `core/consolidation/consolidation.test.ts`, `server/server.test.ts` | `fixtures/oracles/consolidation/consolidation_oracle.json` (`97560.00`, CTA `1400.75`, NCI `4000.00`) | `VERIFIED` |
| **AI Safety Kernel (`WI-0048A`: `AI1–7`, `PINJ1–3`, `MG1–4`)** | `core/ai/index.ts`, `shared/ai.ts` | `core/ai/ai.test.ts` | `fixtures/oracles/ai/ai_eval_oracle.json` (redaction, 100% injection block, NLQ >=95%) | `VERIFIED` |
| **AI Backend Chokepoint & Approval Filter (`WI-0048B`)** | `db/migrations/0008`, `server/ai/chokepoint.ts`, `server/db/repositories/ai.ts`, `server/app.ts` | `server/db/schema.test.ts`, `server/server.test.ts`, `server/export/boardPack.test.ts` | Open defects `FD-001`–`FD-004` (`WI-R2`) | `EXISTS_UNVERIFIED` |
| **AI Panel UI (`WI-0048C`)** | `src/api/client.ts`, `src/components/AiIntelligencePanel.tsx`, `src/pages/StatementsPage.tsx` | `src/planning.test.tsx`, `src/spine.test.tsx` | Pending `WI-R6` (`FD-005`) | `NOT_STARTED` |
| **Deterministic Plan of Record & Gate Registry (`DEC-027`)** | `docs/SCOPE_REGISTER.md`, `scripts/generate-work-plan.mjs`, `docs/WORK_PLAN.{md,csv}` | `node scripts/generate-work-plan.mjs --check`, `scripts/gates.test.ts` | Byte-identical SHA-256 check across `59` gate sets / `163` items | `VERIFIED` |

---

## §3 · Master 59-Gate Registry Status Snapshot

- **52 Constitutional Gate Families** (`S`, `D`, `E`, `C`, `P`, `P0`, `PR`, `G`, `U`, `Q`, `SEC`, `AI`, `L`, `CON`, `JOB`, `CC`, `FC`, `RPT`, `FX`, `AIF`, `OBS`, `COL`, `API`, `PRV`, `ONB`, `RES`, `TST`, `BIL`, `DOC`, `GOV`, `TMP`, `LOC`, `PINJ`, `MG`, `AID`, `CLS`, `NAR`, `LIN`, `RETN`, `WH`, `SOX`, `DSR`, `GEO`, `SECP`, `VER`, `LIC`, `REL`, `STATE`, `MOB`, `OPS`, `INT`, `PE`) + **7 Extended Enterprise Gate Families** (`VERT`, `BI`, `EXT`, `UX`, `AI_EXT`, `TASTE`, `OMNI`) = **59 / 59 Families Registered**.
- **Fully Enforced in Sandbox `npm run verify` Today**: `S1–6, S8`, `D1–9`, `E1–11`, `C1–10`, `P1–8`, `P01–04`, `PR1–8`, `G1–8, G10`, `U1–6, U8–9`, `SEC1–5, SEC7, SEC9`, `CON1–5`, `JOB1–4`, `CC1–2`, `FC1–3`, `RPT1–4`, `FX1–5`, `COL1–3`, `ONB1–3`, `DOC1–3`, `GOV1–3`, `TMP1–4`, `LOC1–4`, `CLS1–4`, `VER1–3`, `LIC1–3`, `INT1–13`, `PE1–5`.
- **Partially Enforced / Wave 0 Stabilization**: `AI1–8`, `AIF1–4`, `PINJ1–3`, `MG1–4`, `AID1–4`, `NAR1–4`, `SEC6, SEC10`, `TASTE1–4` (closing in `WI-R2`, `WI-R3`, `WI-R6`, `WI-R7`).
- **Scheduled Across Waves 1–9**: `CC3`, `LIN1–3`, `FC4`, `RETN1–3`, `WH1–3`, `SOX1–4`, `DSR1–3`, `GEO1–3`, `SECP1–3`, `API1–4`, `PRV1–4`, `RES1–3`, `TST2, TST4`, `BIL1–3`, `OBS1–4`, `REL1–3`, `STATE1–4`, `MOB1–3`, `OPS1–4`, `L1–8`, `VERT1–3`, `BI1–3`, `EXT1–4`, `UX1–3`, `AI_EXT1–3`, `OMNI1–3`.

---

## §4 · Unmet `OWNER` & `EXTERNAL` Gates (Accountability Ledger)

> Agents NEVER mark `OWNER` or `EXTERNAL` items complete (`ORCHESTRATOR PROMPT v2 §A6`).

| ID | Wave | Class | Gate(s) | Action Required | External / Owner Lead Time | Blocking Condition |
|---|---|---|---|---|---|---|
| `WI-0057-EXT` | `WAVE-3` | `EXTERNAL` | `EXT3` | Submit Office.js Excel add-in to Microsoft AppSource validation | 2–4 weeks | Owner MS Partner Center account + signed manifest (`WI-0057B`) |
| `WI-0058-EXT` | `WAVE-3` | `EXTERNAL` | `EXT3` | Google Workspace Marketplace OAuth scope verification & CASA assessment | 2–6 weeks | GCP OAuth verification + verified domain (`WI-0058B`) |
| `WI-0059-OWN` | `WAVE-3` | `OWNER` | `Q1, Q3, GOV3` | Owner sign-off on `docs/m3-gate-review.md` & design partner beta | Immediate post-`WI-0059` | Completion of M3 Waves 0–3 |
| `WI-0065-EXT` | `WAVE-5` | `OWNER` | `SEC1, L2` | Live Okta/Azure AD/Google IdP SSO tenant setup & test handshake | 1–2 weeks | Identity Platform config + `WI-0065B` |
| `WI-0069-OWN` | `WAVE-6` | `OWNER` | `BIL1, L5` | Live Stripe merchant account, pricing SKUs, tax & webhook secret | 1–2 weeks | Legal entity + Stripe onboarding + `WI-0069C` |
| `WI-0075-EXT` | `WAVE-6` | `EXTERNAL` | `SECP3, SEC7` | Independent CPA SOC 2 Type II audit report | 3–6 months observation | CPA firm engagement + observation window |
| `WI-0076-EXT` | `WAVE-6` | `EXTERNAL` | `L2, SECP1–2` | Third-party gray-box penetration test & clean re-test letter | 2–4 weeks | Security firm contract post-`WI-0074` |
| `WI-0077-OWN` | `WAVE-6` | `OWNER` | `L3, L7–8, RES1, SEC8` | Live Neon PITR restore drill + Cloud Run rollback + prod synthetic smoke | 1–3 days | Production Cloud Run & Neon credentials |
| `WI-0078-OWN` | `WAVE-6` | `OWNER` | `L1, L5–6, AID4` | Publish Terms/Privacy/DPA/AI Advisory Terms + first paying customers | 2–4 weeks | Legal review + `WI-0075-EXT`..`WI-0077-OWN` |
| `WI-0080-EXT` | `WAVE-7` | `EXTERNAL` | `EXT3` | SAP ICC OData Certification & Oracle/NetSuite BFN partner review | 6–12 weeks | Partner program fees & test harness (`WI-0080B`) |
| `WI-0087-EXT` | `WAVE-8` | `EXTERNAL` | `MOB2, EXT3` | Apple App Store & Google Play Console developer binary review | 2–4 weeks | Owner Apple/Google developer accounts (`WI-0087B`) |
| `WI-0088-OWN` | `WAVE-8` | `OWNER` | `Q1, GOV3` | Owner sign-off on `docs/m5-gate-review.md` unlocking M6 | Immediate post-`WI-0088` | Completion of M5 Waves 7–8 |
| `WI-0093-OWN` | `WAVE-9` | `OWNER` | `VERT3, LIC3` | Commercial benchmark partner data licensing contracts | 4–8 weeks | Owner business development agreements (`WI-0093B`) |
| `WI-0094-OWN` | `WAVE-9` | `OWNER` | `L1–8, SECP1–3, EXT3` | Final owner `PRODUCT-COMPLETE` GA sign-off | After all external certs | `WI-0094` + every `OWNER` & `EXTERNAL` item |

---

## §5 · Ranked Architectural & Security Risk Hotspots (Top Focus for Phase C)

1. **`WI-0048B` AI Chokepoint & Rate-Limit State (`server/app.ts`, `server/ai/chokepoint.ts`, `server/db/repositories/ai.ts`)** — Ranked #1 because it is unverified on disk with `currentRequestCount: 0` (`FD-001`), wrong statement map index (`FD-002`), and missing `checkEgressPolicy` (`FD-004`). Targeted by Wave 0 `WI-R2`.
2. **`scripts/work-integrity.mjs` (`S-DEBUG` & Cut-Line Rules)** — Ranked #2 because `console.error`/`console.warn`/`console.debug` were not caught by `S-DEBUG` (`FD-003`), and `'capex'`/`'treasury'` remain intentionally guarded in `OUT_OF_PHASE_NAMES` until Neon issues `DEC-028`/`DEC-029` pre-Wave-1. Targeted by `WI-R3`.
3. **One-Engine Law vs. Future Modules (`core/modules/*` -> `core/planning`)** — Ranked #3 because every vertical planning module (CapEx, Cash/Treasury, Sales, SaaS, Profitability, LRP, M&A) must compile onto `/core/planning` + `/core/statements` without parallel calculators.
4. **Multi-Tenant Composite Isolation (`requireCompanyActor` + SQL composite FKs)** — Ranked #4 across every HTTP handler and BI/Dimension RBAC slice (`WI-0064A`, `WI-0082A`).
5. **Two-Way Spreadsheet & Workflow Concurrency (`expectedVersion`, `Idempotency-Key`, Period Locks)** — Ranked #5 because `409 MODEL_VERSION_LOCKED` / `409 PERIOD_LOCKED` / SOX SoD must fail closed server-side regardless of client add-in state (`WI-0057A`, `WI-0058A`, `WI-0066B`).

---

## §6 · Adversarial Phase C Audit Test Checklist (32 Verification Vectors)

Phase C reviewers (`arena.ai/agent` + Claude) should probe each vector directly against `HEAD` + Postgres + Chromium:

| # | Attack / Verification Vector | Expected Proof / Behavior |
|---|---|---|
| 1 | Money float leakage across `/core`, `/shared`, `/server`, `/src` | `scripts/money-ast.mjs` exits 0; zero `Math.abs`, `parseFloat`, `.toFixed` on money |
| 2 | Negative GL Trial Balance unbalanced posting | DB `CONSTRAINT TRIGGER` rejects multi-line entry with non-zero sum (`D3`) |
| 3 | Mutation of committed `gl_line` or `audit_log` row | PostgreSQL trigger aborts `UPDATE`/`DELETE` (`D7`, `P11`) |
| 4 | Budget CSV submitted to `/imports` (`kind: 'budget'`) | Server returns `422 VALIDATION_FAILED`; `gl_line` row count unchanged (`WI-0024`) |
| 5 | Cross-tenant ID tampering (Tenant A actor reads/writes Tenant B IDs) | Every route returns `403 TENANT_FORBIDDEN` (`SEC2`, `WI-0041`) |
| 6 | Forged / expired bearer JWT or cookie | Returns `401 TOKEN_INVALID` / `SESSION_REQUIRED`; prod refuses missing verifier (`SEC1`) |
| 7 | Largest-remainder cent split across 10,000 random prime denominators | `sum(allocated) === pool` exact; zero `0.01` drift (`E4`) |
| 8 | NRF 52/53 fiscal calendar year `2028` Week 53 lookup | Exact alignment to `fixtures/oracles/calendar/` (`E9`) |
| 9 | Re-importing identical vs modified `source_hash` GL batch | Identical re-import idempotent; modified hash flips old batch `replaced` atomically (`D5`) |
| 10 | Negative revenue/EBITDA variance & `0/0` / `x/0` BvA matrix | `0/0 -> "0"`, `x/0 -> "n/m"`, favorability matches account normal balance (`E7`) |
| 11 | Trial balance Drill-to-Source mismatch simulation | Drawer catches sum divergence and surfaces synchronous `#DRILL` error (`G6`, `U4`) |
| 12 | Export tie-out audit (`JSON` == `.xlsx` == `.pdf` == `.pptx`) | Automated OpenXML `<a:t>`, `xlsx` parser, and PDF stream check match exact (`E10`, `U5`) |
| 13 | Cyclic planning driver graph (`A -> B -> A`) | `core/planning` rejects deterministically before persistence (`FC1`) |
| 14 | Workforce plan commit into Rolling Forecast & BvA | Workforce costs compile into `plan_line` without separate ledger (`WI-0035`) |
| 15 | Stale `expectedVersion` approval / spreadsheet update | Returns `409 MODEL_VERSION_LOCKED` without mutating version (`CC1`) |
| 16 | Approval transition on locked period (`hard_closed`) | GL / connector / rectification writes rejected `409 PERIOD_LOCKED` unless owner unlock (`CLS3`) |
| 17 | Planted 28-rule control errors (`EXC-001`..`EXC-028`) + clean corpus | 100% recall on planted batch, 0 false positives on clean corpus (`WI-0046`) |
| 18 | Multi-entity ASC 830 CTA & Intercompany Elimination | Consolidated BS `A = L + E` imbalance `0.00`, CTA `1400.75`, NCI `4000.00` (`FX1–FX4`) |
| 19 | Prompt injection payload embedded in GL memo / CoA description | Delimiters stripped/neutralized; golden injection suite 100% blocked (`PINJ1–PINJ3`) |
| 20 | Gemini egress attempted when `aiEnabled = false` OR blocked host | `LLM_EGRESS_BLOCKED` before network call; deterministic fallback runs cleanly (`AI1`, `AI6`) |
| 21 | AI response containing fabricated number not in whitelisted facts | `validateCitedOutput` rejects with `AI_UNCITED_NUMERAL` (`AI7`) |
| 22 | Per-company AI hourly rate limit exhaustion (`ai_egress_audit`) | `(limit + 1)` request returns `429 RATE_LIMITED` (`AI8` after `WI-R2`) |
| 23 | AI `ai_draft` commentary exported to Board Pack | `ai_draft` excluded; only `approved`/`locked` commentary appears (`NAR2` after `WI-R2`) |
| 24 | Raw PII / email / SSN / key inside AI prompt payload | Redacted byte-for-byte before egress with reversible token map verified (`AI2`) |
| 25 | Client bundle size & zero `@google/genai` or API keys in `/src` | Production build <250KB gzip (`Q5`); `secret-scan.mjs` exits 0 (`SEC3`) |
| 26 | Single-`h1` & 7-route invariant (`DEC-015`) | Only 7 routes exist; tabs use `?tab=` query strings; 1 `<h1>` per route (`U1`) |
| 27 | `ar-SA` RTL + `pseudo` locale + `JPY`/`KWD`/`USD` precision | Zero hardcoded UI strings (`LOC1`), `dir="rtl"` clean (`LOC3`), `0/3/2` decimal match (`LOC2`) |
| 28 | Data-only vertical packs (`seed_sql` rejection check) | Executable SQL inside pack manifest rejected with `422` (`P23`, `VERT1`) |
| 29 | `SPEC.md` -> `/docs/user-guide/` & `SCOPE_REGISTER` -> `WORK_PLAN` parity | Both `--check` scripts exit 0; double `--write` byte-identical (`DOC2`, `DEC-027`) |
| 30 | Banned unverified claim phrases in `README.md` / `SPEC.md` | `readme-claims.mjs` and `generate-docs.mjs` fail on planted claims, exit 0 cleanly (`INT12`) |
| 31 | Work-integrity scanner on planted `TODO` / dead `<button>` / empty `catch` / skip / `console.error` | `work-integrity.mjs` fails non-zero on each violation and exits 0 on repo (`INT2–INT7`, `WI-R3`) |
| 32 | GitHub Actions CI run logs parity (`npm run verify` + Playwright + Neon parity) | Inspect actual CI logs (not badge) verifying zero skipped gates & `< 60s` runtime (`S2`, `Q1`) |
