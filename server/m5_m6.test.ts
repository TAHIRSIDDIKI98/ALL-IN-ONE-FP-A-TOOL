import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSpineApp } from './app.js';
import { createSandboxTokenVerifier, issueSandboxToken, type VerifiedIdentity } from './auth/session.js';
import { verifyCompanyAuditLog } from './audit/index.js';
import { computeManifestDigest } from '../core/marketplace/registry.js';
import maOracle from '../fixtures/oracles/ma/ma_oracle.json' with { type: 'json' };
import pluginOracle from '../fixtures/oracles/plugins/plugin_vm_oracle.json' with { type: 'json' };
import copilotOracle from '../fixtures/oracles/ai/copilot_eval_oracle.json' with { type: 'json' };
import payoutOracle from '../fixtures/oracles/marketplace/payout_oracle.json' with { type: 'json' };
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import partnerBenchmarkOracle from '../fixtures/oracles/benchmarks/partner_benchmarks_oracle.json' with { type: 'json' };
import biStarOracle from '../fixtures/oracles/bi/star_schema_expected.json' with { type: 'json' };
import { computePartnerFeedDigest } from '../core/benchmarks/index.js';
import { money, serialize, sub, sum } from '../core/money/index.js';
import { openSandboxDatabase, type DatabaseHandle } from './db/client.js';
import { applyMigrations } from './db/migrate.js';

function createTestEd25519Publisher() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spkiDer = publicKey.export({ format: 'der', type: 'spki' });
  const publisherKey = Buffer.from(spkiDer).subarray(-32).toString('hex');
  return {
    publisherKey,
    signDigest: (manifestSha256: string) =>
      sign(null, Buffer.from(manifestSha256, 'utf8'), privateKey).toString('hex'),
  };
}

/**
 * Dedicated M5 remediation + M6 HTTP integration suite (`DEC-046`, `docs/m5-audit-report.md`).
 *
 * Kept out of the 8,900-line `server/server.test.ts` so Vitest's `forks` server-http project
 * stays comfortably inside the `<60s` `npm run verify` budget (see `SESSION_START.md`
 * "Test Parallelism").
 */

const SECRET = 'm5-m6-sandbox-secret-long-enough-0123456789';
const SLACK_SIGNING_SECRET = 'test-slack-signing-secret-0123456789';
const TEAMS_SIGNING_SECRET = 'test-teams-signing-secret-0123456789';
const STRIPE_WEBHOOK_SECRET = 'test-stripe-webhook-secret-0123456789';

let db: DatabaseHandle;
let server: Server;
let baseUrl = '';

const OWNER: VerifiedIdentity = {
  firebaseUid: 'sandbox:m5-owner@onefpa.test',
  email: 'm5-owner@onefpa.test',
  displayName: 'M5 Owner',
};

function bearer(identity: VerifiedIdentity): Record<string, string> {
  return {
    authorization: `Bearer ${issueSandboxToken({ identity, secret: SECRET, ttlMs: 600_000 })}`,
    'content-type': 'application/json',
  };
}

async function listen(app: ReturnType<typeof createSpineApp>): Promise<{ server: Server; baseUrl: string }> {
  const started = app.listen(0, '127.0.0.1');
  await once(started, 'listening');
  const address = started.address() as AddressInfo;
  return { server: started, baseUrl: `http://127.0.0.1:${address.port}` };
}

interface TenantFixture {
  readonly companyId: string;
  readonly ownerId: string;
  readonly entityId: string;
  readonly ownerHeaders: Record<string, string>;
}

/** Bootstraps a real company workspace over HTTP, exactly like the M1 synthetic spine. */
async function seedTenant(owner: VerifiedIdentity, companyName: string, entityCode: string): Promise<TenantFixture> {
  const ownerHeaders = bearer(owner);
  const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({
      companyName,
      baseCurrency: 'USD',
      calendarKind: '12month',
      fiscalYear: 2026,
      entityCode,
      entityName: `${companyName} HQ`,
    }),
  });
  expect(setupRes.status).toBe(201);
  const setup = (await setupRes.json()) as { companyId: string };

  const workspaceRes = await fetch(`${baseUrl}/api/session/workspace`, { headers: ownerHeaders });
  expect(workspaceRes.status).toBe(200);

  const entityRes = await db.query<{ id: string }>(
    `SELECT id FROM entity WHERE company_id = $1 ORDER BY created_at ASC LIMIT 1`,
    [setup.companyId],
  );
  const entityId = entityRes.rows[0]?.id;
  expect(entityId).toBeTruthy();

  const ownerRes = await db.query<{ user_id: string }>(
    `SELECT user_id FROM membership WHERE company_id = $1 AND role = 'owner' LIMIT 1`,
    [setup.companyId],
  );
  const ownerId = ownerRes.rows[0]?.user_id;
  expect(ownerId).toBeTruthy();

  return {
    companyId: setup.companyId,
    ownerId: ownerId as string,
    entityId: entityId as string,
    ownerHeaders,
  };
}

/** Adds a member with the given role and returns their bearer headers. */
async function addMember(
  fixture: TenantFixture,
  identity: VerifiedIdentity,
  role: 'editor' | 'reviewer' | 'viewer',
): Promise<Record<string, string>> {
  const added = await fetch(`${baseUrl}/api/companies/${fixture.companyId}/members`, {
    method: 'POST',
    headers: fixture.ownerHeaders,
    body: JSON.stringify({ email: identity.email, displayName: identity.displayName, role }),
  });
  expect(added.status).toBe(201);
  return bearer(identity);
}

beforeAll(async () => {
  db = await openSandboxDatabase();
  await applyMigrations(db);
  const started = await listen(
    createSpineApp({
      db,
      verifier: createSandboxTokenVerifier({ secret: SECRET }),
      sandboxSecret: SECRET,
      integrationSecrets: {
        slack: SLACK_SIGNING_SECRET,
        teams: TEAMS_SIGNING_SECRET,
        stripe: STRIPE_WEBHOOK_SECRET,
      },
    }),
  );
  server = started.server;
  baseUrl = started.baseUrl;
}, 120_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

describe('M5-A01 (WI-0080B) ERP company-code bridge `#68 erp_company_code_map`', () => {
  it('lists, creates and re-upserts audited SAP S/4HANA & Oracle Fusion company-code maps with 401/403/422 guards', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:m5a01-owner@onefpa.test',
      email: 'm5a01-owner@onefpa.test',
      displayName: 'ERP Owner',
    };
    const fixture = await seedTenant(owner, 'M5A01 ERP Corp', 'ERP-HQ');
    const viewerIdentity: VerifiedIdentity = {
      firebaseUid: 'sandbox:m5a01-viewer@onefpa.test',
      email: 'm5a01-viewer@onefpa.test',
      displayName: 'ERP Viewer',
    };
    const viewerHeaders = await addMember(fixture, viewerIdentity, 'viewer');
    const base = `${baseUrl}/api/companies/${fixture.companyId}/connectors/erp-company-codes`;

    // Unauthenticated reads are rejected before any data is touched.
    const unauthenticated = await fetch(base);
    expect(unauthenticated.status).toBe(401);

    // A empty tenant starts with zero mappings (no fabricated rows).
    const initial = await fetch(base, { headers: fixture.ownerHeaders });
    expect(initial.status).toBe(200);
    expect(await initial.json()).toEqual([]);

    // Owner creates a real SAP mapping onto a tenant-owned entity.
    const createdRes = await fetch(base, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        provider: 'sap_s4hana',
        externalCompanyCode: '1000',
        entityId: fixture.entityId,
      }),
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as {
      id: string;
      provider: string;
      externalCompanyCode: string;
      entityId: string;
    };
    expect(created.provider).toBe('sap_s4hana');
    expect(created.externalCompanyCode).toBe('1000');
    expect(created.entityId).toBe(fixture.entityId);
    expect(created.entityId).not.toBe('system');

    // Viewers may read but never write (403 TENANT_FORBIDDEN).
    const viewerList = await fetch(base, { headers: viewerHeaders });
    expect(viewerList.status).toBe(200);
    expect(((await viewerList.json()) as readonly unknown[]).length).toBe(1);
    const viewerWrite = await fetch(base, {
      method: 'POST',
      headers: viewerHeaders,
      body: JSON.stringify({
        provider: 'oracle_fusion',
        externalCompanyCode: 'ORACLE-1',
        entityId: fixture.entityId,
      }),
    });
    expect(viewerWrite.status).toBe(403);
    expect(((await viewerWrite.json()) as { error: { code: string } }).error.code).toBe('TENANT_FORBIDDEN');

    // Unknown providers and foreign entities are rejected with 422 VALIDATION_FAILED.
    const badProvider = await fetch(base, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ provider: 'netsuite', externalCompanyCode: 'X', entityId: fixture.entityId }),
    });
    expect(badProvider.status).toBe(422);
    const foreignEntity = await fetch(base, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        provider: 'oracle_fusion',
        externalCompanyCode: 'ORACLE-1',
        entityId: '00000000-0000-0000-0000-000000000000',
      }),
    });
    expect(foreignEntity.status).toBe(422);

    // A repeat POST for the same (provider, external code) re-points the mapping, never duplicates it.
    const reupserted = await fetch(base, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        provider: 'sap_s4hana',
        externalCompanyCode: '1000',
        entityId: fixture.entityId,
      }),
    });
    expect(reupserted.status).toBe(201);
    expect(((await reupserted.json()) as { id: string }).id).toBe(created.id);

    const filtered = await fetch(`${base}?provider=oracle_fusion`, { headers: fixture.ownerHeaders });
    expect(filtered.status).toBe(200);
    expect(await filtered.json()).toEqual([]);
    const sapOnly = await fetch(`${base}?provider=sap_s4hana`, { headers: fixture.ownerHeaders });
    expect(((await sapOnly.json()) as readonly { id: string }[]).length).toBe(1);

    // An unsupported provider filter is a typed 422, not a 500.
    const badFilter = await fetch(`${base}?provider=quickbooks_online`, { headers: fixture.ownerHeaders });
    expect(badFilter.status).toBe(422);

    // Audit chain: created then updated, both authored by the real owner UUID.
    const audit = await verifyCompanyAuditLog(db, fixture.companyId);
    expect(audit.valid).toBe(true);
    const actionsRes = await db.query<{ action: string; actor_id: string }>(
      `SELECT action, actor_id FROM audit_log WHERE company_id = $1 AND target_table = 'erp_company_code_map'`,
      [fixture.companyId],
    );
    expect(actionsRes.rows.map((r) => r.action).sort()).toEqual([
      'erp_company_code_map.created',
      'erp_company_code_map.updated',
    ]);
    for (const row of actionsRes.rows) {
      expect(row.actor_id).toBe(fixture.ownerId);
    }
  });
});

describe('M5-A02 (WI-0082B) BI serving `/v1/bi/exports/:dataset` read-only contract', () => {
  it('enforces read:bi-exports scope and returns 403 BI_READONLY_VIOLATION on every non-GET /v1/bi/* call', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:m5a02-owner@onefpa.test',
      email: 'm5a02-owner@onefpa.test',
      displayName: 'BI Owner',
    };
    const fixture = await seedTenant(owner, 'M5A02 BI Corp', 'BI-HQ');

    // Mint a scoped key that may read statements but NOT BI exports.
    const narrowKeyRes = await fetch(`${baseUrl}/api/companies/${fixture.companyId}/developer/keys`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ name: 'Narrow Key', scopes: ['read:statements'] }),
    });
    expect(narrowKeyRes.status).toBe(201);
    const narrowKey = (await narrowKeyRes.json()) as { rawToken: string };

    const biKeyRes = await fetch(`${baseUrl}/api/companies/${fixture.companyId}/developer/keys`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ name: 'BI Key', scopes: ['read:bi-exports'] }),
    });
    expect(biKeyRes.status).toBe(201);
    const biKey = (await biKeyRes.json()) as { rawToken: string };

    // Missing X-API-Key stays a typed 401.
    expect((await fetch(`${baseUrl}/v1/bi/exports/dim_account`)).status).toBe(401);

    // A key without the read:bi-exports scope is refused with 403 TENANT_FORBIDDEN.
    const noScope = await fetch(`${baseUrl}/v1/bi/exports/dim_account`, {
      headers: { 'x-api-key': narrowKey.rawToken },
    });
    expect(noScope.status).toBe(403);
    expect(((await noScope.json()) as { error: { code: string } }).error.code).toBe('TENANT_FORBIDDEN');

    // An unknown dataset is a typed 422, never a 500.
    const badDataset = await fetch(`${baseUrl}/v1/bi/exports/not_a_dataset`, {
      headers: { 'x-api-key': biKey.rawToken },
    });
    expect(badDataset.status).toBe(422);

    // A scoped key reads every star-schema dataset and records a manifest row.
    for (const dataset of ['dim_account', 'dim_period', 'dim_entity', 'fact_gl_actuals', 'fact_plan'] as const) {
      const res = await fetch(`${baseUrl}/v1/bi/exports/${dataset}`, {
        headers: { 'x-api-key': biKey.rawToken },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { dataset: string; payloadSha256: string; rows: readonly unknown[] };
      expect(body.dataset).toBe(dataset);
      expect(body.payloadSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(Array.isArray(body.rows)).toBe(true);
    }

    const manifestCount = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM bi_export_manifest WHERE company_id = $1`,
      [fixture.companyId],
    );
    expect(Number(manifestCount.rows[0]?.count)).toBe(5);

    // Every mutation verb is refused with 403 BI_READONLY_VIOLATION, not TENANT_FORBIDDEN.
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      const res = await fetch(`${baseUrl}/v1/bi/exports/dim_account`, {
        method,
        headers: { 'x-api-key': biKey.rawToken, 'content-type': 'application/json' },
        ...(method === 'DELETE' ? {} : { body: JSON.stringify({ probe: true }) }),
      });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('BI_READONLY_VIOLATION');
    }

    // The tenant read surface still lists the recorded manifests for the owner.
    const manifestsRes = await fetch(`${baseUrl}/api/companies/${fixture.companyId}/bi/manifests`, {
      headers: fixture.ownerHeaders,
    });
    expect(manifestsRes.status).toBe(200);
    expect(((await manifestsRes.json()) as { manifests: readonly unknown[] }).manifests.length).toBe(5);

    const audit = await verifyCompanyAuditLog(db, fixture.companyId);
    expect(audit.valid).toBe(true);
  });
});

describe('M5-A04 (WI-0084B) data residency API auth ordering & egress guard', () => {
  it('resolves 401/403 before REGION_IMMUTABLE and blocks cross-region egress for EU-pinned tenants', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:m5a04-owner@onefpa.test',
      email: 'm5a04-owner@onefpa.test',
      displayName: 'Residency Owner',
    };
    const ownerHeaders = bearer(owner);
    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        companyName: 'M5A04 EU Corp',
        baseCurrency: 'EUR',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'EU-HQ',
        entityName: 'EU HQ',
        dataRegion: 'eu',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };
    const base = `${baseUrl}/api/companies/${companyId}/residency`;

    // The pinned region is EU, never a fabricated default.
    const readRes = await fetch(base, { headers: ownerHeaders });
    expect(readRes.status).toBe(200);
    expect(((await readRes.json()) as { dataRegion: string }).dataRegion).toBe('eu');

    // Unauthenticated PATCH is 401 (never leaks the immutability verdict).
    const anon = await fetch(base, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dataRegion: 'us' }),
    });
    expect(anon.status).toBe(401);
    expect(((await anon.json()) as { error: { code: string } }).error.code).toBe('SESSION_REQUIRED');

    // A foreign tenant is 403 (never 409).
    const intruder: VerifiedIdentity = {
      firebaseUid: 'sandbox:m5a04-intruder@onefpa.test',
      email: 'm5a04-intruder@onefpa.test',
      displayName: 'Intruder',
    };
    const intruderPatch = await fetch(base, {
      method: 'PATCH',
      headers: bearer(intruder),
      body: JSON.stringify({ dataRegion: 'us' }),
    });
    expect(intruderPatch.status).toBe(403);
    expect(((await intruderPatch.json()) as { error: { code: string } }).error.code).toBe('TENANT_FORBIDDEN');

    // A viewer inside the tenant may read but not mutate.
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:m5a04-viewer@onefpa.test',
      email: 'm5a04-viewer@onefpa.test',
      displayName: 'Residency Viewer',
    };
    const viewerHeaders = await addMember(
      { companyId, ownerId: '', entityId: '', ownerHeaders },
      viewer,
      'viewer',
    );
    const viewerPatch = await fetch(base, {
      method: 'PATCH',
      headers: viewerHeaders,
      body: JSON.stringify({ dataRegion: 'us' }),
    });
    expect([403, 409]).toContain(viewerPatch.status);

    // The owner reaches the real immutability verdict: 409 REGION_IMMUTABLE.
    const ownerPatch = await fetch(base, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ dataRegion: 'us' }),
    });
    expect(ownerPatch.status).toBe(409);
    expect(((await ownerPatch.json()) as { error: { code: string } }).error.code).toBe('REGION_IMMUTABLE');

    // Egress to the US region is blocked for an EU-pinned tenant and audited.
    const blocked = await fetch(`${base}/check`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ targetRegion: 'us' }),
    });
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as { error: { code: string } }).error.code).toBe('RESIDENCY_EGRESS_BLOCKED');

    // Same-region egress is allowed and persisted.
    const allowed = await fetch(`${base}/check`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ targetRegion: 'eu' }),
    });
    expect(allowed.status).toBe(200);

    const events = await db.query<{ event_kind: string; allowed: boolean }>(
      `SELECT event_kind, allowed FROM residency_policy_event WHERE company_id = $1`,
      [companyId],
    );
    expect(events.rows.length).toBe(2);

    const audit = await verifyCompanyAuditLog(db, companyId);
    expect(audit.valid).toBe(true);
  });
});

describe('M5-A06 (WI-0086B) marketplace registry — no `system` actor crash, tamper-reachable 422', () => {
  it('persists listings/installs with the real owner UUID in the audit chain and rejects tampered manifests', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:m5a06-owner@onefpa.test',
      email: 'm5a06-owner@onefpa.test',
      displayName: 'Marketplace Owner',
    };
    const fixture = await seedTenant(owner, 'M5A06 Market Corp', 'MKT-HQ');
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:m5a06-viewer@onefpa.test',
      email: 'm5a06-viewer@onefpa.test',
      displayName: 'Marketplace Viewer',
    };
    const viewerHeaders = await addMember(fixture, viewer, 'viewer');
    const base = `${baseUrl}/api/companies/${fixture.companyId}/marketplace`;

    const edPub = createTestEd25519Publisher();
    const attackerPub = createTestEd25519Publisher();
    const manifest = {
      slug: 'cash-flow-forecaster',
      name: 'Cash Flow Forecaster',
      publisherKey: edPub.publisherKey,
      version: '1.0.0',
      requestedScopes: ['read:statements'] as const,
    };
    const manifestSha256 = computeManifestDigest(manifest);
    const signatureHex = edPub.signDigest(manifestSha256);

    // Unauthenticated and viewer writes are refused before persistence.
    expect((await fetch(`${base}/listings`, { method: 'POST' })).status).toBe(401);
    const viewerWrite = await fetch(`${base}/listings`, {
      method: 'POST',
      headers: viewerHeaders,
      body: JSON.stringify({ ...manifest, requestedScopes: [...manifest.requestedScopes], manifestSha256, signatureHex }),
    });
    expect(viewerWrite.status).toBe(403);

    // A tampered digest is now REACHABLE and returns 422 (previously impossible by construction).
    const tampered = await fetch(`${base}/listings`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        ...manifest,
        requestedScopes: [...manifest.requestedScopes],
        manifestSha256: '0'.repeat(64),
        signatureHex,
      }),
    });
    expect(tampered.status).toBe(422);

    // A forged Ed25519 signature signed by another key is rejected with 422.
    const forgedSig = await fetch(`${base}/listings`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        ...manifest,
        requestedScopes: [...manifest.requestedScopes],
        manifestSha256,
        signatureHex: attackerPub.signDigest(manifestSha256),
      }),
    });
    expect(forgedSig.status).toBe(422);

    // Scope escalation is a typed 422 as well.
    const escalate = await fetch(`${base}/listings`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        ...manifest,
        requestedScopes: ['read:statements', 'write:gl'],
        manifestSha256,
        signatureHex,
      }),
    });
    expect(escalate.status).toBe(422);

    // The genuine listing is accepted: this is the path that previously crashed on
    // `audit_log.actor_id` -> `app_user(id)` because the repository hardcoded `'system'`.
    const createdRes = await fetch(`${base}/listings`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        ...manifest,
        requestedScopes: [...manifest.requestedScopes],
        manifestSha256,
        signatureHex,
      }),
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as { listing: { id: string; manifestSha256: string } };
    expect(created.listing.manifestSha256).toBe(manifestSha256);

    const listedRes = await fetch(`${base}/listings`, { headers: viewerHeaders });
    expect(listedRes.status).toBe(200);
    expect(((await listedRes.json()) as { listings: readonly unknown[] }).listings.length).toBe(1);

    // Install with explicit consent, then uninstall.
    const installRes = await fetch(`${base}/installs`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        listingId: created.listing.id,
        grantedScopes: ['read:statements'],
        consentConfirmed: true,
      }),
    });
    expect(installRes.status).toBe(201);
    const install = (await installRes.json()) as { install: { id: string; status: string } };
    expect(install.install.status).toBe('installed');

    const noConsent = await fetch(`${base}/installs`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        listingId: created.listing.id,
        grantedScopes: ['read:statements'],
        consentConfirmed: false,
      }),
    });
    expect(noConsent.status).toBe(422);

    const uninstallRes = await fetch(`${base}/installs/${install.install.id}`, {
      method: 'DELETE',
      headers: fixture.ownerHeaders,
    });
    expect(uninstallRes.status).toBe(200);
    expect(((await uninstallRes.json()) as { install: { status: string } }).install.status).toBe('uninstalled');

    // A missing install is a typed 404, never a raw 500.
    const missing = await fetch(`${base}/installs/00000000-0000-0000-0000-000000000000`, {
      method: 'DELETE',
      headers: fixture.ownerHeaders,
    });
    expect(missing.status).toBe(404);

    // The audit chain is intact and every marketplace row cites the real owner UUID.
    const audit = await verifyCompanyAuditLog(db, fixture.companyId);
    expect(audit.valid).toBe(true);
    const actors = await db.query<{ actor_id: string; action: string }>(
      `SELECT actor_id, action FROM audit_log
        WHERE company_id = $1 AND target_table IN ('marketplace_listing', 'marketplace_install')`,
      [fixture.companyId],
    );
    expect(actors.rows.length).toBe(3);
    for (const row of actors.rows) {
      expect(row.actor_id).toBe(fixture.ownerId);
    }
  });
});

describe('M5-A03 (WI-0083) Slack & Microsoft Teams signed interactive approvals', () => {
  it('rejects non-reviewer roles (403), SOX self-approval (403), bad HMAC (401) and accepts reviewer decisions', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:m5a03-owner@onefpa.test',
      email: 'm5a03-owner@onefpa.test',
      displayName: 'Omni Owner',
    };
    const fixture = await seedTenant(owner, 'M5A03 Omni Corp', 'OMNI-HQ');
    const editor: VerifiedIdentity = {
      firebaseUid: 'sandbox:m5a03-editor@onefpa.test',
      email: 'm5a03-editor@onefpa.test',
      displayName: 'Omni Editor',
    };
    const reviewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:m5a03-reviewer@onefpa.test',
      email: 'm5a03-reviewer@onefpa.test',
      displayName: 'Omni Reviewer',
    };
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:m5a03-viewer@onefpa.test',
      email: 'm5a03-viewer@onefpa.test',
      displayName: 'Omni Viewer',
    };
    const editorHeaders = await addMember(fixture, editor, 'editor');
    const reviewerHeaders = await addMember(fixture, reviewer, 'reviewer');
    const viewerHeaders = await addMember(fixture, viewer, 'viewer');

    const idsRes = await db.query<{ role: string; user_id: string }>(
      `SELECT role, user_id FROM membership WHERE company_id = $1`,
      [fixture.companyId],
    );
    const idsByRole = new Map(idsRes.rows.map((r) => [r.role, r.user_id]));
    const reviewerUserId = idsByRole.get('reviewer');
    const viewerUserId = idsByRole.get('viewer');
    const editorUserId = idsByRole.get('editor');
    expect(reviewerUserId).toBeTruthy();
    expect(viewerUserId).toBeTruthy();
    expect(editorUserId).toBeTruthy();

    await fetch(`${baseUrl}/api/companies/${fixture.companyId}/chart/import`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        csvText: ['code,name,type,normal_side,statement_line_key', '4000,Revenue,revenue,credit,pl.revenue.product'].join('\n'),
      }),
    });

    // Two independent plan versions: approving a task locks its version, so the reject path
    // must live on a distinct version rather than tripping the 409 lock (MODEL_VERSION_LOCKED).
    async function commitPlanVersion(scenarioName: string): Promise<string> {
      const commitPlan = await fetch(`${baseUrl}/api/companies/${fixture.companyId}/planning/drivers/commit`, {
        method: 'POST',
        headers: fixture.ownerHeaders,
        body: JSON.stringify({
          fiscalYear: 2026,
          scenarioName,
          scenarioKind: 'budget',
          periods: ['P01'],
          drivers: [
            { kind: 'fixed', driverKey: 'rev', accountCode: '4000', assumptionLabel: 'Core', amount: '1000.00' },
          ],
        }),
      });
      expect(commitPlan.status).toBe(201);
      return ((await commitPlan.json()) as { planVersionId: string }).planVersionId;
    }
    const approvePlanVersionId = await commitPlanVersion('Budget FY2026 Approve');
    const rejectPlanVersionId = await commitPlanVersion('Budget FY2026 Reject');

    async function openTask(planVersionId: string, title: string): Promise<string> {
      const created = await fetch(`${baseUrl}/api/companies/${fixture.companyId}/workflow/approvals`, {
        method: 'POST',
        headers: fixture.ownerHeaders,
        body: JSON.stringify({ planVersionId, title }),
      });
      expect(created.status).toBe(201);
      const { id } = (await created.json()) as { id: string };
      const submitted = await fetch(
        `${baseUrl}/api/companies/${fixture.companyId}/workflow/approvals/${id}/transition`,
        {
          method: 'POST',
          headers: fixture.ownerHeaders,
          body: JSON.stringify({ targetStatus: 'submitted' }),
        },
      );
      expect(submitted.status).toBe(200);
      return id;
    }

    function slackSigned(body: Record<string, unknown>): Record<string, string> {
      const ts = String(Math.floor(Date.now() / 1000));
      const raw = JSON.stringify(body);
      const sig = 'v0=' + createHmac('sha256', SLACK_SIGNING_SECRET).update(`v0:${ts}:${raw}`).digest('hex');
      return { 'content-type': 'application/json', 'x-slack-request-timestamp': ts, 'x-slack-signature': sig };
    }
    function teamsSigned(body: Record<string, unknown>): Record<string, string> {
      const raw = JSON.stringify(body);
      const sig = createHmac('sha256', TEAMS_SIGNING_SECRET).update(raw).digest('hex');
      return { 'content-type': 'application/json', 'x-teams-signature': sig };
    }

    // 1. A viewer member is a member, but never an approver (403 TENANT_FORBIDDEN).
    const viewerTask = await openTask(approvePlanVersionId, 'Viewer Must Not Approve');
    const rejectTask = await openTask(rejectPlanVersionId, 'Teams Reject Path');
    const viewerDecision = await fetch(`${baseUrl}/api/integrations/slack/actions`, {
      method: 'POST',
      headers: slackSigned({
        companyId: fixture.companyId,
        taskId: viewerTask,
        actorId: viewerUserId,
        decision: 'approve',
      }),
      body: JSON.stringify({
        companyId: fixture.companyId,
        taskId: viewerTask,
        actorId: viewerUserId,
        decision: 'approve',
      }),
    });
    expect(viewerDecision.status).toBe(403);
    expect(((await viewerDecision.json()) as { error: { code: string } }).error.code).toBe('TENANT_FORBIDDEN');

    // 2. An editor is likewise not an approver.
    const editorDecision = await fetch(`${baseUrl}/api/integrations/teams/actions`, {
      method: 'POST',
      headers: teamsSigned({
        companyId: fixture.companyId,
        taskId: viewerTask,
        actorId: editorUserId,
        decision: 'approve',
      }),
      body: JSON.stringify({
        companyId: fixture.companyId,
        taskId: viewerTask,
        actorId: editorUserId,
        decision: 'approve',
      }),
    });
    expect(editorDecision.status).toBe(403);

    // 3. SOX segregation of duties: the submitting owner cannot approve their own task.
    const selfDecision = await fetch(`${baseUrl}/api/integrations/slack/actions`, {
      method: 'POST',
      headers: slackSigned({
        companyId: fixture.companyId,
        taskId: viewerTask,
        actorId: fixture.ownerId,
        decision: 'approve',
      }),
      body: JSON.stringify({
        companyId: fixture.companyId,
        taskId: viewerTask,
        actorId: fixture.ownerId,
        decision: 'approve',
      }),
    });
    expect(selfDecision.status).toBe(403);
    expect(((await selfDecision.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'SOX_SOD_VIOLATION',
    );

    // 4. A forged Slack signature is a typed 401 before any role check runs.
    const forged = await fetch(`${baseUrl}/api/integrations/slack/actions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-slack-request-timestamp': String(Math.floor(Date.now() / 1000)),
        'x-slack-signature': 'v0=deadbeef',
      },
      body: JSON.stringify({
        companyId: fixture.companyId,
        taskId: viewerTask,
        actorId: reviewerUserId,
        decision: 'approve',
      }),
    });
    expect(forged.status).toBe(401);

    // 5. A genuine reviewer approves via Slack, then rejects via Teams.
    const slackDecision = await fetch(`${baseUrl}/api/integrations/slack/actions`, {
      method: 'POST',
      headers: slackSigned({
        companyId: fixture.companyId,
        taskId: viewerTask,
        actorId: reviewerUserId,
        decision: 'approve',
        comment: 'Approved via Slack bot',
      }),
      body: JSON.stringify({
        companyId: fixture.companyId,
        taskId: viewerTask,
        actorId: reviewerUserId,
        decision: 'approve',
        comment: 'Approved via Slack bot',
      }),
    });
    expect(slackDecision.status).toBe(200);
    const slackBody = (await slackDecision.json()) as {
      success: boolean;
      status: string;
      actorRole: string;
      notification: { channel: string; deepLinkPath: string };
    };
    expect(slackBody.success).toBe(true);
    expect(slackBody.status).toBe('approved');
    expect(slackBody.actorRole).toBe('reviewer');
    expect(slackBody.notification.channel).toBe('#finance-approvals');
    expect(slackBody.notification.deepLinkPath).toBe('/board-pack');

    const teamsDecision = await fetch(`${baseUrl}/api/integrations/teams/actions`, {
      method: 'POST',
      headers: teamsSigned({
        companyId: fixture.companyId,
        taskId: rejectTask,
        actorId: reviewerUserId,
        decision: 'reject',
        comment: 'Rejected in Teams',
      }),
      body: JSON.stringify({
        companyId: fixture.companyId,
        taskId: rejectTask,
        actorId: reviewerUserId,
        decision: 'reject',
        comment: 'Rejected in Teams',
      }),
    });
    expect(teamsDecision.status).toBe(200);
    const teamsBody = (await teamsDecision.json()) as { status: string; actorRole: string };
    expect(teamsBody.status).toBe('rejected');
    expect(teamsBody.actorRole).toBe('reviewer');

    // 6. The decisions are recorded as approval_task transitions and the chain verifies.
    const audit = await verifyCompanyAuditLog(db, fixture.companyId);
    expect(audit.valid).toBe(true);
    const transitions = await db.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE company_id = $1 AND target_table = 'approval_task'`,
      [fixture.companyId],
    );
    expect(transitions.rows.length).toBeGreaterThanOrEqual(4);

    // The reviewer read path still works through the spine client contract.
    const listed = await fetch(`${baseUrl}/api/companies/${fixture.companyId}/workflow/approvals`, {
      headers: reviewerHeaders,
    });
    expect([200, 404]).toContain(listed.status);
    const viewerListed = await fetch(`${baseUrl}/api/companies/${fixture.companyId}/workflow/approvals`, {
      headers: viewerHeaders,
    });
    expect([200, 404]).toContain(viewerListed.status);
  });
});

describe('M5-A05 (WI-0085B) public benchmarks k-anonymity persistence & API', () => {
  it('publishes only k>=5 cohorts, suppresses small cohorts, and enforces 401/403/422 + audit', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:m5a05-owner@onefpa.test',
      email: 'm5a05-owner@onefpa.test',
      displayName: 'Benchmark Owner',
    };
    const fixture = await seedTenant(owner, 'M5A05 Bench Corp', 'BENCH-HQ');
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:m5a05-viewer@onefpa.test',
      email: 'm5a05-viewer@onefpa.test',
      displayName: 'Benchmark Viewer',
    };
    const viewerHeaders = await addMember(fixture, viewer, 'viewer');
    const base = `${baseUrl}/api/companies/${fixture.companyId}/benchmarks`;

    expect((await fetch(base)).status).toBe(401);

    const emptyList = await fetch(base, { headers: viewerHeaders });
    expect(emptyList.status).toBe(200);
    expect(await emptyList.json()).toEqual({ series: [] });

    // k = 6 clears the k>=5 anonymity floor and publishes with exact decimal-string statistics.
    const publishRes = await fetch(`${base}/publish`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        metricKey: 'gross_margin_pct',
        vertical: 'saas',
        samples: ['60.00', '62.00', '64.00', '66.00', '68.00', '70.00'],
      }),
    });
    expect(publishRes.status).toBe(200);
    const published = (await publishRes.json()) as {
      result: { status: string; cohortSize: number; p50: string; errorCode: string | null };
      record: { id: string; status: string; vintage: string };
    };
    expect(published.result.status).toBe('published');
    expect(published.result.cohortSize).toBe(6);
    expect(published.result.p50).toBe('65.00');
    expect(published.result.errorCode).toBeNull();
    expect(published.record.status).toBe('published');
    expect(published.record.vintage).toMatch(/^\d{4}-\d{2}$/);

    // k = 4 is suppressed: no percentile leaks out of a cohort that small.
    const suppressedRes = await fetch(`${base}/publish`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        metricKey: 'net_retention_pct',
        vertical: 'saas',
        samples: ['100.00', '101.00', '102.00', '103.00'],
      }),
    });
    expect(suppressedRes.status).toBe(200);
    const suppressed = (await suppressedRes.json()) as {
      result: { status: string; cohortSize: number; p50: string | null; errorCode: string | null };
    };
    expect(suppressed.result.status).toBe('suppressed');
    expect(suppressed.result.cohortSize).toBe(4);
    expect(suppressed.result.p50).toBeNull();
    expect(suppressed.result.errorCode).toBe('INSUFFICIENT_COHORT_SIZE');

    // Both anonymised series are persisted and readable by a plain viewer.
    const listRes = await fetch(base, { headers: viewerHeaders });
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as { series: readonly { status: string; metricKey: string }[] };
    expect(list.series.length).toBe(2);
    expect(list.series.filter((r) => r.status === 'published').length).toBe(1);
    expect(list.series.filter((r) => r.status === 'suppressed').length).toBe(1);

    // A viewer never publishes; a non-owner (editor) cannot either.
    const editor: VerifiedIdentity = {
      firebaseUid: 'sandbox:m5a05-editor@onefpa.test',
      email: 'm5a05-editor@onefpa.test',
      displayName: 'Benchmark Editor',
    };
    const editorHeaders = await addMember(fixture, editor, 'editor');
    for (const headers of [viewerHeaders, editorHeaders]) {
      const denied = await fetch(`${base}/publish`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ metricKey: 'gross_margin_pct', vertical: 'saas', samples: ['60.00', '61.00', '62.00', '63.00', '64.00'] }),
      });
      expect(denied.status).toBe(403);
    }

    // Malformed cohorts are typed 422s, never 500s.
    const nonNumeric = await fetch(`${base}/publish`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        metricKey: 'gross_margin_pct',
        vertical: 'saas',
        samples: ['sixty', '62.00', '64.00', '66.00', '68.00'],
      }),
    });
    expect(nonNumeric.status).toBe(422);

    // minCohortSize < 5 is rejected at the API schema boundary with 422.
    const belowFloor = await fetch(`${base}/publish`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        metricKey: 'gross_margin_pct',
        vertical: 'saas',
        samples: ['60.00', '62.00', '64.00', '66.00', '68.00'],
        minCohortSize: 2,
      }),
    });
    expect(belowFloor.status).toBe(422);

    const audit = await verifyCompanyAuditLog(db, fixture.companyId);
    expect(audit.valid).toBe(true);
    const publishedRows = await db.query<{ company_id: string }>(
      `SELECT company_id FROM public_benchmark_series WHERE company_id = $1`,
      [fixture.companyId],
    );
    expect(publishedRows.rows.length).toBe(2);
  });
});

describe('WI-0089B M&A & fundraising persistence API (0033)', () => {
  it('ties saved deals to ma_oracle.json, enforces RBAC/422, and never posts to closed actuals', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:ma-owner@onefpa.test',
      email: 'ma-owner@onefpa.test',
      displayName: 'M&A Owner',
    };
    const fixture = await seedTenant(owner, 'Project Titan Acquirer', 'TITAN-HQ');
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:ma-viewer@onefpa.test',
      email: 'ma-viewer@onefpa.test',
      displayName: 'M&A Viewer',
    };
    const viewerHeaders = await addMember(fixture, viewer, 'viewer');
    const intruder: VerifiedIdentity = {
      firebaseUid: 'sandbox:ma-intruder@onefpa.test',
      email: 'ma-intruder@onefpa.test',
      displayName: 'M&A Intruder',
    };
    const base = `${baseUrl}/api/companies/${fixture.companyId}/ma`;

    expect((await fetch(`${base}/transactions`)).status).toBe(401);
    expect(await (await fetch(`${base}/transactions`, { headers: viewerHeaders })).json()).toEqual([]);
    expect(await (await fetch(`${base}/rounds`, { headers: viewerHeaders })).json()).toEqual([]);

    // Records created before the writes, so the "no posting to closed actuals" claim is provable.
    const glBefore = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM gl_line WHERE company_id = $1`,
      [fixture.companyId],
    );

    const acquisition = maOracle.acquisitionCase;
    const createdTx = await fetch(`${base}/transactions`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ dealName: 'Project Titan', input: acquisition.inputs }),
    });
    expect(createdTx.status).toBe(201);
    const txBody = (await createdTx.json()) as {
      record: { id: string; goodwill: string; proFormaEps: string; accretionStatus: string };
      result: Record<string, string>;
    };
    for (const [key, expected] of Object.entries(acquisition.expected)) {
      expect(String(txBody.result[key]), key).toBe(expected);
    }
    expect(txBody.record.goodwill).toBe(acquisition.expected.goodwill);
    expect(txBody.record.accretionStatus).toBe('accretive');

    // Viewer and foreign tenants are refused; a mismatch is a typed 422 with the engine's code.
    const viewerWrite = await fetch(`${base}/transactions`, {
      method: 'POST',
      headers: viewerHeaders,
      body: JSON.stringify({ dealName: 'Nope', input: acquisition.inputs }),
    });
    expect(viewerWrite.status).toBe(403);
    const foreignWrite = await fetch(`${base}/transactions`, {
      method: 'POST',
      headers: bearer(intruder),
      body: JSON.stringify({ dealName: 'Nope', input: acquisition.inputs }),
    });
    expect(foreignWrite.status).toBe(403);

    const mismatch = await fetch(`${base}/transactions`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        dealName: 'Broken Deal',
        input: { ...acquisition.inputs, cashConsideration: '600000.01' },
      }),
    });
    expect(mismatch.status).toBe(422);
    expect(((await mismatch.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'MA_CONSIDERATION_MISMATCH',
    );

    const invalidShares = await fetch(`${base}/transactions`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        dealName: 'No Shares',
        input: { ...acquisition.inputs, acquirerShares: '0' },
      }),
    });
    expect(invalidShares.status).toBe(422);

    // Cap table: exact oracle tie-out and a 100.00% total.
    const dilution = maOracle.dilutionCase;
    const createdRound = await fetch(`${base}/rounds`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ roundName: 'Series B', input: dilution.inputs }),
    });
    expect(createdRound.status).toBe(201);
    const roundBody = (await createdRound.json()) as {
      record: { founderOwnershipPct: string; postRoundTotalShares: string };
      result: Record<string, string>;
    };
    for (const [key, expected] of Object.entries(dilution.expected)) {
      expect(String(roundBody.result[key]), key).toBe(expected);
    }
    expect(roundBody.record.founderOwnershipPct).toBe(dilution.expected.founderOwnershipPct);

    const bogusRound = await fetch(`${base}/rounds`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        roundName: 'Bad Round',
        input: { ...dilution.inputs, preMoneyShares: '0' },
      }),
    });
    expect(bogusRound.status).toBe(422);

    // Reads come back canonical-decimal-string-only (E11), never JSON floats.
    const listedTx = await fetch(`${base}/transactions`, { headers: viewerHeaders });
    expect(listedTx.status).toBe(200);
    const txRows = (await listedTx.json()) as readonly { goodwill: string; proFormaEps: string }[];
    expect(txRows).toHaveLength(1);
    expect(typeof txRows[0]!.goodwill).toBe('string');
    expect(txRows[0]!.proFormaEps).toBe(acquisition.expected.proFormaEps);

    const listedRounds = await fetch(`${base}/rounds`, { headers: viewerHeaders });
    expect(((await listedRounds.json()) as readonly unknown[]).length).toBe(1);

    // Analytical only: no GL line was created by either write.
    const glAfter = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM gl_line WHERE company_id = $1`,
      [fixture.companyId],
    );
    expect(glAfter.rows[0]?.count).toBe(glBefore.rows[0]?.count);

    const audit = await verifyCompanyAuditLog(db, fixture.companyId);
    expect(audit.valid).toBe(true);
    const actions = await db.query<{ action: string; actor_id: string }>(
      `SELECT action, actor_id FROM audit_log
        WHERE company_id = $1 AND target_table IN ('ma_transaction', 'equity_round_instrument')`,
      [fixture.companyId],
    );
    expect(actions.rows.map((r) => r.action).sort()).toEqual([
      'ma.equity_round_created',
      'ma.transaction_created',
    ]);
    for (const row of actions.rows) {
      expect(row.actor_id).toBe(fixture.ownerId);
    }
  });
});

describe('WI-0090B Plugin runtime API (0034)', () => {
  it('evaluates plugin programs as audited dry-runs with fuel clamping and sandbox bans', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:plugin-owner@onefpa.test',
      email: 'plugin-owner@onefpa.test',
      displayName: 'Plugin Owner',
    };
    const fixture = await seedTenant(owner, 'Plugin Runtime Corp', 'PLUG-HQ');
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:plugin-viewer@onefpa.test',
      email: 'plugin-viewer@onefpa.test',
      displayName: 'Plugin Viewer',
    };
    const viewerHeaders = await addMember(fixture, viewer, 'viewer');
    const intruder: VerifiedIdentity = {
      firebaseUid: 'sandbox:plugin-intruder@onefpa.test',
      email: 'plugin-intruder@onefpa.test',
      displayName: 'Plugin Intruder',
    };

    // A real, active listing owned by this tenant (the FK target of every run).
    const edPub = createTestEd25519Publisher();
    const manifest = {
      slug: 'margin-suite',
      name: 'Margin Suite',
      publisherKey: edPub.publisherKey,
      version: '1.0.0',
      requestedScopes: ['read:statements'] as const,
    };
    const manifestSha256 = computeManifestDigest(manifest);
    const listingRes = await fetch(`${baseUrl}/api/companies/${fixture.companyId}/marketplace/listings`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        ...manifest,
        requestedScopes: [...manifest.requestedScopes],
        manifestSha256,
        signatureHex: edPub.signDigest(manifestSha256),
      }),
    });
    expect(listingRes.status).toBe(201);
    const listing = ((await listingRes.json()) as { listing: { id: string } }).listing;

    const runsBase = `${baseUrl}/api/companies/${fixture.companyId}/plugins/runs`;
    const evaluateBase = `${baseUrl}/api/companies/${fixture.companyId}/plugins/${listing.id}/evaluate`;

    expect((await fetch(runsBase)).status).toBe(401);
    expect(await (await fetch(runsBase, { headers: viewerHeaders })).json()).toEqual([]);

    const okCase = pluginOracle.cases.find((c) => c.id === 'gross_margin_expr');
    expect(okCase).toBeTruthy();

    // Uninstalled plugin evaluation is blocked with 403 PLUGIN_NOT_INSTALLED.
    const uninstalledEval = await fetch(evaluateBase, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ program: okCase!.program, inputs: okCase!.inputs }),
    });
    expect(uninstalledEval.status).toBe(403);
    expect(((await uninstalledEval.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'PLUGIN_NOT_INSTALLED',
    );

    // Install listing with consent before executing.
    const installRes = await fetch(`${baseUrl}/api/companies/${fixture.companyId}/marketplace/installs`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        listingId: listing.id,
        grantedScopes: ['read:statements'],
        consentConfirmed: true,
      }),
    });
    expect(installRes.status).toBe(201);
    const installedId = ((await installRes.json()) as { install: { id: string } }).install.id;

    // Records before the dry run, so "never writes actuals or plans" is provable.
    const before = await db.query<{ gl: string; plan: string }>(
      `SELECT (SELECT COUNT(*)::text FROM gl_line WHERE company_id = $1) AS gl,
              (SELECT COUNT(*)::text FROM plan_line WHERE company_id = $1) AS plan`,
      [fixture.companyId],
    );

    const okRes = await fetch(evaluateBase, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ program: okCase!.program, inputs: okCase!.inputs }),
    });
    expect(okRes.status).toBe(201);
    const okBody = (await okRes.json()) as {
      run: { status: string; fuelUsed: number; fuelLimit: number; listingId: string; outputJson: unknown };
      evaluation: { status: string; value: string | null; fuelUsed: number };
    };
    expect(okBody.evaluation.status).toBe('ok');
    expect(okBody.evaluation.value).toBe((okCase!.expected as { value?: string | null }).value);
    expect(okBody.run.status).toBe('ok');
    expect(okBody.run.fuelLimit).toBe(pluginOracle.maxFuelLimit);
    expect(okBody.run.fuelUsed).toBe(okBody.evaluation.fuelUsed);
    expect(okBody.run.listingId).toBe(listing.id);

    // Divide-by-zero is a null proposal, never Infinity/NaN.
    const zeroCase = pluginOracle.cases.find((c) => c.id === 'div_by_zero_safe_null');
    const zeroRes = await fetch(evaluateBase, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ program: zeroCase!.program, inputs: zeroCase!.inputs }),
    });
    expect(zeroRes.status).toBe(201);
    expect(((await zeroRes.json()) as { evaluation: { value: null } }).evaluation.value).toBeNull();

    // A hostile loop burns out the fuel budget and returns the typed sandbox error.
    const fuelCase = pluginOracle.cases.find((c) => c.id === 'fuel_exhaustion_abort');
    const fuelRes = await fetch(evaluateBase, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        program: fuelCase!.program,
        inputs: fuelCase!.inputs ?? {},
        // The oracle's own fuel budget: 50 repeats over a 10-step budget must abort.
        fuelLimit: fuelCase!.fuelLimit,
      }),
    });
    expect(fuelRes.status).toBe(201);
    const fuelBody = (await fuelRes.json()) as { run: { status: string; errorCode: string | null } };
    expect(fuelBody.run.status).toBe('error');
    expect(fuelBody.run.errorCode).toBe('PLUGIN_FUEL_EXCEEDED');

    // Requesting more than the hard ceiling is refused by the request schema itself (max 500).
    const overFuel = await fetch(evaluateBase, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ program: okCase!.program, inputs: okCase!.inputs, fuelLimit: 501 }),
    });
    expect(overFuel.status).toBe(422);

    // Every banned host identifier is a sandbox violation, never a silent window escape.
    const escapeCase = pluginOracle.cases.find((c) => c.id === 'sandbox_escape_rejected');
    const forbidden = escapeCase?.forbiddenIdentifiers ?? [];
    // All six banned host identifiers from the oracle are exercised (never a silent window escape).
    expect(forbidden).toHaveLength(6);
    for (const identifier of forbidden) {
      const violation = await fetch(evaluateBase, {
        method: 'POST',
        headers: fixture.ownerHeaders,
        body: JSON.stringify({ program: { var: identifier }, inputs: {} }),
      });
      expect(violation.status, identifier).toBe(201);
      const body = (await violation.json()) as { run: { status: string; errorCode: string | null } };
      expect(body.run.status, identifier).toBe('error');
      expect(body.run.errorCode, identifier).toBe('PLUGIN_SANDBOX_VIOLATION');
    }

    // Read-only roles and foreign tenants can never trigger execution.
    const viewerWrite = await fetch(evaluateBase, {
      method: 'POST',
      headers: viewerHeaders,
      body: JSON.stringify({ program: okCase!.program, inputs: okCase!.inputs }),
    });
    expect(viewerWrite.status).toBe(403);
    const foreignWrite = await fetch(evaluateBase, {
      method: 'POST',
      headers: bearer(intruder),
      body: JSON.stringify({ program: okCase!.program, inputs: okCase!.inputs }),
    });
    expect(foreignWrite.status).toBe(403);

    // An unknown listing id is a 404, not a crash.
    const missing = await fetch(
      `${baseUrl}/api/companies/${fixture.companyId}/plugins/99999999-9999-4999-8999-999999999999/evaluate`,
      {
        method: 'POST',
        headers: fixture.ownerHeaders,
        body: JSON.stringify({ program: okCase!.program, inputs: okCase!.inputs }),
      },
    );
    expect(missing.status).toBe(404);

    // Every run is persisted and readable, newest first.
    const listed = await fetch(runsBase, { headers: viewerHeaders });
    expect(listed.status).toBe(200);
    const runs = (await listed.json()) as readonly { status: string; fuelUsed: number }[];
    expect(runs.length).toBe(2 + 1 + forbidden.length);
    expect(runs[0]!.status).toBe('error');

    // Dry run only: no actual, plan, or GL line was produced by any evaluation.
    const after = await db.query<{ gl: string; plan: string }>(
      `SELECT (SELECT COUNT(*)::text FROM gl_line WHERE company_id = $1) AS gl,
              (SELECT COUNT(*)::text FROM plan_line WHERE company_id = $1) AS plan`,
      [fixture.companyId],
    );
    expect(after.rows[0]?.gl).toBe(before.rows[0]?.gl);
    expect(after.rows[0]?.plan).toBe(before.rows[0]?.plan);

    const audit = await verifyCompanyAuditLog(db, fixture.companyId);
    expect(audit.valid).toBe(true);
    const auditActions = await db.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE company_id = $1 AND target_table = 'plugin_execution_run'`,
      [fixture.companyId],
    );
    expect(auditActions.rows.length).toBe(2 + 1 + forbidden.length);
    expect(new Set(auditActions.rows.map((r) => r.action))).toEqual(new Set(['plugin.run_evaluated']));

    // Uninstalling blocks subsequent plugin evaluation with 403 PLUGIN_NOT_INSTALLED.
    const uninstallRes = await fetch(
      `${baseUrl}/api/companies/${fixture.companyId}/marketplace/installs/${installedId}`,
      { method: 'DELETE', headers: fixture.ownerHeaders },
    );
    expect(uninstallRes.status).toBe(200);
    const afterUninstallEval = await fetch(evaluateBase, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ program: okCase!.program, inputs: okCase!.inputs }),
    });
    expect(afterUninstallEval.status).toBe(403);
  });
});

describe('WI-0091B AI copilot chokepoint API (0035)', () => {
  it('records cited proposals without mutating plans, and applies only on explicit owner action', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:copilot-owner@onefpa.test',
      email: 'copilot-owner@onefpa.test',
      displayName: 'Copilot Owner',
    };
    const fixture = await seedTenant(owner, 'Copilot Review Corp', 'COP-HQ');
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:copilot-viewer@onefpa.test',
      email: 'copilot-viewer@onefpa.test',
      displayName: 'Copilot Viewer',
    };
    const viewerHeaders = await addMember(fixture, viewer, 'viewer');
    const base = `${baseUrl}/api/companies/${fixture.companyId}/ai/copilot`;

    expect((await fetch(`${base}/sessions`)).status).toBe(401);
    expect(await (await fetch(`${base}/sessions`, { headers: viewerHeaders })).json()).toEqual([]);

    const before = await db.query<{ gl: string; plan: string; egress: string }>(
      `SELECT (SELECT COUNT(*)::text FROM gl_line WHERE company_id = $1) AS gl,
              (SELECT COUNT(*)::text FROM plan_line WHERE company_id = $1) AS plan,
              (SELECT COUNT(*)::text FROM ai_egress_audit WHERE company_id = $1) AS egress`,
      [fixture.companyId],
    );

    const stressCase = copilotOracle.cases.find((c) => c.id === 'revenue_stress_minus_10pct');
    expect(stressCase).toBeTruthy();
    const proposeRes = await fetch(`${base}/propose`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        statementLineKey: stressCase!.statementLineKey,
        periodCode: stressCase!.periodCode,
        baseAmount: stressCase!.baseAmount,
        stressPct: stressCase!.stressPct,
        requestedSteps: 3,
      }),
    });
    expect(proposeRes.status).toBe(201);
    const proposed = (await proposeRes.json()) as {
      session: { id: string; status: string; stepCount: number; proposal: { proposedAmount: string } };
      proposal: {
        proposedAmount: string;
        deltaAmount: string;
        stepCount: number;
        allNumeralsCited: boolean;
        mutatesDatabaseOnPropose: boolean;
        disclosure: string;
        requiredCitation: string;
        steps: readonly { citation: string }[];
      };
    };
    expect(proposed.session.status).toBe('proposed');
    expect(proposed.proposal.proposedAmount).toBe('90000.00');
    expect(proposed.proposal.deltaAmount).toBe('-10000.00');
    expect(proposed.proposal.stepCount).toBe(3);
    expect(proposed.proposal.allNumeralsCited).toBe(true);
    expect(proposed.proposal.mutatesDatabaseOnPropose).toBe(false);
    expect(proposed.proposal.disclosure).toBe('AI-drafted — verify before use');
    expect(proposed.proposal.requiredCitation).toBe('[cite:pl.revenue.product:P01]');
    for (const step of proposed.proposal.steps) {
      expect(step.citation).toBe('[cite:pl.revenue.product:P01]');
    }

    // Proposing is inert: no actual, plan or GL row was created, but an egress audit row was.
    const afterPropose = await db.query<{ gl: string; plan: string; egress: string }>(
      `SELECT (SELECT COUNT(*)::text FROM gl_line WHERE company_id = $1) AS gl,
              (SELECT COUNT(*)::text FROM plan_line WHERE company_id = $1) AS plan,
              (SELECT COUNT(*)::text FROM ai_egress_audit WHERE company_id = $1) AS egress`,
      [fixture.companyId],
    );
    expect(afterPropose.rows[0]?.gl).toBe(before.rows[0]?.gl);
    expect(afterPropose.rows[0]?.plan).toBe(before.rows[0]?.plan);
    expect(Number(afterPropose.rows[0]?.egress)).toBe(Number(before.rows[0]?.egress) + 1);

    const featureRow = await db.query<{ feature: string }>(
      `SELECT feature FROM ai_egress_audit WHERE company_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [fixture.companyId],
    );
    expect(featureRow.rows[0]?.feature).toBe('copilot_proposal');

    // A 7-step request is a typed 422 rather than a truncated trace.
    const overSteps = await fetch(`${base}/propose`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        statementLineKey: 'pl.revenue.product',
        periodCode: 'P01',
        baseAmount: '100000.00',
        stressPct: '-10.00',
        requestedSteps: 7,
      }),
    });
    expect(overSteps.status).toBe(422);

    // Only an owner/editor may apply, and only explicitly.
    const viewerApply = await fetch(`${base}/${proposed.session.id}/apply`, {
      method: 'POST',
      headers: viewerHeaders,
    });
    expect(viewerApply.status).toBe(403);
    const viewerPropose = await fetch(`${base}/propose`, {
      method: 'POST',
      headers: viewerHeaders,
      body: JSON.stringify({
        statementLineKey: 'pl.revenue.product',
        periodCode: 'P01',
        baseAmount: '100000.00',
        stressPct: '-10.00',
      }),
    });
    expect(viewerPropose.status).toBe(403);

    const appliedRes = await fetch(`${base}/${proposed.session.id}/apply`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
    });
    expect(appliedRes.status).toBe(200);
    const applied = (await appliedRes.json()) as { status: string; appliedBy: string | null };
    expect(applied.status).toBe('applied');
    expect(applied.appliedBy).toBe(fixture.ownerId);

    // Applying twice is refused.
    const reapply = await fetch(`${base}/${proposed.session.id}/apply`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
    });
    expect(reapply.status).toBe(422);

    // Still inert after apply: the session status moved, no actual or plan line did.
    const afterApply = await db.query<{ gl: string; plan: string }>(
      `SELECT (SELECT COUNT(*)::text FROM gl_line WHERE company_id = $1) AS gl,
              (SELECT COUNT(*)::text FROM plan_line WHERE company_id = $1) AS plan`,
      [fixture.companyId],
    );
    expect(afterApply.rows[0]?.gl).toBe(before.rows[0]?.gl);
    expect(afterApply.rows[0]?.plan).toBe(before.rows[0]?.plan);

    const sessions = await fetch(`${base}/sessions`, { headers: viewerHeaders });
    expect(sessions.status).toBe(200);
    const listed = (await sessions.json()) as readonly { status: string; proposal: { stepCount: number } }[];
    expect(listed).toHaveLength(1);
    expect(listed[0]!.status).toBe('applied');
    expect(listed[0]!.proposal.stepCount).toBe(3);

    const audit = await verifyCompanyAuditLog(db, fixture.companyId);
    expect(audit.valid).toBe(true);
    const actions = await db.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE company_id = $1 AND target_table = 'ai_copilot_session'`,
      [fixture.companyId],
    );
    expect(actions.rows.map((r) => r.action).sort()).toEqual([
      'ai.copilot_applied',
      'ai.copilot_proposed',
    ]);
  });
});

describe('WI-0092A Ecosystem payouts & instant revocation (0036)', () => {
  it('splits payouts to the oracle, blocks a revoked publisher immediately, and never writes GL', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:payout-owner@onefpa.test',
      email: 'payout-owner@onefpa.test',
      displayName: 'Payout Owner',
    };
    const fixture = await seedTenant(owner, 'Ecosystem Studio Inc', 'ECO-HQ');
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:payout-viewer@onefpa.test',
      email: 'payout-viewer@onefpa.test',
      displayName: 'Ecosystem Viewer',
    };
    const viewerHeaders = await addMember(fixture, viewer, 'viewer');
    const market = `${baseUrl}/api/companies/${fixture.companyId}/marketplace`;

    expect((await fetch(`${market}/publishers`)).status).toBe(401);
    expect(await (await fetch(`${market}/publishers`, { headers: viewerHeaders })).json()).toEqual([]);

    // Only an owner may register a publisher.
    const viewerPublisher = await fetch(`${market}/publishers`, {
      method: 'POST',
      headers: viewerHeaders,
      body: JSON.stringify({ publisherKey: 'viewer-labs', displayName: 'Viewer Labs' }),
    });
    expect(viewerPublisher.status).toBe(403);

    const payoutPub = createTestEd25519Publisher();
    const publisherRes = await fetch(`${market}/publishers`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ publisherKey: payoutPub.publisherKey, displayName: 'OneFPA Labs', kycStatus: 'verified' }),
    });
    expect(publisherRes.status).toBe(201);
    const publisher = (await publisherRes.json()) as { id: string; status: string; kycStatus: string };
    expect(publisher.status).toBe('active');
    expect(publisher.kycStatus).toBe('verified');

    // A duplicate publisher key is a typed 422, not a silent upsert.
    const duplicate = await fetch(`${market}/publishers`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ publisherKey: payoutPub.publisherKey, displayName: 'Duplicate' }),
    });
    expect(duplicate.status).toBe(422);

    const glBefore = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM gl_line WHERE company_id = $1`,
      [fixture.companyId],
    );

    // Every oracle split case is reproduced through the HTTP boundary with exact strings.
    for (const oracleCase of payoutOracle.cases.filter((c) => c.expected !== undefined)) {
      const res = await fetch(`${market}/payouts`, {
        method: 'POST',
        headers: fixture.ownerHeaders,
        body: JSON.stringify({
          publisherId: publisher.id,
          periodCode: 'P01',
          grossAmount: oracleCase.grossAmount,
          publisherShareBps: oracleCase.publisherShareBps,
          platformShareBps: oracleCase.platformShareBps,
        }),
      });
      expect(res.status, oracleCase.id).toBe(201);
      const body = (await res.json()) as {
        record: { publisherAmount: string; platformAmount: string; payoutStatus: string };
        split: { sumCheck: string };
      };
      expect(body.record.publisherAmount, oracleCase.id).toBe(oracleCase.expected!.publisherAmount);
      expect(body.record.platformAmount, oracleCase.id).toBe(oracleCase.expected!.platformAmount);
      expect(body.record.payoutStatus, oracleCase.id).toBe(oracleCase.expected!.payoutStatus);
      expect(body.split.sumCheck, oracleCase.id).toBe(oracleCase.expected!.sumCheck);
    }

    // Viewer cannot record a payout.
    const viewerPayout = await fetch(`${market}/payouts`, {
      method: 'POST',
      headers: viewerHeaders,
      body: JSON.stringify({
        publisherId: publisher.id,
        periodCode: 'P01',
        grossAmount: '100.00',
        publisherShareBps: 8000,
        platformShareBps: 2000,
      }),
    });
    expect(viewerPayout.status).toBe(403);

    // A malformed split (bps not summing to 10000) is a typed 422.
    const badSplit = await fetch(`${market}/payouts`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        publisherId: publisher.id,
        periodCode: 'P01',
        grossAmount: '100.00',
        publisherShareBps: 8000,
        platformShareBps: 1000,
      }),
    });
    expect(badSplit.status).toBe(422);

    // Register a listing under that publisher, install it, and prove evaluation works before revocation.
    const manifest = {
      slug: 'payout-suite',
      name: 'Payout Suite',
      publisherKey: payoutPub.publisherKey,
      version: '1.0.0',
      requestedScopes: ['read:statements'] as const,
    };
    const manifestSha256 = computeManifestDigest(manifest);
    const listingRes = await fetch(`${market}/listings`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        ...manifest,
        requestedScopes: [...manifest.requestedScopes],
        manifestSha256,
        signatureHex: payoutPub.signDigest(manifestSha256),
      }),
    });
    expect(listingRes.status).toBe(201);
    const listing = ((await listingRes.json()) as { listing: { id: string } }).listing;

    // Install it first (plugins require an active install before evaluation).
    const installRes = await fetch(`${market}/installs`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        listingId: listing.id,
        grantedScopes: ['read:statements'],
        consentConfirmed: true,
      }),
    });
    expect(installRes.status).toBe(201);

    const evaluateUrl = `${baseUrl}/api/companies/${fixture.companyId}/plugins/${listing.id}/evaluate`;
    const program = { op: 'mul', left: { var: 'revenue' }, right: { lit: '1.00' } };
    const okEvaluate = await fetch(evaluateUrl, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ program, inputs: { revenue: '10.00' } }),
    });
    expect(okEvaluate.status).toBe(201);

    // Owner kill switch: revocation marks the publisher and its installs, immediately.
    const revokeRes = await fetch(`${market}/publishers/${publisher.id}/revoke`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
    });
    expect(revokeRes.status).toBe(200);
    const revoked = (await revokeRes.json()) as { publisher: { status: string }; revokedInstalls: number };
    expect(revoked.publisher.status).toBe('revoked');
    expect(revoked.revokedInstalls).toBe(1);

    // Revocation is instant and absolute for execution.
    const blocked = await fetch(evaluateUrl, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ program, inputs: { revenue: '10.00' } }),
    });
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'PUBLISHER_REVOKED',
    );

    // A revoked publisher can never receive a new payout.
    const revokedPayout = await fetch(`${market}/payouts`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        publisherId: publisher.id,
        periodCode: 'P02',
        grossAmount: '1000.00',
        publisherShareBps: 8000,
        platformShareBps: 2000,
      }),
    });
    expect(revokedPayout.status).toBe(422);
    expect(((await revokedPayout.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'PUBLISHER_REVOKED',
    );

    // Revoking twice is a typed 422, and a viewer can never revoke.
    const revokeAgain = await fetch(`${market}/publishers/${publisher.id}/revoke`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
    });
    expect(revokeAgain.status).toBe(422);

    // Settlement only: no GL line was created by any payout (`BIL3`).
    const glAfter = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM gl_line WHERE company_id = $1`,
      [fixture.companyId],
    );
    expect(glAfter.rows[0]?.count).toBe(glBefore.rows[0]?.count);

    const listedPayouts = await fetch(`${market}/payouts`, { headers: viewerHeaders });
    expect(listedPayouts.status).toBe(200);
    const payouts = (await listedPayouts.json()) as readonly { publisherAmount: string; payoutStatus: string }[];
    expect(payouts).toHaveLength(payoutOracle.cases.filter((c) => c.expected !== undefined).length);
    expect(typeof payouts[0]!.publisherAmount).toBe('string');

    const audit = await verifyCompanyAuditLog(db, fixture.companyId);
    expect(audit.valid).toBe(true);
    const actions = await db.query<{ action: string }>(
      `SELECT action FROM audit_log
        WHERE company_id = $1
          AND target_table IN ('publisher_account', 'marketplace_usage_payout')`,
      [fixture.companyId],
    );
    const actionSet = new Set(actions.rows.map((r) => r.action));
    expect(actionSet.has('marketplace.publisher_created')).toBe(true);
    expect(actionSet.has('marketplace.publisher_revoked')).toBe(true);
    expect(actionSet.has('marketplace.payout_recorded')).toBe(true);
  });
});

describe('WI-0093A Licensed partner benchmark feeds (0037)', () => {
  it('ingests an attributed, checksum-verified feed and rejects tampered or unattributed payloads', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:partner-owner@onefpa.test',
      email: 'partner-owner@onefpa.test',
      displayName: 'Partner Owner',
    };
    const fixture = await seedTenant(owner, 'Partner Benchmarks Corp', 'PART-HQ');
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:partner-viewer@onefpa.test',
      email: 'partner-viewer@onefpa.test',
      displayName: 'Partner Viewer',
    };
    const viewerHeaders = await addMember(fixture, viewer, 'viewer');
    const base = `${baseUrl}/api/companies/${fixture.companyId}/benchmarks/partner-feeds`;

    expect((await fetch(base)).status).toBe(401);
    expect(await (await fetch(base, { headers: viewerHeaders })).json()).toEqual([]);

    const feed = partnerBenchmarkOracle.feed;
    const digest = computePartnerFeedDigest(feed.points);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);

    // Viewers may read but never ingest.
    const viewerWrite = await fetch(base, {
      method: 'POST',
      headers: viewerHeaders,
      body: JSON.stringify({ ...feed, payloadSha256: digest }),
    });
    expect(viewerWrite.status).toBe(403);

    const created = await fetch(base, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ ...feed, payloadSha256: digest }),
    });
    expect(created.status).toBe(201);
    const stored = (await created.json()) as {
      id: string;
      partnerName: string;
      licenseId: string;
      vintage: string;
      payloadSha256: string;
      status: string;
      points: readonly { metricKey: string; p25: string; p50: string; p75: string; cohortSize: number }[];
    };
    expect(stored.partnerName).toBe(feed.partnerName);
    expect(stored.licenseId).toBe(feed.licenseId);
    expect(stored.vintage).toBe(feed.vintage);
    expect(stored.payloadSha256).toBe(digest);
    expect(stored.status).toBe('active');
    expect(stored.points).toHaveLength(feed.points.length);
    for (const point of feed.points) {
      const match = stored.points.find((p) => p.metricKey === point.metricKey);
      expect(match, point.metricKey).toBeTruthy();
      expect(match!.p25).toBe(point.p25);
      expect(match!.p50).toBe(point.p50);
      expect(match!.p75).toBe(point.p75);
      expect(match!.cohortSize).toBe(point.cohortSize);
    }

    // Missing attribution -> typed 422.
    const unattributed = await fetch(base, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ ...feed, partnerName: '   ', payloadSha256: digest }),
    });
    expect(unattributed.status).toBe(422);
    expect(
      ((await unattributed.json()) as { error: { details: { code: string } } }).error.details.code,
    ).toBe('BENCHMARK_ATTRIBUTION_REQUIRED');

    // Tampered percentile -> typed 422 checksum mismatch (the original digest no longer matches).
    const tampered = await fetch(base, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        ...feed,
        points: feed.points.map((point: { metricKey: string; p25: string; p50: string; p75: string; cohortSize: number }, index: number) =>
          index === 0 ? { ...point, p50: '99.99' } : point,
        ),
        payloadSha256: digest,
      }),
    });
    expect(tampered.status).toBe(422);
    expect(
      ((await tampered.json()) as { error: { details: { code: string } } }).error.details.code,
    ).toBe('BENCHMARK_CHECKSUM_MISMATCH');

    // The licensed feed never contaminates the k-anonymous v1 public cohort surface.
    const publicSeries = await fetch(
      `${baseUrl}/api/companies/${fixture.companyId}/benchmarks`,
      { headers: viewerHeaders },
    );
    expect(publicSeries.status).toBe(200);
    expect(((await publicSeries.json()) as { series: readonly unknown[] }).series).toEqual([]);

    const listed = await fetch(base, { headers: viewerHeaders });
    expect(listed.status).toBe(200);
    const feeds = (await listed.json()) as readonly { points: readonly unknown[] }[];
    expect(feeds).toHaveLength(1);
    expect(feeds[0]!.points).toHaveLength(feed.points.length);

    const audit = await verifyCompanyAuditLog(db, fixture.companyId);
    expect(audit.valid).toBe(true);
    const actions = await db.query<{ action: string }>(
      `SELECT action FROM audit_log
        WHERE company_id = $1 AND target_table = 'licensed_benchmark_feed'`,
      [fixture.companyId],
    );
    expect(actions.rows.map((r) => r.action)).toEqual(['benchmarks.partner_feed_ingested']);
  });
});

describe('FIX-11: Public OpenAPI 3.1 contract & BI star-schema oracle tie-out', () => {
  it('validates docs/openapi/v1.json parameters, schemas, ApiErrorEnvelope, and per-operation scopes', () => {
    const raw = readFileSync(join(process.cwd(), 'docs/openapi/v1.json'), 'utf8');
    const spec = JSON.parse(raw) as {
      openapi: string;
      paths: Record<string, {
        get?: {
          'x-required-scopes'?: string[];
          security?: Array<Record<string, string[]>>;
          parameters?: Array<Record<string, unknown>>;
          responses: Record<string, Record<string, unknown>>;
        };
      }>;
      components: {
        securitySchemes: Record<string, unknown>;
        parameters: Record<string, unknown>;
        responses: Record<string, unknown>;
        schemas: {
          ApiErrorEnvelope?: unknown;
          TrialBalanceResponse?: unknown;
          FinancialStatementsResponse?: unknown;
          WebhookListResponse?: unknown;
          FeatureFlagsResponse?: unknown;
          BiDatasetName?: { enum?: string[] };
          BiExportResponse?: unknown;
        };
      };
    };

    expect(spec.openapi).toBe('3.1.0');
    expect(spec.components.securitySchemes['ApiKeyAuth']).toBeTruthy();
    expect(spec.components.parameters['PeriodQuery']).toBeTruthy();
    expect(spec.components.parameters['YearQuery']).toBeTruthy();
    expect(spec.components.schemas.ApiErrorEnvelope).toBeTruthy();
    expect(spec.components.schemas.TrialBalanceResponse).toBeTruthy();
    expect(spec.components.schemas.FinancialStatementsResponse).toBeTruthy();
    expect(spec.components.schemas.WebhookListResponse).toBeTruthy();
    expect(spec.components.schemas.FeatureFlagsResponse).toBeTruthy();
    expect(spec.components.schemas.BiExportResponse).toBeTruthy();
    expect(spec.components.schemas.BiDatasetName?.enum).toEqual(biStarOracle.views);

    const expectedScopes: Record<string, string[]> = {
      '/trial-balance': ['read:trial_balance'],
      '/statements': ['read:statements'],
      '/webhooks': ['read:webhooks'],
      '/flags': ['read:flags'],
      '/bi/exports/{dataset}': [...biStarOracle.requiredScopes],
    };

    for (const [pathKey, requiredScopes] of Object.entries(expectedScopes)) {
      const op = spec.paths[pathKey]?.get;
      expect(op, `${pathKey} GET missing`).toBeTruthy();
      expect(op!['x-required-scopes']).toEqual(requiredScopes);
      expect(op!.security).toEqual([{ ApiKeyAuth: requiredScopes }]);
      expect(op!.responses['200']).toBeTruthy();
      expect(op!.responses['401']).toEqual({ $ref: '#/components/responses/UnauthorizedError' });
      expect(op!.responses['403']).toEqual({ $ref: '#/components/responses/ForbiddenError' });
      expect(op!.responses['422']).toEqual({ $ref: '#/components/responses/ValidationError' });
    }
  });

  it('ties out exported star-schema BI views strictly against fixtures/oracles/bi/star_schema_expected.json', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:fix11-bi-oracle@onefpa.test',
      email: 'fix11-bi-oracle@onefpa.test',
      displayName: 'FIX11 BI Oracle Owner',
    };
    const fixture = await seedTenant(owner, 'FIX11 BI Oracle Corp', 'BI-ORA');

    const chartCsv = [
      'code,name,type,normal_side,statement_line_key',
      '1000,Operating Cash,asset,debit,bs.asset.cash',
      '4000,Enterprise Revenue,revenue,credit,pl.revenue.service',
    ].join('\n');
    const chartRes = await fetch(`${baseUrl}/api/companies/${fixture.companyId}/chart/import`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ csvText: chartCsv }),
    });
    expect(chartRes.status).toBe(201);

    const budgetCsv = [
      'account_code,period,amount',
      '4000,P01,125000.00',
    ].join('\n');
    const budgetRes = await fetch(`${baseUrl}/api/companies/${fixture.companyId}/budget/import`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ csvText: budgetCsv, fiscalYear: 2026, sourceFilename: 'bi-oracle-budget.csv' }),
    });
    expect(budgetRes.status).toBe(201);

    const glCsv = [
      'entry_ref,date,account_code,description,debit,credit',
      'JE-BI-01,2026-01-15,1000,Annual invoice cash receipt,75000.00,',
      'JE-BI-01,2026-01-15,4000,Annual invoice revenue,,75000.00',
      'JE-BI-02,2026-02-15,1000,Expansion cash receipt,50000.00,',
      'JE-BI-02,2026-02-15,4000,Expansion revenue,,50000.00',
    ].join('\n');
    const importRes = await fetch(`${baseUrl}/api/companies/${fixture.companyId}/import/commit`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ kind: 'actuals', sourceFilename: 'bi-oracle-gl.csv', csvText: glCsv }),
    });
    expect(importRes.status).toBe(201);

    const biKeyRes = await fetch(`${baseUrl}/api/companies/${fixture.companyId}/developer/keys`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ name: 'FIX11 Oracle BI Key', scopes: [...biStarOracle.requiredScopes] }),
    });
    expect(biKeyRes.status).toBe(201);
    const { rawToken } = (await biKeyRes.json()) as { rawToken: string };

    const viewRows = new Map<string, number>();
    let factBody: {
      dataset: string;
      rowCount: number;
      payloadSha256: string;
      totalDebit: string;
      totalCredit: string;
      rows: Array<{ debit?: string; credit?: string }>;
    } | null = null;

    for (const viewName of biStarOracle.views) {
      const res = await fetch(`${baseUrl}/v1/bi/exports/${viewName}`, {
        headers: { 'x-api-key': rawToken },
      });
      expect(res.status, `view ${viewName}`).toBe(200);
      const body = (await res.json()) as {
        dataset: string;
        rowCount: number;
        payloadSha256: string;
        totalDebit: string;
        totalCredit: string;
        rows: Array<{ debit?: string; credit?: string }>;
      };
      expect(body.dataset).toBe(viewName);
      expect(body.rowCount).toBeGreaterThan(0);
      expect(body.rows).toHaveLength(body.rowCount);
      viewRows.set(viewName, body.rowCount);
      if (viewName === 'fact_gl_actuals') {
        factBody = body;
      }
    }

    expect(viewRows.get('dim_account')).toBeGreaterThanOrEqual(2);
    expect(viewRows.get('dim_entity')).toBeGreaterThanOrEqual(1);
    expect(viewRows.get('dim_period')).toBe(12);
    expect(viewRows.get('fact_gl_actuals')).toBe(4);
    expect(viewRows.get('fact_plan')).toBe(1);

    expect(factBody).not.toBeNull();
    expect(serialize(money(factBody!.totalDebit), 2)).toBe(biStarOracle.expectedTieOut.totalDebit);
    expect(serialize(money(factBody!.totalCredit), 2)).toBe(biStarOracle.expectedTieOut.totalCredit);
    expect(serialize(sub(money(factBody!.totalDebit), money(factBody!.totalCredit)), 2)).toBe(
      biStarOracle.expectedTieOut.imbalanceDelta,
    );

    const recomputedDebit = sum(factBody!.rows.map((r) => money(String(r.debit ?? '0'))));
    const recomputedCredit = sum(factBody!.rows.map((r) => money(String(r.credit ?? '0'))));
    expect(serialize(recomputedDebit, 2)).toBe(biStarOracle.expectedTieOut.totalDebit);
    expect(serialize(recomputedCredit, 2)).toBe(biStarOracle.expectedTieOut.totalCredit);

    if (biStarOracle.expectedTieOut.readOnlyEnforcement) {
      const writeAttempt = await fetch(`${baseUrl}/v1/bi/exports/fact_gl_actuals`, {
        method: 'POST',
        headers: { 'x-api-key': rawToken, 'content-type': 'application/json' },
        body: JSON.stringify({ tamper: true }),
      });
      expect(writeAttempt.status).toBe(403);
      expect(((await writeAttempt.json()) as { error: { code: string } }).error.code).toBe(
        biStarOracle.expectedTieOut.readOnlyErrorCode,
      );
    }
  });
});

