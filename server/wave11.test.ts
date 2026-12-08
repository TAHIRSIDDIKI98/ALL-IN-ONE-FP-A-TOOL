import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Server } from 'node:http';
import polishOracle from '../fixtures/oracles/wave12/fpa_polish_oracle.json' with { type: 'json' };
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
      accounts: [{ code: '1000', amount: '0.00' }]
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
          id: `22222222-3333-4444-8555-${String(i).padStart(12, '0')}`,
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

  it('WI-0105A: enforces missing GEMINI_API_KEY fail-closed 503 when strict mode is enabled', async () => {
    const signInRes = await request(app)
      .post('/api/session/sandbox-token')
      .send({
        email: 'ai-strict@onefpa.test',
        displayName: 'AI Strict Tester',
        ttlSeconds: 600
      });
    expect(signInRes.status).toBe(201);
    const token = (signInRes.body as { token: string }).token;

    const prevKey = process.env['GEMINI_API_KEY'];
    const prevStrict = process.env['ONEFPA_STRICT_AI_KEY'];
    delete process.env['GEMINI_API_KEY'];
    process.env['ONEFPA_STRICT_AI_KEY'] = '1';

    try {
      const chatRes = await request(app)
        .post('/api/ai/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({ message: 'Explain EBITDA variance' });
      expect(chatRes.status).toBe(503);
      expect(JSON.stringify(chatRes.body)).not.toContain('Mock AI response');

      const docRes = await request(app)
        .post('/api/ai/analyze-document')
        .set('Authorization', `Bearer ${token}`)
        .send({
          fileDataB64: Buffer.from('Revenue,1000').toString('base64'),
          mimeType: 'text/csv',
          prompt: 'Summarize'
        });
      expect(docRes.status).toBe(503);

      const decRes = await request(app)
        .post('/api/ai/decisions')
        .set('Authorization', `Bearer ${token}`)
        .send({
          input: 'Approve variance?',
          questions: { q1: { type: 'noul', instructions: 'Approve?' } }
        });
      expect(decRes.status).toBe(503);
    } finally {
      if (prevKey === undefined) delete process.env['GEMINI_API_KEY'];
      else process.env['GEMINI_API_KEY'] = prevKey;
      if (prevStrict === undefined) delete process.env['ONEFPA_STRICT_AI_KEY'];
      else process.env['ONEFPA_STRICT_AI_KEY'] = prevStrict;
    }
  });

  it('WI-0105A: persists /api/ai/chat threads with real app_user.id UUID and hides __sys:* threads', async () => {
    const signInRes = await request(app)
      .post('/api/session/sandbox-token')
      .send({
        email: 'ai-thread@onefpa.test',
        displayName: 'AI Thread Owner',
        ttlSeconds: 600
      });
    expect(signInRes.status).toBe(201);
    const token = (signInRes.body as { token: string }).token;

    const compRes = await request(app)
      .post('/api/setup/company')
      .set('Authorization', `Bearer ${token}`)
      .send({
        companyName: 'Thread Analytics Corp',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: '001',
        entityName: 'HQ'
      });
    expect(compRes.status).toBe(201);
    const companyId = (compRes.body as { companyId: string }).companyId;

    const sessionRes = await request(app)
      .get('/api/session/workspace')
      .set('Authorization', `Bearer ${token}`);
    expect(sessionRes.status).toBe(200);
    const userId = (sessionRes.body as { userId: string }).userId;
    expect(userId).toMatch(/^[0-9a-f-]{36}$/i);

    const { upsertAiChatThread } = await import('./db/repositories/wave11Sync.js');
    await upsertAiChatThread(db, {
      id: '33333333-4444-4555-8666-777777777777',
      threadId: '__sys:custom_kpis',
      companyId,
      userUid: userId,
      messagesJson: JSON.stringify([{ key: 'gross_margin', formula: 'pl.gross_profit / pl.revenue' }])
    });

    const rejectedSysWrite = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({
        companyId,
        threadId: '__sys:custom_kpis',
        message: 'Should fail'
      });
    expect(rejectedSysWrite.status).toBe(422);

    const chatRes = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({
        companyId,
        threadId: 'q1-ebitda-review',
        message: 'What drove Q1 EBITDA movement?'
      });
    expect(chatRes.status).toBe(200);
    const chatBody = chatRes.body as { text: string; disclosure: string };
    expect(chatBody.disclosure).toBe('AI-drafted — verify before use');
    expect(chatBody.text).toContain('AI-drafted — verify before use');

    const threadsRes = await request(app)
      .get(`/api/ai/threads/${companyId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(threadsRes.status).toBe(200);
    const threads = (threadsRes.body as {
      threads: Array<{ thread_id: string; user_id: string; messages_json: string }>;
    }).threads;
    expect(threads.some((t) => t.thread_id === 'q1-ebitda-review' && t.user_id === userId)).toBe(true);
    expect(threads.some((t) => t.thread_id.startsWith('__sys:'))).toBe(false);
    const persisted = threads.find((t) => t.thread_id === 'q1-ebitda-review');
    expect(persisted?.messages_json).toContain('What drove Q1 EBITDA movement?');
  });

  it('WI-0105A: /api/ai/search computes genuine deterministic relevance scores and /analyze-document & /decisions enforce 401/403', async () => {
    const unauthDoc = await request(app)
      .post('/api/ai/analyze-document')
      .send({
        fileDataB64: Buffer.from('test').toString('base64'),
        mimeType: 'text/plain',
        prompt: 'Analyze'
      });
    expect(unauthDoc.status).toBe(401);

    const unauthDec = await request(app)
      .post('/api/ai/decisions')
      .send({
        input: 'Test',
        questions: { q1: { type: 'noul', instructions: 'Yes/no' } }
      });
    expect(unauthDec.status).toBe(401);

    const ownerRes = await request(app)
      .post('/api/session/sandbox-token')
      .send({ email: 'owner-a@onefpa.test', displayName: 'Owner A', ttlSeconds: 600 });
    const ownerToken = (ownerRes.body as { token: string }).token;

    const intruderRes = await request(app)
      .post('/api/session/sandbox-token')
      .send({ email: 'intruder-b@onefpa.test', displayName: 'Intruder B', ttlSeconds: 600 });
    const intruderToken = (intruderRes.body as { token: string }).token;

    const compRes = await request(app)
      .post('/api/setup/company')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        companyName: 'Tenant Isolation Corp',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: '001',
        entityName: 'HQ'
      });
    const companyId = (compRes.body as { companyId: string }).companyId;

    const foreignDoc = await request(app)
      .post('/api/ai/analyze-document')
      .set('Authorization', `Bearer ${intruderToken}`)
      .send({
        companyId,
        fileDataB64: Buffer.from('Secret budget').toString('base64'),
        mimeType: 'text/plain',
        prompt: 'Analyze'
      });
    expect(foreignDoc.status).toBe(403);

    const foreignDec = await request(app)
      .post('/api/ai/decisions')
      .set('Authorization', `Bearer ${intruderToken}`)
      .send({
        companyId,
        input: 'Secret budget',
        questions: { q1: { type: 'noul', instructions: 'Approve?' } }
      });
    expect(foreignDec.status).toBe(403);

    const searchRes = await request(app)
      .post('/api/ai/search')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        companyId,
        query: 'ebitda margin forecast variance',
        corpus: [
          'Office cafeteria lunch menu for Friday',
          'EBITDA margin forecast variance improved by 4.2% in Q2',
          'Forecast revenue guidance note'
        ]
      });
    expect(searchRes.status).toBe(200);
    const searchBody = searchRes.body as {
      disclosure: string;
      results: Array<{ text: string; score: number }>;
    };
    expect(searchBody.disclosure).toBe('AI-drafted — verify before use');
    expect(searchBody.results[0]?.text).toContain('EBITDA margin forecast variance');
    expect(searchBody.results[0]!.score).toBeGreaterThan(searchBody.results[1]!.score);
    expect(searchBody.results[2]?.score).toBe(0);
  });

  it('WI-0107A: /api/ai/extract-budget ties USD/JPY/invalid oracle vectors and enforces 401/403 + disclosure', async () => {
    const unauthRes = await request(app)
      .post('/api/ai/extract-budget')
      .send({ documentText: polishOracle.budgetExtractionVectors.usdSample.csvInput, currency: 'USD' });
    expect(unauthRes.status).toBe(401);

    const ownerRes = await request(app)
      .post('/api/session/sandbox-token')
      .send({ email: 'extract-owner@onefpa.test', displayName: 'Extract Owner', ttlSeconds: 600 });
    const ownerToken = (ownerRes.body as { token: string }).token;

    const intruderRes = await request(app)
      .post('/api/session/sandbox-token')
      .send({ email: 'extract-intruder@onefpa.test', displayName: 'Extract Intruder', ttlSeconds: 600 });
    const intruderToken = (intruderRes.body as { token: string }).token;

    const compRes = await request(app)
      .post('/api/setup/company')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        companyName: 'Extract Corp',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: '001',
        entityName: 'HQ',
      });
    const companyId = (compRes.body as { companyId: string }).companyId;

    const foreignRes = await request(app)
      .post('/api/ai/extract-budget')
      .set('Authorization', `Bearer ${intruderToken}`)
      .send({
        companyId,
        documentText: polishOracle.budgetExtractionVectors.usdSample.csvInput,
        currency: 'USD',
      });
    expect(foreignRes.status).toBe(403);

    const usdSample = polishOracle.budgetExtractionVectors.usdSample;
    const usdRes = await request(app)
      .post('/api/ai/extract-budget')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        companyId,
        documentText: usdSample.csvInput,
        currency: 'USD',
      });
    expect(usdRes.status).toBe(200);
    expect(usdRes.body).toMatchObject({
      disclosure: usdSample.requiredDisclosure,
      extractionMode: 'structured_csv',
      currency: 'USD',
      scale: usdSample.scale,
      totalStorage: usdSample.expectedTotalStorage,
      totalDisplay: usdSample.expectedTotalDisplay,
      issues: [],
    });
    expect((usdRes.body as { lines: unknown[] }).lines).toEqual(usdSample.expectedLines);

    const jpySample = polishOracle.budgetExtractionVectors.jpySample;
    const jpyRes = await request(app)
      .post('/api/ai/extract-budget')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        companyId,
        documentText: jpySample.csvInput,
        currency: 'JPY',
      });
    expect(jpyRes.status).toBe(200);
    expect(jpyRes.body).toMatchObject({
      disclosure: 'AI-drafted — verify before use',
      currency: 'JPY',
      scale: jpySample.scale,
      totalStorage: jpySample.expectedTotalStorage,
      totalDisplay: jpySample.expectedTotalDisplay,
      issues: [],
    });
    expect((jpyRes.body as { lines: unknown[] }).lines).toEqual(jpySample.expectedLines);

    const invalidSample = polishOracle.budgetExtractionVectors.invalidSample;
    const invRes = await request(app)
      .post('/api/ai/extract-budget')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        companyId,
        documentText: invalidSample.csvInput,
        currency: 'USD',
      });
    expect(invRes.status).toBe(200);
    const invBody = invRes.body as {
      disclosure: string;
      lines: unknown[];
      issues: Array<{ rowNo: number; reason: string }>;
    };
    expect(invBody.disclosure).toBe('AI-drafted — verify before use');
    expect(invBody.lines).toEqual([]);
    const reasons = invBody.issues.map((i) => i.reason);
    expect(reasons).toHaveLength(invalidSample.expectedIssueReasons.length);
    expect(reasons).toContain('INVALID_PERIOD:P99');
    expect(reasons).toContain('AMOUNT_NO_DIGITS');

    const prevKey = process.env['GEMINI_API_KEY'];
    const prevStrict = process.env['ONEFPA_STRICT_AI_KEY'];
    delete process.env['GEMINI_API_KEY'];
    process.env['ONEFPA_STRICT_AI_KEY'] = '1';
    try {
      const strictExtractRes = await request(app)
        .post('/api/ai/extract-budget')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({
          companyId,
          documentText: 'Unstructured memo: please allocate 50k to marketing next quarter.',
          currency: 'USD',
        });
      expect(strictExtractRes.status).toBe(503);
    } finally {
      if (prevKey === undefined) delete process.env['GEMINI_API_KEY'];
      else process.env['GEMINI_API_KEY'] = prevKey;
      if (prevStrict === undefined) delete process.env['ONEFPA_STRICT_AI_KEY'];
      else process.env['ONEFPA_STRICT_AI_KEY'] = prevStrict;
    }
  });

  it('WI-0107B: /planning/drivers/preview computes server-side sensitivity shocks and deltas against oracle', async () => {
    const ownerRes = await request(app)
      .post('/api/session/sandbox-token')
      .send({ email: 'shock-owner@onefpa.test', displayName: 'Shock Owner', ttlSeconds: 600 });
    const ownerToken = (ownerRes.body as { token: string }).token;

    const compRes = await request(app)
      .post('/api/setup/company')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        companyName: 'Sensitivity Corp',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: '001',
        entityName: 'HQ',
      });
    const companyId = (compRes.body as { companyId: string }).companyId;

    const vec = polishOracle.sensitivitySliderVectors[0]!;
    const res = await request(app)
      .post(`/api/companies/${companyId}/planning/drivers/preview`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        fiscalYear: 2026,
        periods: vec.periods,
        drivers: vec.baselineDrivers.map((d) => ({
          kind: 'fixed',
          driverKey: d.driverKey,
          accountCode: d.accountCode,
          assumptionLabel: `${d.driverKey} baseline`,
          amount: d.amount,
        })),
        shocks: {
          revenuePct: vec.revenueShockPct,
          cogsPct: vec.cogsShockPct,
        },
      });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      baselineTotalsByAccount: vec.expectedTotalBaselineByAccount,
      totalsByAccount: vec.expectedTotalShockedByAccount,
      deltasByAccount: vec.expectedTotalDeltaByAccount,
    });
  });

  it('WI-0107C: /kpis/custom evaluates Decimal formulas, saves to #86 hidden from AI chat, and enforces RBAC', async () => {
    const ownerRes = await request(app)
      .post('/api/session/sandbox-token')
      .send({ email: 'kpi-owner@onefpa.test', displayName: 'KPI Owner', ttlSeconds: 600 });
    const ownerToken = (ownerRes.body as { token: string }).token;

    const viewerRes = await request(app)
      .post('/api/session/sandbox-token')
      .send({ email: 'kpi-viewer@onefpa.test', displayName: 'KPI Viewer', ttlSeconds: 600 });
    const viewerToken = (viewerRes.body as { token: string }).token;

    const compRes = await request(app)
      .post('/api/setup/company')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        companyName: 'Custom KPI Corp',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: '001',
        entityName: 'HQ',
      });
    const companyId = (compRes.body as { companyId: string }).companyId;

    const addMemberRes = await request(app)
      .post(`/api/companies/${companyId}/members`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ email: 'kpi-viewer@onefpa.test', displayName: 'KPI Viewer', role: 'viewer' });
    expect(addMemberRes.status).toBe(201);

    const gmVec = polishOracle.customKpiFormulaVectors.find((v) => v.id === 'gross_margin_pct')!;
    const evalRes = await request(app)
      .post(`/api/companies/${companyId}/kpis/custom/evaluate`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        formula: gmVec.formula,
        variables: gmVec.variables,
        scale: gmVec.scale,
      });
    expect(evalRes.status).toBe(200);
    expect(evalRes.body).toMatchObject({
      ok: true,
      value: gmVec.expectedValue,
      note: null,
    });

    const divZeroVec = polishOracle.customKpiFormulaVectors.find((v) => v.id === 'divide_by_zero_null')!;
    const divZeroRes = await request(app)
      .post(`/api/companies/${companyId}/kpis/custom/evaluate`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        formula: divZeroVec.formula,
        variables: divZeroVec.variables,
        scale: divZeroVec.scale,
      });
    expect(divZeroRes.status).toBe(200);
    expect(divZeroRes.body).toMatchObject({
      ok: true,
      value: null,
      note: 'n/m',
    });

    const unsafeVec = polishOracle.customKpiFormulaVectors.find((v) => v.id === 'reject_unsafe_token')!;
    const unsafeRes = await request(app)
      .post(`/api/companies/${companyId}/kpis/custom/evaluate`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        formula: unsafeVec.formula,
        variables: unsafeVec.variables,
        scale: unsafeVec.scale,
      });
    expect(unsafeRes.status).toBe(422);

    const viewerSaveRes = await request(app)
      .post(`/api/companies/${companyId}/kpis/custom`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({
        key: 'custom.gm',
        label: 'Custom Gross Margin %',
        formula: gmVec.formula,
        unit: 'percent',
        scale: 2,
        variables: gmVec.variables,
      });
    expect(viewerSaveRes.status).toBe(403);

    const saveRes = await request(app)
      .post(`/api/companies/${companyId}/kpis/custom`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        key: 'custom.gm',
        label: 'Custom Gross Margin %',
        formula: gmVec.formula,
        unit: 'percent',
        scale: 2,
        variables: gmVec.variables,
      });
    expect(saveRes.status).toBe(201);
    const savedList = (saveRes.body as { kpis: Array<{ key: string; lastValue: string | null }> }).kpis;
    expect(savedList.some((k) => k.key === 'custom.gm' && k.lastValue === '64.00')).toBe(true);

    const listRes = await request(app)
      .get(`/api/companies/${companyId}/kpis/custom`)
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(listRes.status).toBe(200);
    expect((listRes.body as { kpis: Array<{ key: string }> }).kpis).toHaveLength(1);

    const aiThreadsRes = await request(app)
      .get(`/api/ai/threads/${companyId}`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(aiThreadsRes.status).toBe(200);
    const threads = (aiThreadsRes.body as { threads: Array<{ thread_id: string }> }).threads;
    expect(threads.some((t) => t.thread_id.startsWith('__sys:'))).toBe(false);
  });
});


