import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Server } from 'node:http';
import { createSpineApp } from './app.js';
import { createSandboxTokenVerifier } from './auth/session.js';
import { openSandboxDatabase, type DatabaseHandle } from './db/client.js';
import { applyMigrations } from './db/migrate.js';

const SECRET = 'wave11-sandbox-secret-long-enough-0123456789';

describe('Wave 11 AI Suite & 3-Layer Sync Backend Tests', () => {
  let db: DatabaseHandle;
  let server: Server;
  let app: ReturnType<typeof createSpineApp>;

  beforeAll(async () => {
    db = await openSandboxDatabase();
    await applyMigrations(db);
    const verifier = createSandboxTokenVerifier({ secret: SECRET });
    app = createSpineApp({ db, verifier, sandboxSecret: SECRET });
    server = app.listen(0);
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (db) {
      await db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
      await db.query('SELECT 1');
    }
  });

  it('rejects unauthenticated requests to /api/ai/chat with 401', async () => {
    const res = await request(app)
      .post('/api/ai/chat')
      .send({ message: 'Hello AI' });
    expect(res.status).toBe(401);
  });

  it('rejects unauthenticated workspace-sync status with 401', async () => {
    const res = await request(app)
      .get('/api/companies/11111111-2222-3333-4444-555555555555/workspace-sync/status');
    expect(res.status).toBe(401);
  });

  it('performs end-to-end 3-layer sync push, pull, status and rolling backups', async () => {
    const signInRes = await request(app)
      .post('/api/session/sandbox-token')
      .send({
        email: 'sync.test@onefpa.test',
        displayName: 'Sync Tester',
        ttlSeconds: 600
      });
    expect(signInRes.status).toBe(201);
    const token = (signInRes.body as { token: string }).token;

    const compRes = await request(app)
      .post('/api/setup/company')
      .set('Authorization', `Bearer ${token}`)
      .send({
        companyName: 'Sync Corp',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: '001',
        entityName: 'HQ'
      });
    expect(compRes.status).toBe(201);
    const companyId = (compRes.body as { companyId: string }).companyId;

    const statusRes = await request(app)
      .get(`/api/companies/${companyId}/workspace-sync/status`)
      .set('Authorization', `Bearer ${token}`);
    expect(statusRes.status).toBe(200);

    const envelope = {
      companyId,
      schemaVersion: 1,
      currency: 'USD' as const,
      periodCount: 12,
      accounts: [{ code: '1000', name: 'Cash', type: 'asset' }]
    };

    const pushRes = await request(app)
      .post(`/api/companies/${companyId}/workspace-sync/push`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        envelope,
        baseSha256: '0'.repeat(64)
      });
    expect(pushRes.status).toBe(200);

    const pullRes = await request(app)
      .post(`/api/companies/${companyId}/workspace-sync/pull`)
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(pullRes.status).toBe(200);
    const pulledBody = pullRes.body as { envelope: { schema_version: number } };
    expect(pulledBody.envelope.schema_version).toBe(1);

    for (let i = 1; i <= 6; i++) {
      const backupRes = await request(app)
        .post(`/api/companies/${companyId}/workspace-sync/backups`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          id: `22222222-3333-4444-5555-${String(i).padStart(12, '0')}`,
          snapshotSha256: `${String(i).repeat(12)}${'0'.repeat(52)}`,
          snapshotJson: JSON.stringify({ version: i }),
          label: `Backup #${i}`
        });
      expect(backupRes.status).toBe(201);
    }

    const listBackupsRes = await request(app)
      .get(`/api/companies/${companyId}/workspace-sync/backups`)
      .set('Authorization', `Bearer ${token}`);
    expect(listBackupsRes.status).toBe(200);
    const backupsBody = listBackupsRes.body as { backups: unknown[] };
    expect(backupsBody.backups.length).toBe(5);
  });
});
