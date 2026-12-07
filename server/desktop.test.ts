import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSpineApp } from './app.js';
import { createSandboxTokenVerifier, issueSandboxToken, type VerifiedIdentity } from './auth/session.js';
import { verifyCompanyAuditLog } from './audit/index.js';
import { openSandboxDatabase, type DatabaseHandle } from './db/client.js';
import { applyMigrations } from './db/migrate.js';
import { createComputeWorkerPool } from './workers/pool.js';
import mcOracle from '../fixtures/oracles/montecarlo/mc_oracle.json' with { type: 'json' };

/**
 * Wave 10 Windows 11 Desktop HTTP suite (`DEC-047`, `ADR-0006`, `§14.10`).
 *
 * Kept out of `server/server.test.ts` (and of `server/m5_m6.test.ts`) so the `forks` server-http
 * project still fits the `<60s` `npm run verify` budget; see `SESSION_START.md` "Test Parallelism".
 */

const SECRET = 'desktop-sandbox-secret-long-enough-0123456789';

let db: DatabaseHandle;
let server: Server;
let baseUrl = '';

const OWNER: VerifiedIdentity = {
  firebaseUid: 'sandbox:desktop-owner@onefpa.test',
  email: 'desktop-owner@onefpa.test',
  displayName: 'Desktop Owner',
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
  readonly ownerHeaders: Record<string, string>;
}

async function seedTenant(owner: VerifiedIdentity, companyName: string): Promise<TenantFixture> {
  const ownerHeaders = bearer(owner);
  const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({
      companyName,
      baseCurrency: 'USD',
      calendarKind: '12month',
      fiscalYear: 2026,
      entityCode: 'DESK-HQ',
      entityName: `${companyName} HQ`,
    }),
  });
  expect(setupRes.status).toBe(201);
  const setup = (await setupRes.json()) as { companyId: string };

  const ownerRes = await db.query<{ user_id: string }>(
    `SELECT user_id FROM membership WHERE company_id = $1 AND role = 'owner' LIMIT 1`,
    [setup.companyId],
  );
  const ownerId = ownerRes.rows[0]?.user_id;
  expect(ownerId).toBeTruthy();
  return { companyId: setup.companyId, ownerId: ownerId as string, ownerHeaders };
}

beforeAll(async () => {
  db = await openSandboxDatabase();
  await applyMigrations(db);
  const started = await listen(
    createSpineApp({ db, verifier: createSandboxTokenVerifier({ secret: SECRET }), sandboxSecret: SECRET }),
  );
  server = started.server;
  baseUrl = started.baseUrl;
}, 120_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

describe('WI-0095A Desktop loopback & local backup', () => {
  it('gates desktop mode on loopback + token, and audits backup/restore with checksum enforcement', async () => {
    const fixture = await seedTenant(OWNER, 'Desktop Local Co');

    // Desktop mode is a strict channel gate: a non-loopback Host can never reach an API route.
    const desktopApp = createSpineApp({
      db,
      verifier: createSandboxTokenVerifier({ secret: SECRET }),
      sandboxSecret: null,
      desktopMode: true,
    });
    const desktop = await listen(desktopApp);
    try {
      // `fetch` silently drops a custom Host header, so the spoofed-host probe uses node:http.
      const spoofed = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const port = Number.parseInt(new URL(desktop.baseUrl).port, 10);
        const req = httpRequest(
          {
            host: '127.0.0.1',
            port,
            path: `/api/companies/${fixture.companyId}/desktop/backup`,
            method: 'POST',
            headers: { ...fixture.ownerHeaders, host: '192.168.1.50' },
          },
          (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => {
              body += chunk;
            });
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
          },
        );
        req.on('error', reject);
        req.end();
      });
      expect(spoofed.status).toBe(403);
      expect((JSON.parse(spoofed.body) as { error: { code: string } }).error.code).toBe(
        'DESKTOP_LOOPBACK_ONLY',
      );

      // The same request over real loopback passes the channel gate (and is a 401 without a token,
      // proving the gate did not swallow authentication).
      const loopbackNoAuth = await fetch(`${desktop.baseUrl}/healthz`);
      expect(loopbackNoAuth.status).toBe(200);
      const loopbackApi = await fetch(`${desktop.baseUrl}/api/session/workspace`);
      expect(loopbackApi.status).toBe(401);
    } finally {
      await new Promise<void>((resolve) => desktop.server.close(() => resolve()));
    }

    // Web mode (default) is unaffected by the desktop gate.
    const base = `${baseUrl}/api/companies/${fixture.companyId}/desktop`;

    const unauthenticated = await fetch(`${base}/backup`, { method: 'POST' });
    expect(unauthenticated.status).toBe(401);

    // Seed a viewer membership before backup so audit_log has >1 entries and COUNT(*) is not conflated with LIMIT 1.
    const viewerIdentity: VerifiedIdentity = {
      firebaseUid: 'sandbox:desktop-viewer@onefpa.test',
      email: 'desktop-viewer@onefpa.test',
      displayName: 'Desktop Viewer',
    };
    const added = await fetch(`${baseUrl}/api/companies/${fixture.companyId}/members`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        email: viewerIdentity.email,
        displayName: viewerIdentity.displayName,
        role: 'viewer',
      }),
    });
    expect(added.status).toBe(201);

    const preBackupCountRes = await db.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM audit_log WHERE company_id = $1`,
      [fixture.companyId],
    );
    const expectedAuditCount = Number(preBackupCountRes.rows[0]?.count ?? 0);
    expect(expectedAuditCount).toBeGreaterThan(1);

    const backupRes = await fetch(`${base}/backup`, { method: 'POST', headers: fixture.ownerHeaders });
    expect(backupRes.status).toBe(200);
    const backup = (await backupRes.json()) as {
      envelope: {
        formatVersion: string;
        companyId: string;
        companyName: string;
        baseCurrency: string;
        exportedAt: string;
        auditTipHash: string | null;
        auditEntryCount: number;
        snapshotSha256: string;
      };
      fileSuggestedName: string;
    };
    expect(backup.envelope.companyId).toBe(fixture.companyId);
    expect(backup.envelope.companyName).toBe('Desktop Local Co');
    expect(backup.envelope.baseCurrency).toBe('USD');
    expect(backup.envelope.auditEntryCount).toBe(expectedAuditCount);
    expect(backup.envelope.snapshotSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(backup.fileSuggestedName.endsWith('.backup.json')).toBe(true);
    // No credentials or secret hashes ever leave in a backup envelope (`SEC4`).
    const serialized = JSON.stringify(backup);
    expect(serialized.includes('secret_hash')).toBe(false);
    expect(serialized.includes('password')).toBe(false);

    const restoredRes = await fetch(`${base}/restore`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ envelope: backup.envelope, acknowledgeOverwrite: true }),
    });
    expect(restoredRes.status).toBe(200);
    const restored = (await restoredRes.json()) as { restored: boolean; snapshotSha256: string };
    expect(restored.restored).toBe(true);
    expect(restored.snapshotSha256).toBe(backup.envelope.snapshotSha256);

    // A tampered envelope is a typed 422 checksum mismatch, never a silent restore.
    const tampered = await fetch(`${base}/restore`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        envelope: { ...backup.envelope, companyName: 'Tampered Co' },
        acknowledgeOverwrite: true,
      }),
    });
    expect(tampered.status).toBe(422);
    expect(((await tampered.json()) as { error: { details: { code: string } } }).error.details.code).toBe(
      'SNAPSHOT_CHECKSUM_MISMATCH',
    );

    // An envelope from another workspace is refused rather than cross-applied.
    const foreignCompany = await db.query<{ id: string }>(
      `INSERT INTO company (name, base_currency) VALUES ('Foreign Co', 'USD') RETURNING id`,
    );
    const foreignRestore = await fetch(`${base}/restore`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        envelope: { ...backup.envelope, companyId: foreignCompany.rows[0]!.id },
        acknowledgeOverwrite: true,
      }),
    });
    expect(foreignRestore.status).toBe(422);

    // A viewer can never export or restore.
    const viewerBackup = await fetch(`${base}/backup`, {
      method: 'POST',
      headers: bearer(viewerIdentity),
    });
    expect(viewerBackup.status).toBe(403);

    const audit = await verifyCompanyAuditLog(db, fixture.companyId);
    expect(audit.valid).toBe(true);
    const actions = await db.query<{ action: string }>(
      `SELECT action FROM audit_log
        WHERE company_id = $1 AND target_table = 'company'
          AND action IN ('desktop.backup_exported', 'desktop.backup_restored')`,
      [fixture.companyId],
    );
    expect(actions.rows.map((row) => row.action).sort()).toEqual([
      'desktop.backup_exported',
      'desktop.backup_restored',
    ]);
  });
});

describe('WI-0097A desktop token session exchange', () => {
  it('accepts the loopback token as a session and rejects a wrong one, without Firebase', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:token-owner@onefpa.test',
      email: 'token-owner@onefpa.test',
      displayName: 'Token Owner',
    };
    const fixture = await seedTenant(owner, 'Token Exchange Co');
    const token = 'a'.repeat(64);
    // A second app on its own store, so the desktop-only token path is proven in isolation.
    const tokenDb = await openSandboxDatabase();
    await applyMigrations(tokenDb);
    const started = await listen(
      createSpineApp({
        db: tokenDb,
        verifier: createSandboxTokenVerifier({ secret: SECRET }),
        sandboxSecret: SECRET,
        desktopMode: true,
        desktopToken: token,
      }),
    );

    // Shadow the module-level base URL: this app has its own listener.
    const desktopBaseUrl = started.baseUrl;
    try {
      // The desktop token alone authenticates: no Authorization header, no Firebase verifier call.
      const withToken = await fetch(`${desktopBaseUrl}/api/session/workspace`, {
        headers: { 'x-onefpa-desktop-token': token },
      });
      expect(withToken.status).toBe(200);

      // A wrong token is refused as unauthenticated rather than silently ignored.
      const wrongToken = await fetch(`${desktopBaseUrl}/api/session/workspace`, {
        headers: { 'x-onefpa-desktop-token': 'b'.repeat(64) },
      });
      expect(wrongToken.status).toBe(401);

      // No credential at all still falls through to the ordinary session error.
      const noToken = await fetch(`${desktopBaseUrl}/api/session/workspace`);
      expect(noToken.status).toBe(401);

      // A bearer token keeps working alongside the desktop path.
      const withBearer = await fetch(`${desktopBaseUrl}/api/session/workspace`, {
        headers: fixture.ownerHeaders,
      });
      expect(withBearer.status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => started.server.close(() => resolve()));
      await tokenDb.close();
    }
  });
});

describe('WI-0095B Worker pool parity with the simulations API', () => {
  it('returns the identical oracle checksum whether the run is HTTP-backed or pool-backed', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:pool-owner@onefpa.test',
      email: 'pool-owner@onefpa.test',
      displayName: 'Pool Owner',
    };
    const fixture = await seedTenant(owner, 'Worker Pool Corp');

    const usdCase = mcOracle.usdUniformTornado;
    const payload = {
      fiscalYear: 2026,
      scenarioName: 'FY26 Base',
      periods: usdCase.periods,
      drivers: usdCase.drivers,
      assumptions: usdCase.assumptions,
      seed: usdCase.seed,
      iterationCount: usdCase.iterationCount,
      targetAccountCode: usdCase.targetAccountCode,
    };

    const runRes = await fetch(`${baseUrl}/api/companies/${fixture.companyId}/simulations/run`, {
      method: 'POST',
      headers: { ...fixture.ownerHeaders, 'Idempotency-Key': 'desktop-pool-parity-1' },
      body: JSON.stringify(payload),
    });
    expect(runRes.status).toBe(201);
    const httpRun = (await runRes.json()) as { resultChecksum: string; baseOutcome: string };

    const pool = createComputeWorkerPool({ maxWorkers: 2, enableThreads: false });
    try {
      const pooled = (await pool.run({
        kind: 'montecarlo',
        payload: {
          periods: usdCase.periods,
          drivers: usdCase.drivers as never,
          assumptions: usdCase.assumptions as never,
          seed: usdCase.seed,
          iterationCount: usdCase.iterationCount,
          currencyScale: usdCase.currencyScale as 0 | 2 | 3,
          targetAccountCode: usdCase.targetAccountCode,
        },
      })) as { kind: 'montecarlo'; result: { resultChecksum: string; baseOutcome: string } };

      // Byte-identical: the pool offloads the same pure engine, it never re-derives the math.
      expect(pooled.result.resultChecksum).toBe(httpRun.resultChecksum);
      expect(pooled.result.baseOutcome).toBe(httpRun.baseOutcome);
      expect(pooled.result.baseOutcome).toBe(usdCase.expected.baseOutcome);
      expect(pool.activeCount).toBe(0);
    } finally {
      await pool.shutdown();
    }
  });
});

describe('WI-0097B desktop Excel sideloader manifest route', () => {
  it('serves a loopback-only manifest and refuses any other origin', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:sideload-owner@onefpa.test',
      email: 'sideload-owner@onefpa.test',
      displayName: 'Sideload Owner',
    };
    const fixture = await seedTenant(owner, 'Sideload Co');
    const path = `${baseUrl}/api/companies/${fixture.companyId}/spreadsheets/excel/desktop-manifest`;

    const ok = await fetch(`${path}?origin=${encodeURIComponent('http://127.0.0.1:43123')}`, {
      headers: fixture.ownerHeaders,
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as {
      manifestXml: string;
      loopbackOrigin: string;
      instructions: string[];
    };
    expect(body.loopbackOrigin).toBe('http://127.0.0.1:43123');
    expect(body.manifestXml).toContain('<AppDomain>http://127.0.0.1:43123</AppDomain>');
    expect(body.manifestXml).toContain(`/api/companies/${fixture.companyId}/spreadsheets/excel/pull`);
    expect(body.instructions.length).toBeGreaterThan(0);

    // A remote origin is refused, not rewritten.
    const remote = await fetch(`${path}?origin=${encodeURIComponent('http://evil.example.com')}`, {
      headers: fixture.ownerHeaders,
    });
    expect(remote.status).toBe(422);
    expect(((await remote.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED');

    // Missing origin, unauthenticated, and foreign-tenant requests all fail closed.
    expect((await fetch(path, { headers: fixture.ownerHeaders })).status).toBe(422);
    expect((await fetch(`${path}?origin=${encodeURIComponent('http://127.0.0.1:43123')}`)).status).toBe(401);
    expect(
      (
        await fetch(`${path}?origin=${encodeURIComponent('http://127.0.0.1:43123')}`, {
          headers: bearer({
            firebaseUid: 'sandbox:sideload-intruder@onefpa.test',
            email: 'sideload-intruder@onefpa.test',
            displayName: 'Intruder',
          }),
        })
      ).status,
    ).toBe(403);
  });
});

describe('WI-0098A Desktop sync checkpoints', () => {
  it('reports status, pushes, refuses divergence without a resolution, and rejects a viewer', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:sync-owner@onefpa.test',
      email: 'sync-owner@onefpa.test',
      displayName: 'Sync Owner',
    };
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:sync-viewer@onefpa.test',
      email: 'sync-viewer@onefpa.test',
      displayName: 'Sync Viewer',
    };
    const fixture = await seedTenant(owner, 'Desktop Sync Co');
    const viewerRes = await fetch(`${baseUrl}/api/companies/${fixture.companyId}/members`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({ email: viewer.email, displayName: viewer.displayName, role: 'viewer' }),
    });
    expect(viewerRes.status).toBe(201);

    const base = `${baseUrl}/api/companies/${fixture.companyId}/desktop/sync`;
    const h = (n: number): string => String(n).repeat(64);

    // A brand-new workspace has no checkpoint yet.
    const first = await fetch(`${base}/status`, { headers: fixture.ownerHeaders });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as {
      firstSync: boolean;
      checkpoint: unknown;
      evaluation: { state: string; action: string };
      conflictNotice: string | null;
    };
    expect(firstBody.firstSync).toBe(true);
    expect(firstBody.checkpoint).toBeNull();
    expect(firstBody.evaluation.state).toBe('in_sync');
    expect(firstBody.evaluation.action).toBe('noop');
    expect(firstBody.conflictNotice).toBeNull();

    // First push records the agreed pair.
    const push = await fetch(`${base}/push`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        remoteLabel: 'OneFP&A Cloud',
        localSnapshotSha256: h(1),
        remoteSnapshotSha256: h(1),
      }),
    });
    expect(push.status).toBe(201);
    const pushBody = (await push.json()) as {
      checkpoint: { status: string; conflictPolicy: string; direction: string };
      state: string;
      replayed: boolean;
    };
    expect(pushBody.checkpoint.direction).toBe('push');
    expect(pushBody.checkpoint.status).toBe('in_sync');
    expect(pushBody.checkpoint.conflictPolicy).toBe('manual_review');
    expect(pushBody.replayed).toBe(false);

    // A pull that observes a diverged remote is a manual-review conflict, never silent.
    const conflict = await fetch(`${base}/pull`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        remoteLabel: 'OneFP&A Cloud',
        localSnapshotSha256: h(2),
        remoteSnapshotSha256: h(3),
      }),
    });
    expect(conflict.status).toBe(409);
    const conflictBody = (await conflict.json()) as { error: { code: string } };
    expect(conflictBody.error.code).toBe('SYNC_CONFLICT_MANUAL_REVIEW');

    // With an explicit operator resolution the same pull succeeds.
    const resolved = await fetch(`${base}/pull`, {
      method: 'POST',
      headers: fixture.ownerHeaders,
      body: JSON.stringify({
        remoteLabel: 'OneFP&A Cloud',
        localSnapshotSha256: h(2),
        remoteSnapshotSha256: h(3),
        resolution: 'prefer_remote',
      }),
    });
    expect(resolved.status).toBe(201);
    const resolvedBody = (await resolved.json()) as {
      checkpoint: { conflictPolicy: string; status: string; direction: string };
    };
    expect(resolvedBody.checkpoint.conflictPolicy).toBe('prefer_remote');
    expect(resolvedBody.checkpoint.direction).toBe('pull');
    expect(resolvedBody.checkpoint.status).toBe('in_sync');

    // Negatives: a viewer may read but never push/pull; queries require auth.
    expect(
      (
        await fetch(`${base}/push`, {
          method: 'POST',
          headers: bearer(viewer),
          body: JSON.stringify({
            remoteLabel: 'OneFP&A Cloud',
            localSnapshotSha256: h(4),
            remoteSnapshotSha256: h(4),
          }),
        })
      ).status,
    ).toBe(403);
    expect((await fetch(`${base}/pull`, { method: 'POST', body: JSON.stringify({}) })).status).toBe(401);
    expect(
      (
        await fetch(`${base}/status`, {
          headers: bearer({
            firebaseUid: 'sandbox:sync-intruder@onefpa.test',
            email: 'sync-intruder@onefpa.test',
            displayName: 'Intruder',
          }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${base}/push`, {
          method: 'POST',
          headers: fixture.ownerHeaders,
          body: JSON.stringify({ remoteLabel: '', localSnapshotSha256: h(1), remoteSnapshotSha256: h(1) }),
        })
      ).status,
    ).toBe(422);

    // Both sync mutations are on the verified audit chain.
    const audit = await verifyCompanyAuditLog(db, fixture.companyId);
    expect(audit.valid).toBe(true);
    const actions = await db.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE company_id = $1 AND action LIKE 'desktop.sync%' ORDER BY occurred_at`,
      [fixture.companyId],
    );
    expect(actions.rows.map((r) => r.action)).toEqual([
      'desktop.sync_pushed',
      'desktop.sync_pulled',
    ]);
  });
});
