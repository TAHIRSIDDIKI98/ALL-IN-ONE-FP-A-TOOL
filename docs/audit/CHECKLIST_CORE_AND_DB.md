# Brutal Audit Checklist — Part 1: Core Financial Kernel, Oracles & Database (`docs/audit/CHECKLIST_CORE_AND_DB.md`)

> Execute EVERY section systematically. Do not skim or trust existing green tests—try to **break** every function, trigger, constraint, and repository with adversarial inputs.

---

## 1. Pure Financial Kernel (`/core/**` — 53 Files) & Shared Contracts (`/shared/**`)

### 1.1 Zero-Float & Decimal Precision Torture Tests (`core/money/*`)
- [ ] **AST & Manual Float Audit**: Search `core/` and `server/` for any `Number(`, `parseFloat(`, `*`, `/`, `+`, `-` operating on money, percentages, FX rates, quantities, headcount salaries, capex depreciation, tax rates, or share counts. Confirm `decimal.js` is used with `Decimal.ROUND_HALF_UP` everywhere.
- [ ] **Multi-Currency Scale Edge Cases**:
  - `USD` / `EUR` (scale `2`), `JPY` / `KRW` (scale `0`), `KWD` / `BHD` (scale `3`).
  - Inputs with excessive decimal places (e.g., `100.123` for USD, `100.5` for JPY), leading/trailing whitespace, accounting parentheses `(1,234.56)`, commas, scientific notation (`1e-7`, `1e21`), `-0.00`, `NaN`, `Infinity`, empty string, non-numeric junk, and 18+ digit institutional amounts (`999999999999999.99`).
- [ ] **Largest-Remainder Allocation (`core/money/allocate.ts`)**:
  - Split `100.00` by `[1, 1, 1]` -> must sum to exact `100.00` (`33.34, 33.33, 33.33` or deterministic tie-break matching oracle).
  - Split `-100.00` (negative totals), `0.00` (zero total), `0.01` across 5 buckets, `JPY` `100` by `[1, 1, 1]`, zero-weight buckets, all-zero weights (must reject cleanly, never divide by zero or return `NaN`), and negative weights.
- [ ] **Zero-Drift Serialization**: Confirm canonical string storage (`6` decimal places where specified) never strips sign or loses trailing zeros on display (`serialize`).

### 1.2 Three-Statement Articulation, Calendars & CoA (`core/{statements,calendar,chart,mapping,import,budget,packs}`)
- [ ] **Natural-Sign Accounting**: Verify `core/statements/index.ts` NEVER uses `Math.abs()` to mask contra-revenue, negative EBITDA, negative gross margin, or sign reversals.
- [ ] **Balance Sheet Identity (`A = L + E`)**: Verify zero plug rows; imbalanced trial balance must be flagged/rejected, never silently plugged.
- [ ] **Indirect Cash Flow**: Beginning Cash + Operating + Investing + Financing == Ending Cash exact to minor unit; check working-capital delta sign conventions.
- [ ] **Leading-Zero Account Codes**: Confirm codes like `'01000'`, `'00420'` stay strings through CSV import, CoA merge/remap, statements, consolidation, Excel/Sheets export, and C# NDJSON bridge—never coerced to `1000` or `420`.
- [ ] **Fiscal Calendars (`core/calendar/index.ts`)**: Test standard 12-month, non-Jan fiscal starts, NRF 4-5-4, 4-4-5, 5-4-4, 13x4, leap years, and 53-week years against `fixtures/oracles/calendar/*`.
- [ ] **12 Vertical Industry Packs (`core/packs/index.ts`, `fixtures/packs/**`)**: Verify all 85 SHA-256 checksums, reject any `seed_sql` injection, verify every pack maps cleanly onto canonical `STATEMENT_LINE_MAP`.

### 1.3 Planning, Operating Models, Variance & Wave 12 Polish (`core/{planning,workforce,variance,montecarlo,consolidation,exceptions,metrics,modules/*}`)
- [ ] **Driver Plan & What-If Sensitivity Sliders (`core/planning/index.ts`, `WI-0107B`)**:
  - Audit `applySensitivityShocks`: test `-50%`, `0%`, `+50%`, out-of-bounds (`-51%`, `+51%`, `NaN`, `Infinity`), fractional percentages (`+12.5%`), negative base drivers, zero base drivers, JPY (scale 0), empty driver array, and missing/unknown categories.
  - Verify shocked delta (`shocked - baseline`) ties to exact minor unit and matches `fixtures/oracles/wave12/fpa_polish_oracle.json`.
- [ ] **Custom KPI Formula AST Evaluator (`core/metrics/index.ts`, `WI-0107C`)**:
  - **Adversarial Security Fuzzing**: Try `process.exit(1)`, `eval('1+1')`, `Function('return 1')()`, `__proto__`, `constructor`, `prototype`, `toString`, `valueOf`, `hasOwnProperty`, `globalThis`, `import('fs')`, template literals, semicolons, assignment `=`, bitwise ops, comments `/* */`, Unicode lookalikes, deeply nested parens `'('.repeat(500) + '1' + ')'.repeat(500)` (stack overflow / DoS), huge formula string (`100KB`), and `0 / 0`, `1 / (pl.revenue - pl.revenue)` (must return `null` + `'n/m'`, NEVER throw unhandled or return `Infinity`/`NaN`).
  - **Math Correctness**: Operator precedence (`a + b * c`), left-associative subtraction & division (`100 - 30 - 20 = 50`, `100 / 10 / 2 = 5`), unary minus (`-pl.cogs`, `-(pl.revenue - pl.cogs)`), whitespace variations, unknown identifiers (`UNKNOWN_IDENTIFIER`).
- [ ] **Operating Modules (`capex`, `treasury`, `sales`, `saas`, `profitability`, `lrp`, `ma`, `workforce`)**:
  - CapEx depreciation schedules (straight-line, salvage value, partial periods, disposal).
  - 13-Week Treasury (zero-inflow `n/m` runway guard, negative cash, debt covenant breach).
  - Sales quotas/commissions (tiered accelerators, clawbacks, mid-period ramps).
  - SaaS Cohorts (NRR, GRR capped `<= 100%`, Logo Churn, CAC, LTV:CAC, Magic Number, Rule of 40 — all divide-by-zero safe).
  - Multi-Entity Consolidation (`core/consolidation/index.ts`): ASC 830 average vs closing vs historical FX rates, CTA plug verification, intercompany elimination imbalance rejection, NCI minority interest calculation, ownership changes (`0041_ownership_history.sql`).
  - M&A Purchase Accounting (`core/modules/ma.ts`): Goodwill = Purchase Price - Fair Value Net Assets, bargain purchase, cap-table dilution, convertible/SAFE edge cases.
  - Monte Carlo (`core/montecarlo/index.ts`): Deterministic seed replay, 0-volatility collapse, negative iteration count / invalid triangular bounds (`min > mode` or `mode > max`) rejected.
- [ ] **Enterprise Governance Kernels**:
  - `core/compliance/sox.ts`: Preparer == Approver ALWAYS fails `SOX_SOD_VIOLATION` regardless of role rank (`owner` cannot self-approve!).
  - `core/compliance/residency.ts`: EU tenant blocked from US egress; region changes immutable once locked.
  - `core/benchmarks/index.ts`: Strict `k < 5` cohort suppression (never leak median/p25/p75 or individual outlier).
  - `core/marketplace/{ed25519,registry,payouts}.ts`: Verify real cryptographic Ed25519 signature rejection on 1-bit tampered manifest, scope escalation rejection, payout split zero-drift.
  - `core/plugins/sandbox.ts`: Verify deterministic plugin VM cannot access `process`, `globalThis`, `fs`, `fetch`, `Function`, `eval`, infinite loops (CPU/step cap), or memory bombs.
  - `core/integrations/index.ts`: Verify all ERP/HRIS/CRM/Billing/Bank/Warehouse normalizers reject unbalanced batches, unknown ISO-4217 currencies (`ZZZ`), excessive decimals, and missing required columns (`CONNECTOR_SCHEMA_DRIFT` / `WAREHOUSE_SCHEMA_DRIFT`).
  - `core/ops/{workspaceSync,desktopSync,distributions,billing,observability,webhooks}.ts`: Verify hash-only conflict detection (`last_write_wins` forbidden), 5-snapshot rolling retention ordering, PII/secret redaction in structured logs (`OBS1`, `SEC10`), and pure `core-purity` compliance.

---

## 2. Database Schema (`db/migrations/0001`–`0043`), Repositories (`server/db/`) & Rules

### 2.1 Schema, Constraints, Triggers & Freeze
- [ ] Verify exact table/view count matches `db/schema.snapshot.json`: **86 base SQL tables + 5 BI star-schema views**.
- [ ] Audit EVERY migration `0001`–`0043` for:
  - Missing `company_id` column or missing composite foreign key `(company_id, ref_id)` allowing cross-tenant row linking.
  - Missing `CHECK` constraints on enums, non-negative amounts/counts, or currency codes.
  - Deferred balanced-entry triggers (`gl_entry` / `gl_line`): test whether an unbalanced transaction can sneak through via `UPDATE`, `DELETE`, partial batch, or trigger ordering bug.
  - Concurrency guards (`0039_audit_concurrency_guards.sql`), SOX role alignment (`0040_sox_role_alignment.sql`), ownership history (`0041`), Stripe idempotency (`0042`), Wave 11 sync (`0043`).
  - Idempotency & replay safety when running migrations on fresh PGlite AND fresh PostgreSQL 15/16.

### 2.2 Multi-Tenant Repository Audit (`server/db/repositories/*.ts` — 46 Files)
- [ ] Inspect EVERY SQL query across all `46` repositories for:
  1. **SQL Injection**: Any template-literal interpolation (`${...}`) of user input in SQL text or `ORDER BY` / `LIMIT` / column names without strict allowlist.
  2. **Tenant Scoping (IDOR)**: Any `SELECT`, `UPDATE`, or `DELETE` filtering only by `id = $1` without `AND company_id = $2`.
  3. **Transaction Atomicity**: Multi-statement writes (import commit, journal reversal, DSR erasure, scenario commit, sync apply, billing update) MUST run inside a single DB transaction (`BEGIN`..`COMMIT` with `ROLLBACK` on error).
  4. **Audit Chain Integrity**: Every financial or security mutation calls `appendAuditLog` with a real `app_user.id` UUID (NEVER hardcoded `'system'`, `'admin'`, `'current-user'`, or unvalidated request body field), and `verifyCompanyAuditLog` stays valid before and after DSR PII erasure (`0023`).
  5. **Internal System Records**: `server/db/repositories/wave11Sync.ts` — confirm `listAiChatThreads` ALWAYS filters out `thread_id LIKE '__sys:%'` (and escapes `_` wildcard properly in SQL `LIKE`! **CHECK THIS**: in PostgreSQL SQL `LIKE '__sys:%'`, unescaped `_` matches ANY character—e.g. `absys:foo`! Check if `ESCAPE '\'` or `NOT LIKE '\_\_sys:%'` or `LEFT(thread_id, 6) <> '__sys:'` is used!).

### 2.3 Privacy Registry, Cloud SQL Drizzle & Firestore Rules
- [ ] `shared/privacy.ts` vs `db/schema.snapshot.json`: Verify 100% of tables and columns are classified and `shared/privacy.test.ts` catches any unclassified column.
- [ ] `src/db/{index,schema,users,drizzle.config}.ts`: Check for hardcoded credentials, unparameterized queries, missing connection pool limits/timeouts, or divergence between Drizzle schema and SQL migrations `0001`–`0043`.
- [ ] `firestore.rules`: Audit every `match` block for:
  - Missing `request.auth != null` or missing `request.auth.uid == userId`.
  - Missing document schema/size/field-type validation on `create`/`update`.
  - Accidental wildcard `allow read, write: if true` or overly broad collection group access.
  - Consistency with `src/services/cloudSyncService.ts` collection paths.
