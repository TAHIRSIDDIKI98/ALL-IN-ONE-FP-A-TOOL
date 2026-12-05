# Dispatch Packet — `M4-BATCH-5` (Wave 6: `WI-0070A`, `WI-0070B`, `WI-0071`, `WI-0072`)

- **Role**: Executor (**Gemini 3.5 Flash-Lite**) · **Playbook**: `docs/EXECUTOR_PLAYBOOK.md`
- **Pre-Staged by Neon (`S-007`)**: Tables `api_key`, `webhook_subscription`, `webhook_delivery`, `feature_flag` (`0025`) are ALREADY unlocked in `scripts/schema-scope.mjs`!
- **Status on Finish**: Mark each completed WI **`EXISTS_UNVERIFIED`** in `TASKBOARD.md` (NEVER `VERIFIED`).
- **Next Batch Immediately After**: `docs/packets/M4-BATCH-6.md` (`WI-0073`, `WI-0074`).

---

## §WI-0070A · Public API v1, HMAC Webhooks, Feature Flags & OpenAPI 3.1 (`0025_m4_api_webhooks.sql`)
1. **Create `db/migrations/0025_m4_api_webhooks.sql`** (brings total to `66` tables!):
   - `#63 api_key`: `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `name text NOT NULL`, `key_prefix text NOT NULL`, `key_hash text NOT NULL UNIQUE`, `scopes jsonb NOT NULL DEFAULT '["read:statements"]'::jsonb`, `created_by uuid NOT NULL REFERENCES app_user(id)`, `revoked_at timestamptz`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`.
   - `#64 webhook_subscription`: `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `url text NOT NULL`, `events jsonb NOT NULL DEFAULT '["import.committed"]'::jsonb`, `secret_hash text NOT NULL`, `status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused'))`, `created_by uuid NOT NULL REFERENCES app_user(id)`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`.
   - `#65 webhook_delivery`: `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `subscription_id uuid NOT NULL`, `event_type text NOT NULL`, `payload_sha256 text NOT NULL`, `signature_header text NOT NULL`, `status text NOT NULL CHECK (status IN ('delivered', 'failed'))`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`, `FOREIGN KEY (company_id, subscription_id) REFERENCES webhook_subscription(company_id, id) ON DELETE CASCADE`.
   - `#66 feature_flag`: `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `flag_key text NOT NULL`, `enabled boolean NOT NULL DEFAULT false`, `updated_by uuid NOT NULL REFERENCES app_user(id)`, `updated_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`, `UNIQUE (company_id, flag_key)`.
   - Register `'0025_m4_api_webhooks.sql': "SELECT to_regclass('public.api_key') AS reg"` in `server/db/migrate.ts`, update `shared/privacy.ts` for `#63–#66`, & run `npx tsx scripts/schema-parity.ts --update`.
2. **Create `shared/publicApi.ts`**, pure **`core/ops/webhooks.ts`** (export from `core/index.ts`), and colocated **`core/ops/webhooks.test.ts`**:
   - `buildCanonicalWebhookMessage(timestamp: number, payloadJson: string): string` (`${timestamp}.${payloadJson}`), `evaluateFeatureFlag(flags, key, defaultValue = false): boolean` (off-state parity `API4`).
3. **Create `server/db/repositories/publicApi.ts`** & wire **`server/app.ts`**:
   - Show-once API key minting (`ofpa_live_<randomHex>`, returns raw token ONCE on POST, stores ONLY SHA-256 `key_hash` in DB `SEC4`).
   - Developer admin routes (`owner` writes, `audit_log`): `GET/POST /api/companies/:companyId/developer/keys`, `DELETE .../developer/keys/:id`, `GET/POST .../developer/webhooks`, `POST .../developer/webhooks/:id/ping` (computes real HMAC-SHA256 signature & logs `webhook_delivery`), `GET/PUT .../developer/flags`.
   - Public `/v1/*` routes authenticated via `X-API-Key` header (verifies SHA-256 hash & unrevoked key, company-scoped!): `GET /v1/trial-balance`, `GET /v1/statements`, `GET /v1/webhooks`, `GET /v1/flags` (zero breaking changes to `/api/*`).
4. **Create `/docs/openapi/v1.json`**: valid OpenAPI `3.1.0` JSON listing all 4 `/v1/*` paths (`API1`), asserted in `server/server.test.ts`.
5. **Tests**: `core/ops/webhooks.test.ts`, `shared/privacy.test.ts`, `server/db/schema.test.ts` (`0025`), `server/server.test.ts` (`WI-0070A`).
6. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/ops/webhooks.test.ts shared/privacy.test.ts server/db/schema.test.ts && npx vitest run server/server.test.ts -t "WI-0070A" && npm run verify:fast`.

---

## §WI-0070B · API Keys, Webhooks & Feature Flags UI (`/setup`)
1. **Update `src/api/client.ts`**: add `listApiKeys`, `createApiKey`, `revokeApiKey`, `listWebhooks`, `createWebhook`, `pingWebhook`, `listFeatureFlags`, `setFeatureFlag`.
2. **Create `src/components/ApiWebhooksPanel.tsx`** and mount inside **`src/pages/CompanySetupPage.tsx`** (`DEC-015`): show-once raw API token reveal panel with `"Dismiss token"` (never re-displayed after dismiss), webhook registration + `"Send Test Ping"` showing signed HMAC receipt, feature flag toggle table, zero `.rounded-full` pills, 5 UI states.
3. **Tests**: `src/api/client.test.ts`, `src/spine.test.tsx` (`WI-0070B`).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run src/api/client.test.ts src/spine.test.tsx && npm run verify:fast`.

---

## §WI-0071 · PWA Offline Read-Only Cache & Optimistic Conflict Rollback (`STATE3`)
1. **Create `/public/manifest.webmanifest`** (valid PWA manifest with name `"OneFP&A"`, `display: "standalone"`, `start_url: "/"`) and link `<link rel="manifest" href="/manifest.webmanifest" />` in **`/index.html`**.
2. **Create `/public/sw.js`**: minimal safe Service Worker caching ONLY `GET` requests to `/api/companies/.../statements` and static shell assets; NEVER intercepts or fakes `POST`/`PUT`/`PATCH`/`DELETE` mutations (`MOB1`).
3. **Create `/src/state/offlineGuard.ts`** + **`/src/state/offlineGuard.test.ts`**:
   - Pure `resolveOfflineMutationGuard(isOnline: boolean)` -> blocks writes when `!isOnline` with `"Offline — read-only cached view; edits disabled"`.
   - Pure `resolveOptimisticConflictRollback({ draftValue, serverValue, errorCode })` -> when `errorCode === 'MODEL_VERSION_LOCKED'` (`409`), rolls back `draftValue` to `serverValue` and returns explicit conflict notice (`STATE3`).
4. **Mount offline banner** in `src/components/SpineShell.tsx` (or `StatementsPage.tsx`) when offline.
5. **Tests**: `src/state/offlineGuard.test.ts`, `src/planning.test.tsx` (`WI-0071 STATE3`), `src/spine.test.tsx` (`WI-0071 PWA`).
6. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run src/state/offlineGuard.test.ts src/planning.test.tsx src/spine.test.tsx && npm run verify:fast`.

---

## §WI-0072 · Chaos Failure-Injection Suite & Incident Drill Runbook
1. **Extend `server/server.test.ts`** with `"WI-0072 chaos failure injection"` testing:
   - AI kill-switch ON (`aiEnabled = false`) -> AI route refuses egress cleanly (`LLM_EGRESS_BLOCKED`) while GL import, trial balance, statements, and planning remain 100% functional (`RES3`).
   - Forced billing metering failure -> `recordUsageMeterSafe` isolates error without blocking GL commit (`BIL2`).
   - Failed/malformed import rollback -> zero partial `gl_line` rows committed (`JOB2`).
2. **Create `/docs/runbooks/m4-incident-drills.md`**: document the executed chaos test scenarios, AI kill-switch toggle steps, key-rotation rollback steps, and recovery verification commands (`OPS2`).
3. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run server/server.test.ts -t "WI-0072" && npm run verify:fast`.
