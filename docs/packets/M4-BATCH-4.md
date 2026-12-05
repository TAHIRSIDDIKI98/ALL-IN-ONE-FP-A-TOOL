# Dispatch Packet — `M4-BATCH-4` (Wave 5–6: `WI-0068A`, `WI-0068B`, `WI-0069A`, `WI-0069B`, `WI-0069C`)

- **Role**: Executor (**Gemini 3.5 Flash-Lite**) · **Playbook**: `docs/EXECUTOR_PLAYBOOK.md`
- **Pre-Staged by Neon (`S-007`)**: Tables `subscription_state`, `usage_meter_event` (`0024`) are ALREADY unlocked in `scripts/schema-scope.mjs`; golden oracle `/fixtures/oracles/billing/entitlements_oracle.json` is ALREADY committed!
- **Status on Finish**: Mark each completed WI **`EXISTS_UNVERIFIED`** in `TASKBOARD.md` (NEVER `VERIFIED`).
- **Next Batch Immediately After**: `docs/packets/M4-BATCH-5.md` (`WI-0070A`..`WI-0072`). *(Skip `WI-0069-OWN` — OWNER gate!)*

---

## §WI-0068A · Structured `request_id` Tracing & FinOps Cost Tracker (`OBS1–OBS4`)
1. **Create `shared/observability.ts`**, pure **`core/ops/observability.ts`** (export from `core/index.ts`), and colocated **`core/ops/observability.test.ts`**:
   - `redactStructuredLogEntry(entry: Record<string, unknown>)`: recursively masks keys matching `/secret|token|password|authorization|prompt|gl_line|amount|balance|email|ssn/i` with `"[REDACTED]"` (`OBS1`) and returns `{ sanitized, redactedKeys }`.
   - `evaluateFinOpsBudget({ monthlySpendUsd, monthlyBudgetUsd, warnRatio })`: uses `parseDecimal` from `../money/index.js` (zero float math!) returning `{ status: 'ok' | 'warning' | 'exceeded', utilizationPct: string, alertTriggered: boolean }`.
2. **Update `server/app.ts`**:
   - Add middleware attaching `X-Request-Id` (reuses valid incoming header or `randomUUID()`) to every HTTP response and `req` context; optional `onStructuredLog?: (entry: Record<string, unknown>) => void` hook on `createApp` emitting redacted JSON entries (NEVER call `console.log`!).
   - Mount `GET /api/companies/:companyId/ops/finops` (any member -> returns current AI egress count + Decimal cost estimate + FinOps budget status).
3. **Tests**: `core/ops/observability.test.ts`, `server/server.test.ts` (`WI-0068A`: `X-Request-Id` header echoed, structured log redacts secrets/prompts, FinOps threshold alert fires).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/ops/observability.test.ts && npx vitest run server/server.test.ts -t "WI-0068A" && npm run verify:fast`.

---

## §WI-0068B · Dual-Key JWT Rotation Rehearsal (`server/auth/session.ts`)
1. **Read**: `server/auth/session.ts` and `server/auth/session.test.ts`.
2. **Update `server/auth/session.ts`**:
   - Add `createRotatingTokenVerifier(keys: ReadonlyArray<{ kid: string; secret: string; active: boolean }>)`: signs tokens tagged with `kid` using the active key, verifies tokens against ANY key currently in the ring (overlap window), and rejects tokens whose `kid` was retired (`401 TOKEN_INVALID`).
3. **Extend `server/auth/session.test.ts`**:
   - Add `"WI-0068B key rotation rehearsal"` proving: (1) token signed with `kid-1` verifies cleanly; (2) adding `kid-2` as active keeps `kid-1` valid during overlap while minting `kid-2` tokens; (3) retiring `kid-1` rejects old `kid-1` tokens while `kid-2` stays valid.
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run server/auth/session.test.ts && npm run verify:fast`.

---

## §WI-0069A · Billing & Entitlements Core + API (`0024_m4_billing.sql`)
1. **Read**: `fixtures/oracles/billing/entitlements_oracle.json`.
2. **Create `db/migrations/0024_m4_billing.sql`**:
   - Table `#61 subscription_state`: `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `tier text NOT NULL DEFAULT 'starter' CHECK (tier IN ('starter', 'growth', 'enterprise'))`, `status text NOT NULL DEFAULT 'active' CHECK (status IN ('trialing', 'active', 'past_due', 'canceled'))`, `stripe_customer_id text`, `stripe_subscription_id text`, `current_period_end timestamptz`, `cancel_at_period_end boolean NOT NULL DEFAULT false`, `updated_at timestamptz NOT NULL DEFAULT now()`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`, `UNIQUE (company_id)`.
   - Table `#62 usage_meter_event`: `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `meter_key text NOT NULL CHECK (meter_key IN ('seats', 'entities', 'ai_calls', 'api_calls'))`, `quantity integer NOT NULL CHECK (quantity >= 0)`, `idempotency_key text NOT NULL`, `recorded_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`, `UNIQUE (company_id, idempotency_key)`. (**ZERO FKs to `gl_entry`/`gl_line` (`BIL3`)!**)
   - Register `'0024_m4_billing.sql': "SELECT to_regclass('public.subscription_state') AS reg"` in `server/db/migrate.ts`, update `shared/privacy.ts` for `#61–#62`, & run `npx tsx scripts/schema-parity.ts --update`.
3. **Create `shared/billing.ts`**, pure **`core/ops/billing.ts`** (export from `core/index.ts`), and colocated **`core/ops/billing.test.ts`**:
   - `TIER_LIMITS` & `evaluateEntitlement({ tier, status, feature })` matching `fixtures/oracles/billing/entitlements_oracle.json` 100%!
   - Test EVERY case in `entitlements_oracle.json` inside `core/ops/billing.test.ts`.
4. **Create `server/db/repositories/billing.ts`** & wire **`server/app.ts`**:
   - `getSubscriptionState`, `upsertSubscriptionState`, `recordUsageMeterSafe` (wraps insert in `try/catch` returning `{ ok: false, errorCode }` so metering failures NEVER block GL/core writes `BIL2`!), `assertCompanyEntitled` (`403 ENTITLEMENT_REQUIRED` / `403 SUBSCRIPTION_INACTIVE`).
   - Mount `GET /api/companies/:companyId/billing`, `PUT /api/companies/:companyId/billing/subscription` (`owner` only, `audit_log`), `POST /api/companies/:companyId/billing/check` (checks feature entitlement).
5. **Tests**: `core/ops/billing.test.ts`, `shared/privacy.test.ts`, `server/db/schema.test.ts` (`0024`), `server/server.test.ts` (`WI-0069A`).
6. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/ops/billing.test.ts shared/privacy.test.ts server/db/schema.test.ts && npx vitest run server/server.test.ts -t "WI-0069A" && npm run verify:fast`.

---

## §WI-0069B · Signed Stripe Webhook Verifier & Portal Route
1. **Create `server/billing/stripe.ts`**:
   - `signStripePayload(rawBody: string, secret: string, timestamp: number): string` (helper for tests) and `verifyStripeWebhookSignature({ rawBody, signatureHeader, secret, toleranceSeconds = 300, nowEpochSeconds })` using `createHmac('sha256', secret)` + `timingSafeEqual`.
2. **Update `server/app.ts`**:
   - `POST /api/billing/webhooks/stripe`: verifies `Stripe-Signature` header (`401 STRIPE_SIGNATURE_INVALID` if missing/tampered/expired), handles `customer.subscription.updated`, `customer.subscription.deleted`, and `charge.refunded` idempotently, updates `subscription_state` (`cancel_at_period_end` / `canceled`), appends `audit_log`.
   - `POST /api/companies/:companyId/billing/portal` (`owner` only -> returns portal session descriptor `{ url, returnUrl, mode: 'sandbox_portal' }`; non-owners `403`).
3. **Tests**: `server/server.test.ts` (`WI-0069B`: valid signed webhook updates tier/cancel, tampered signature -> `401`, replay idempotent).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run server/server.test.ts -t "WI-0069B" && npm run verify:fast`.

---

## §WI-0069C · Billing & Usage Panel UI (`/setup`)
1. **Update `src/api/client.ts`**: add `getBillingOverview`, `updateBillingSubscription`, `createBillingPortalSession`.
2. **Create `src/components/BillingPanel.tsx`** and mount inside **`src/pages/CompanySetupPage.tsx`** (`DEC-015`): shows current tier, seat/AI usage meters (`tabular-nums`), explicit cancellation & refund policy notice (`L5`), read-only for non-owners, ZERO fake credit card inputs, zero `.rounded-full` pills, 5 UI states.
3. **Tests**: `src/api/client.test.ts`, `src/spine.test.tsx` (`WI-0069C`).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run src/api/client.test.ts src/spine.test.tsx && npm run verify:fast`.
