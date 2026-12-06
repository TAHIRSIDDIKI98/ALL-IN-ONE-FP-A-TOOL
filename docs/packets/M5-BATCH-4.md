# Dispatch Packet — `M5-BATCH-4` (Wave 8: `WI-0086A`, `WI-0086B`, `WI-0087A`, `WI-0087B`, `WI-0088`)

- **Role**: Executor (**Gemini 3.5 Flash Lite**) · **Playbook**: `docs/EXECUTOR_PLAYBOOK.md`
- **Pre-Staged by Neon (`S-016`, `DEC-045`)**:
  - Tables `#73 marketplace_listing` and `#74 marketplace_install` (`0032`) unlocked in `scripts/schema-scope.mjs`.
  - `'marketplace'` unlocked in `scripts/work-integrity.mjs`.
- **Next Batch Immediately After**: `docs/packets/M6-BATCH-1.md` (`WI-0089A` – `WI-0090B`).

---

## §WI-0086A · Marketplace Registry & Scoped Manifest Verifier (`0032_m5_marketplace_foundation.sql`, `EXT1`)
1. **Create `db/migrations/0032_m5_marketplace_foundation.sql`** (brings total to `74` base tables):
   - Create `#73 marketplace_listing`:
     `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `slug text NOT NULL`, `name text NOT NULL`, `publisher_key text NOT NULL`, `version text NOT NULL`, `requested_scopes jsonb NOT NULL DEFAULT '[]'::jsonb`, `manifest_sha256 text NOT NULL`, `signature_hex text NOT NULL`, `status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended'))`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`, `UNIQUE (company_id, slug, version)`.
   - Create `#74 marketplace_install`:
     `id uuid PRIMARY KEY`, `company_id uuid NOT NULL REFERENCES company(id) ON DELETE CASCADE`, `listing_id uuid NOT NULL`, `granted_scopes jsonb NOT NULL DEFAULT '[]'::jsonb`, `installed_by uuid NOT NULL REFERENCES app_user(id)`, `status text NOT NULL DEFAULT 'installed' CHECK (status IN ('installed','uninstalled','revoked'))`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (company_id, id)`, `FOREIGN KEY (company_id, listing_id) REFERENCES marketplace_listing(company_id, id) ON DELETE CASCADE`.
   - **Recipe A + E**: Register `'0032_m5_marketplace_foundation.sql': "SELECT to_regclass('public.marketplace_listing') AS reg"` in `server/db/migrate.ts`, classify `#73` & `#74` in `shared/privacy.ts`, run `npx tsx scripts/schema-parity.ts --update`.
2. **Create `shared/marketplace.ts`, pure `core/marketplace/registry.ts` (export from `core/index.ts`), and `core/marketplace/registry.test.ts`**:
   - Pure `computeManifestDigest({ slug, version, publisherKey, requestedScopes })` using `sha256Hex` from `../audit/sha256.js`.
   - Pure `verifyListingManifest({ slug, version, publisherKey, requestedScopes, manifestSha256, signatureHex, allowedScopes })`:
     - Verifies `manifestSha256` equals `computeManifestDigest(...)` and `signatureHex` is a valid 64-hex or 128-hex digest/signature (and equals `sha256Hex(publisherKey + ':' + manifestSha256)` for deterministic sandbox verification); else `{ valid: false, code: 'MANIFEST_SIGNATURE_INVALID' }`.
     - Verifies every scope in `requestedScopes` is inside `allowedScopes` (`['read:statements','read:trial-balance','read:benchmarks','write:proposals']`); else `{ valid: false, code: 'SCOPE_ESCALATION_DENIED' }`.
   - Pure `validateGrantedScopes(requestedScopes, grantedScopes)`: rejects granting any scope not in `requestedScopes` (`SCOPE_ESCALATION_DENIED`).
3. **Tests**: `core/marketplace/registry.test.ts`, `shared/privacy.test.ts`, `server/db/schema.test.ts` (`0032` tables + composite FK reject).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run core/marketplace/registry.test.ts shared/privacy.test.ts server/db/schema.test.ts && npm run verify:fast`.

---

## §WI-0086B · Marketplace Catalog API & Drawer UI (`/coa-mapper`, `EXT1`, `DEC-015`)
1. **Create `server/db/repositories/marketplace.ts` & Update `server/app.ts`**:
   - Expose `GET/POST /api/companies/:companyId/marketplace/listings` (`owner` writes, validates via `verifyListingManifest` else `422`), `GET/POST /api/companies/:companyId/marketplace/installs` (`owner` writes, requires explicit `consentConfirmed: true` + `grantedScopes` subset of `requestedScopes` else `422`, `viewer` -> `403`, `audit_log`), and `DELETE /api/companies/:companyId/marketplace/installs/:installId` (`owner` uninstall, `audit_log`).
2. **Update `src/api/client.ts` & Create `src/components/MarketplaceDrawer.tsx`** (mount inside `src/pages/CoaMapperPage.tsx` `/coa-mapper`, `DEC-015`):
   - Add `listMarketplaceListings`, `createMarketplaceListing`, `listMarketplaceInstalls`, `installMarketplaceListing`, `uninstallMarketplaceListing` to `src/api/client.ts` + tests in `src/api/client.test.ts`.
   - `MarketplaceDrawer.tsx`: lists verified listings with requested scopes, explicit scope consent checkbox before install, owner-only enforcement disclosure for viewers, 5 UI states (`loading`/`empty`/`error`/populated), zero `.rounded-full` pills, zero extra `<h1>`.
3. **Tests**: `server/server.test.ts` (`"WI-0086B Marketplace HTTP"` — valid listing/install/uninstall, tampered manifest `422`, scope escalation `422`, viewer `403`, `401`, `verifyCompanyAuditLog`), `src/api/client.test.ts`, `src/spine.test.tsx` (`"WI-0086B MarketplaceDrawer"`).
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run src/api/client.test.ts src/spine.test.tsx && npx vitest run server/server.test.ts -t "WI-0086B" && npm run verify:fast`.

---

## §WI-0087A · Native Mobile Companion ADR-0007 & Shared Offline Queue (`MOB2`, `MOB3`, `VER3`)
1. **Create `docs/adr/0007-mobile-companion-wrapper.md`** (MUST include exact headings `## Context`, `## Decision`, `## Consequences` so `scripts/constitution-check.mjs` `VER3` passes! Note: `ADR-0006` is reserved for Windows 11 Desktop per `DEC-047`):
   - Specify Capacitor / React Native thin companion shell consuming ONLY `/v1/*` OpenAPI routes (zero separate mobile backend), storing session tokens strictly in iOS Keychain / Android Keystore (`MOB3`), and never embedding static API keys/secrets in client binaries.
2. **Create `shared/mobile.ts` & `shared/mobile.test.ts`**:
   - Pure `enqueueMobileAction(queue, action)` + `deduplicateMobileQueue(queue)` (idempotent by `idempotencyKey`, preserving FIFO order).
   - Pure `validateMobileTokenStorage(config)`: rejects `storageBackend: 'localStorage' | 'plaintext'` or static hardcoded token literals (`MOB3`, returns `{ ok: false, code: 'MOBILE_INSECURE_TOKEN_STORAGE' }`), accepts `'ios_keychain' | 'android_keystore' | 'web_memory'`.
3. **Tests**: `shared/mobile.test.ts` + `node scripts/constitution-check.mjs`.
4. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run shared/mobile.test.ts && node scripts/constitution-check.mjs && npm run verify:fast`.

---

## §WI-0087B · Responsive `375px` Mobile Companion Bar (`/statements`, `MOB2–3`, `UX1`)
1. **Create `src/components/MobileCompanionBar.tsx`** and mount inside `src/pages/StatementsPage.tsx` (`/statements`, `DEC-015`):
   - Renders `375px`-safe responsive mobile companion summary bar consuming canonical `/v1/*` shapes (pending approvals count, cash runway disclosure, active alerts count, quick-nav action buttons using `onNavigate` — NEVER dead buttons!) + OS keystore security disclosure.
   - Zero hardcoded secret literals (`secret-scan` green), zero `.rounded-full` pills, zero extra `<h1>`, supports `loading`/`empty`/`error`/populated states.
2. **Tests**: add `"WI-0087B MobileCompanionBar"` in `src/spine.test.tsx` (all states + zero `.rounded-full` + zero `<h1>`) and verify `node scripts/secret-scan.mjs`.
3. **Verify**: `rm -f bun.lock && npx tsc --noEmit && npx vitest run src/spine.test.tsx && node scripts/secret-scan.mjs && npm run verify:fast`.

---

## §WI-0088 · Milestone 5 Exit Deep Audit (`docs/m5-gate-review.md`)
1. **Run full verification**: `rm -f bun.lock && npm run verify` -> MUST pass `17/17` `< 60s`.
2. **Create `docs/m5-gate-review.md`**:
   - Include prominent **`UNMET` Banner** listing `WI-0080-EXT` (SAP ICC / Oracle BFN Cert), `WI-0087-EXT` (App Store / Play Store Reviews), `WI-0088-OWN` (M5 Owner Sign-off), plus all prior M3/M4 `OWNER`/`EXTERNAL` gates.
   - Paste REAL `npm run verify` (`17/17`) timing, schema parity (`74` base tables + `5` BI views across `0001`–`0032`), and deliverable matrix for `WI-0079A`–`WI-0087B` marked **`EXISTS_UNVERIFIED` (awaiting Neon audit)**!
   - NEVER use banned phrases (`"Feature Complete"`, `"Production-Ready"`, `"SOC 2 Type II Certified"`).
3. **Verify**: `rm -f bun.lock && npm run verify && node scripts/session-contract.mjs`.
