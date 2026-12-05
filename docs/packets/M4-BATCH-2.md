# Dispatch Packet — `M4-BATCH-2` (Wave 5: `WI-0064A`, `WI-0064B`, `WI-0065A`, `WI-0065B`)

- **Role**: Executor (**Gemini 3.5 Flash-Lite**) · **Playbook**: `docs/EXECUTOR_PLAYBOOK.md`
- **Pre-Staged by Neon (`S-007`)**: Tables `dimension_access_policy` (`0020`) and `sso_provider_config` (`0021`) are ALREADY unlocked in `scripts/schema-scope.mjs`!
- **Status on Finish**: Mark each completed WI **`EXISTS_UNVERIFIED`** in `TASKBOARD.md` (NEVER `VERIFIED`).
- **Next Batch Immediately After**: `docs/packets/M4-BATCH-3.md` (`WI-0066A`..`WI-0067C`). *(Skip `WI-0065-EXT` — OWNER gate!)*

---

## §WI-0064A · Dimension-Level Row Security Core & API (`0020_m4_dim_rbac.sql`)
1. **Create `db/migrations/0020_m4_dim_rbac.sql`**:
   - Table `#56 dimension_access_policy`: `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE`, `dimension_kind text NOT NULL CHECK (dimension_kind IN ('department', 'entity'))`, `dimension_code text NOT NULL`, `effect text NOT NULL CHECK (effect IN ('allow', 'deny'))`, `created_by uuid NOT NULL REFERENCES app_user(id)`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`, `UNIQUE (company_id, user_id, dimension_kind, dimension_code)`.
   - Register sentinel `'0020_m4_dim_rbac.sql': "SELECT to_regclass('public.dimension_access_policy') AS reg"` in `server/db/migrate.ts` & run `npx tsx scripts/schema-parity.ts --update`.
2. **Create `shared/dimRbac.ts`**, pure **`core/auth/dimPolicy.ts`** (export from `core/index.ts`), and colocated **`core/auth/dimPolicy.test.ts`**:
   - `evaluateDimensionAccess(policies, { dimensionKind, dimensionCode })`: returns `{ allowed: boolean, reason: string }`. Rules: any matching `deny` -> `false`; if `allow` rules exist for `dimensionKind`, code MUST be in the allow set; if zero rules exist for `dimensionKind`, unrestricted (`true`).
   - `filterRowsByDimensionScope(rows, policies, kind, getCode)`: filters rows and returns `{ rows, restricted: boolean, allowedCodes: string[] }`.
3. **Create `server/db/repositories/dimRbac.ts`** & wire **`server/app.ts`**:
   - `GET /api/companies/:companyId/dimension-policies` (member reads own scope; `owner` reads all)
   - `POST /api/companies/:companyId/dimension-policies` (`owner` only, `audit_log`)
   - `DELETE /api/companies/:companyId/dimension-policies/:id` (`owner` only, `audit_log`)
   - Enforce scope on `GET /api/companies/:companyId/trial-balance`, `/statements`, and drill-down: when a user requests a foreign denied `departmentCode`/`entityCode` query filter, reject `403 TENANT_FORBIDDEN` (`DIMENSION_SCOPE_DENIED`); when reading unscoped with active policies, return `dimensionScope` metadata disclosing active restrictions.
4. **Tests**: `core/auth/dimPolicy.test.ts`, `server/db/schema.test.ts` (`0020`), `server/server.test.ts` (`WI-0064A` owner CRUD, non-owner `403`, foreign dept read `403`, `verifyCompanyAuditLog`).
5. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/auth/dimPolicy.test.ts server/db/schema.test.ts && npx vitest run server/server.test.ts -t "WI-0064A" && npm run verify:fast`.

---

## §WI-0064B · Dimension RBAC UI (`/setup` + `/statements` Scope Banner)
1. **Update `src/api/client.ts`**: add `listDimensionPolicies`, `upsertDimensionPolicy`, `deleteDimensionPolicy`.
2. **Create `src/components/DimensionRbacPanel.tsx`** and mount inside **`src/pages/CompanySetupPage.tsx`** (`DEC-015` — zero 8th route): owner can add/remove department/entity allow/deny rules; non-owners see read-only view; zero `.rounded-full` pills; 5 UI states.
3. **Update `src/pages/StatementsPage.tsx`**: when server response includes an active restricted `dimensionScope`, display a crisp disclosure banner (`"Filtered by dimension access policy: ..."`, `TASTE3`) without fabricating unfiltered totals.
4. **Tests**: `src/api/client.test.ts`, `src/spine.test.tsx` (`WI-0064B`).
5. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run src/api/client.test.ts src/spine.test.tsx && npm run verify:fast`.

---

## §WI-0065A · Enterprise SSO SAML/OIDC Core & API (`0021_m4_sso.sql`)
1. **Create `db/migrations/0021_m4_sso.sql`**:
   - Table `#57 sso_provider_config`: `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `protocol text NOT NULL CHECK (protocol IN ('saml', 'oidc'))`, `issuer_url text NOT NULL`, `allowed_domains jsonb NOT NULL DEFAULT '[]'::jsonb`, `certificate_fingerprint text NOT NULL`, `client_id text NOT NULL`, `secret_hash text NOT NULL`, `enforced boolean NOT NULL DEFAULT false`, `updated_by uuid NOT NULL REFERENCES app_user(id)`, `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`, `UNIQUE (company_id)`.
   - Register sentinel `'0021_m4_sso.sql': "SELECT to_regclass('public.sso_provider_config') AS reg"` in `server/db/migrate.ts` & run `npx tsx scripts/schema-parity.ts --update`.
2. **Create `shared/sso.ts`**, pure **`core/auth/sso.ts`** (export from `core/index.ts`), and colocated **`core/auth/sso.test.ts`**:
   - `validateSsoConfigInput({ protocol, issuerUrl, allowedDomains, certificateFingerprint, clientId })`: enforces `https://` `issuerUrl`, >=1 valid domain in `allowedDomains`, non-empty fingerprint/clientId.
   - `verifySyntheticSsoAssertion({ config, assertion })`: verifies `assertion.issuer === config.issuerUrl`, `assertion.email` domain is in `config.allowedDomains`, `assertion.signatureValid === true`, and `assertion.notExpired === true`; returns typed error codes (`SSO_DOMAIN_NOT_ALLOWED`, `SSO_SIGNATURE_INVALID`, `SSO_ASSERTION_EXPIRED`).
3. **Create `server/db/repositories/sso.ts`** & wire **`server/app.ts`**:
   - Store `secret_hash = 'vault:sha256:' + sha256(clientSecret)` (NEVER echo `clientSecret` or `secret_hash` in responses `SEC4`!).
   - `GET /api/companies/:companyId/sso` (any member, redacted metadata only)
   - `PUT /api/companies/:companyId/sso` (`owner` only, `audit_log` `sso.config_upsert`)
   - `POST /api/auth/sso/verify` (verifies assertion against company SSO config, rejects invalid signature `401` or foreign domain `403`, logs `sso.login_verified` in `audit_log`).
4. **Tests**: `core/auth/sso.test.ts`, `server/db/schema.test.ts` (`0021`), `server/auth/session.test.ts`, `server/server.test.ts` (`WI-0065A`).
5. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/auth/sso.test.ts server/db/schema.test.ts server/auth/session.test.ts && npx vitest run server/server.test.ts -t "WI-0065A" && npm run verify:fast`.

---

## §WI-0065B · SSO Sign-In & Setup Configuration UI
1. **Update `src/api/client.ts`**: add `getSsoConfig`, `upsertSsoConfig`, `verifySsoAssertion`.
2. **Update `src/pages/SignInPage.tsx`**: add `"Sign in with Enterprise SSO"` section (email/domain input + submit) displaying exact typed SSO errors (`SSO_DOMAIN_NOT_ALLOWED`, `SSO_SIGNATURE_INVALID`) with a `"Retry"` button.
3. **Update `src/pages/CompanySetupPage.tsx`**: add Owner SSO IdP configuration panel (`protocol`, `issuerUrl`, `allowedDomains`, `certificateFingerprint`, `clientId`, write-only `clientSecret` cleared immediately after save); zero `.rounded-full` pills; single `<h1>`.
4. **Tests**: `src/api/client.test.ts`, `src/spine.test.tsx` (`WI-0065B`).
5. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run src/api/client.test.ts src/spine.test.tsx && npm run verify:fast`.
