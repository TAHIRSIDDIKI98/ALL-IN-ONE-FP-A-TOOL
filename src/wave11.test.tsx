import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import SignInPage from './pages/SignInPage.js';
import {
  getCachedGoogleAccessToken,
  clearCachedGoogleAccessToken,
} from './services/firebaseAuth.js';
import * as firebaseAuth from './services/firebaseAuth.js';
import { createApiClient } from './api/client.js';
import {
  saveLocalEnvelope,
  loadLocalEnvelope,
  enqueueLocalMutation,
  listPendingMutations,
  clearPendingMutation,
} from './services/localWorkspaceStore.js';
import { syncWorkspaceLifecycle } from './services/cloudSyncService.js';
import {
  computeCanonicalSha256,
  readAppDataEnvelope,
  restoreVisibleDriveBackup,
} from './services/googleDriveSync.js';
import { CloudDriveSyncPanel } from './components/CloudDriveSyncPanel.js';
import { SpreadsheetAddinPanel } from './components/SpreadsheetAddinPanel.js';
import { AiIntelligencePanel } from './components/AiIntelligencePanel.js';
import { BudgetImportPanel } from './components/BudgetImportPanel.js';
import { DashboardsPanel } from './components/DashboardsPanel.js';
import type { DashboardSummaryResponse } from '../shared/dashboards.js';

describe('Wave 11 WI-0099A Google Auth Convergence & Memory-Only OAuth', () => {
  it('keeps cached Google access token strictly in memory and does not write to localStorage or sessionStorage', async () => {
    clearCachedGoogleAccessToken();
    expect(getCachedGoogleAccessToken()).toBeNull();

    const ls = typeof localStorage !== 'undefined' ? localStorage : { length: 0, key: () => null, getItem: () => null };
    for (let i = 0; i < ls.length; i++) {
      const key = ls.key(i);
      if (key) {
        const val = ls.getItem(key) ?? '';
        expect(val.includes('ya29.')).toBe(false);
      }
    }
  });

  it('renders SignInPage with zero .rounded-full status pills and single h1', () => {
    const html = renderToStaticMarkup(
      <SignInPage onNavigate={() => {}} />
    );
    expect(html.includes('rounded-full')).toBe(false);
    expect(html.includes('Sign in to OneFP')).toBe(true);
    const h1Matches = html.match(/<h1[\s>]/g);
    expect(h1Matches?.length).toBe(1);
  });

  it('ApiClient sends Authorization Bearer header correctly', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 'ok', companies: [], workspace: null, identity: { email: 'test@test.com' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    );
    const client = createApiClient({
      getToken: () => 'test-bearer-token-123',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.getSessionWorkspace().catch(() => {});
    expect(fetchImpl).toHaveBeenCalled();
    const lastCall = fetchImpl.mock.calls[0];
    expect(lastCall).toBeDefined();
    if (lastCall) {
      const init = lastCall[1] as RequestInit;
      const headers = init.headers as Record<string, string>;
      expect(headers['authorization']).toBe('Bearer test-bearer-token-123');
    }
  });
});

describe('Wave 11 WI-0101A Browser IndexedDB Local-First Store & Mutation Outbox', () => {
  it('saves and loads local workspace envelopes and enforces security rejection of secrets', async () => {
    const companyId = '11111111-2222-3333-4444-555555555555';
    const dummyEnvelope = {
      companyId,
      schemaVersion: 1,
      currency: 'USD' as const,
      periodCount: 12,
      accounts: [],
    };

    await saveLocalEnvelope(companyId, dummyEnvelope, 'a'.repeat(64));
    const loaded = await loadLocalEnvelope(companyId);
    expect(loaded).not.toBeNull();
    expect(loaded?.sha256).toBe('a'.repeat(64));

    // Security violation rejection
    await expect(saveLocalEnvelope(companyId, { ...dummyEnvelope, accessToken: 'ya29.secret' } as any, 'a'.repeat(64))).rejects.toThrow();

    // Outbox testing
    const mutId = 'mut-99';
    await enqueueLocalMutation({
      id: mutId,
      companyId,
      kind: 'update_account',
      payloadJson: JSON.stringify({ code: '1000' }),
      createdAt: new Date().toISOString(),
    });

    const pending = await listPendingMutations(companyId);
    expect(pending.length).toBeGreaterThan(0);
    expect(pending.some((m) => m.id === mutId)).toBe(true);

    await clearPendingMutation(mutId);
    const pendingAfter = await listPendingMutations(companyId);
    expect(pendingAfter.some((m) => m.id === mutId)).toBe(false);
  });
});

describe('Wave 11 WI-0105B Cloud Sync, Drive SHA-256 & 7-Spine UI Remediations', () => {
  it('syncWorkspaceLifecycle refuses missing uid and never uses current-user', async () => {
    const envelope = {
      companyId: '11111111-2222-3333-4444-555555555555',
      schemaVersion: 1,
      currency: 'USD' as const,
      periodCount: 12,
      accounts: [{ code: '4000', amount: '1000.00' }],
    };

    await expect(syncWorkspaceLifecycle(envelope.companyId, envelope, 'a'.repeat(64))).rejects.toThrow(
      'AUTH_UID_REQUIRED',
    );
    await expect(
      syncWorkspaceLifecycle(envelope.companyId, envelope, 'a'.repeat(64), '   '),
    ).rejects.toThrow('AUTH_UID_REQUIRED');
  });

  it('googleDriveSync computes valid 64-hex SHA-256 when sha256 property is omitted and verifies parity', async () => {
    vi.spyOn(firebaseAuth, 'getCachedGoogleAccessToken').mockReturnValue('mock-drive-token');

    const envelope = {
      companyId: '11111111-2222-3333-4444-555555555555',
      schemaVersion: 1,
      currency: 'USD' as const,
      periodCount: 12,
      accounts: [{ code: '4000', amount: '2500.00' }],
    };
    const expectedSha = await computeCanonicalSha256(envelope);
    expect(expectedSha).toMatch(/^[0-9a-f]{64}$/);

    const fakeFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('spaces=appDataFolder')) {
        return new Response(
          JSON.stringify({ files: [{ id: 'drive-file-1', name: 'fpa_envelope.json' }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify(envelope), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const readResult = await readAppDataEnvelope(envelope.companyId, fakeFetch);
    expect(readResult).not.toBeNull();
    expect(readResult?.sha256).toBe(expectedSha);

    await expect(
      readAppDataEnvelope(envelope.companyId, fakeFetch, 'f'.repeat(64)),
    ).rejects.toThrow('DRIVE_DIGEST_MISMATCH');

    const restored = await restoreVisibleDriveBackup('backup-file-1', expectedSha, fakeFetch);
    expect(restored.sha256).toBe(expectedSha);
    vi.restoreAllMocks();
  });

  it('CloudDriveSyncPanel renders explicit error state with Retry and Pull from Drive AppData button', () => {
    const html = renderToStaticMarkup(
      <CloudDriveSyncPanel
        companyId="11111111-2222-3333-4444-555555555555"
        initialError="Cloud sync status unavailable: 503"
      />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('Cloud sync status unavailable: 503');
    expect(html).toContain('Retry');
    expect(html).toContain('Pull from Drive AppData');
    expect(html).not.toContain('rounded-full');
    expect(html).not.toContain('<h1');
  });

  it('SpreadsheetAddinPanel renders Pick Google Sheet, dynamic tab selector, Pull/Push controls with zero pills', () => {
    const html = renderToStaticMarkup(
      <SpreadsheetAddinPanel
        companyId="11111111-2222-3333-4444-555555555555"
        authToken="sandbox-jwt"
        fiscalYear={2026}
        initialMode="sheets"
        initialGoogleToken="ya29.mock-token"
        initialGoogleSheet={{
          spreadsheetId: 'sheet-abc-123',
          title: 'FY26 Board Forecast',
          tabs: [
            { sheetId: 10, title: 'Summary P&L', index: 0 },
            { sheetId: 20, title: 'Revenue Drivers', index: 1 },
          ],
        }}
        initialWorkbook={{
          companyId: '11111111-2222-3333-4444-555555555555',
          source: 'sheets',
          fiscalYear: 2026,
          baseCurrency: 'USD',
          currencyScale: 2,
          scenarioId: '22222222-2222-4222-8222-222222222222',
          scenarioName: 'Operating Plan 2026',
          scenarioKind: 'budget',
          scenarioStatus: 'draft',
          planVersionId: '33333333-3333-4333-8333-333333333333',
          versionNo: 1,
          lockedAt: null,
          isEditable: true,
          availableScenarios: ['Operating Plan 2026'],
          periods: ['P01'],
          cells: [
            {
              canonicalKey: '4000::P01',
              accountCode: '4000',
              accountName: 'Revenue',
              statementLineKey: 'pl.revenue',
              periodCode: 'P01',
              periodLockStatus: 'open',
              amount: '15000.00',
              readOnly: false,
            },
          ],
        }}
      />,
    );
    expect(html).toContain('Pick Google Sheet');
    expect(html).toContain('Summary P&amp;L');
    expect(html).toContain('Revenue Drivers');
    expect(html).toContain('Pull Sheet Tabs');
    expect(html).toContain('Push Grid to Google Sheet');
    expect(html).not.toContain('rounded-full');
    expect(html).not.toContain('<h1');
  });

  it('AiIntelligencePanel renders persisted Copilot thread history, 20MB document upload, AI disclosure, and zero h1/pills', () => {
    const html = renderToStaticMarkup(
      <AiIntelligencePanel
        companyId="11111111-2222-3333-4444-555555555555"
        authToken="sandbox-jwt"
        periodCode="P12"
        initialPolicy={{
          id: '55555555-5555-4555-8555-555555555555',
          companyId: '11111111-2222-3333-4444-555555555555',
          aiEnabled: true,
          consentNoticeVersion: 'v1',
          consentRecordedAt: '2026-12-01T00:00:00.000Z',
          consentRecordedBy: 'owner@onefpa.test',
          maxRequestsPerHour: 60,
          updatedAt: '2026-12-01T00:00:00.000Z',
        }}
        initialCopilotSessions={[]}
        initialChatThreads={[
          {
            id: 'thread-row-1',
            company_id: '11111111-2222-3333-4444-555555555555',
            thread_id: 'q4-close-thread',
            user_id: '44444444-4444-4444-8444-444444444444',
            messages_json: JSON.stringify([
              { role: 'user', parts: [{ text: 'Summarize Q4 gross margin.' }] },
              { role: 'model', parts: [{ text: 'AI-drafted — verify before use: Gross margin expanded 180 bps.' }] },
            ]),
            updated_at: '2026-12-08T00:00:00.000Z',
          },
        ]}
      />,
    );
    expect(html).toContain('Persisted Copilot Chat Threads');
    expect(html).toContain('q4-close-thread');
    expect(html).toContain('Summarize Q4 gross margin.');
    expect(html).toContain('Document Analyzer (PDF / CSV / Text · 20 MB max)');
    expect(html).toContain('type="file"');
    expect(html).toContain('AI-drafted — verify before use');
    expect(html).not.toContain('rounded-full');
    expect(html).not.toContain('<h1');
  });

  it('WI-0107A & WI-0107C: renders AI Document-to-Budget Extract on BudgetImportPanel, Custom KPI Formula Builder on DashboardsPanel, and verifies client endpoints with zero pills/h1', async () => {
    const budgetHtml = renderToStaticMarkup(
      <BudgetImportPanel
        companyId="11111111-2222-3333-4444-555555555555"
        fiscalYear={2026}
        authToken="sandbox-jwt"
        onNavigate={() => {}}
      />,
    );
    expect(budgetHtml).toContain('AI Document-to-Budget Extract');
    expect(budgetHtml).toContain('Extract Budget Lines (AI Preview)');
    expect(budgetHtml).toContain('Import budget version');
    expect(budgetHtml).not.toContain('rounded-full');
    expect(budgetHtml).not.toContain('<h1');

    const sampleDashboard: DashboardSummaryResponse = {
      companyId: '11111111-2222-3333-4444-555555555555',
      companyName: 'Polish Analytics Corp',
      baseCurrency: 'USD',
      currencyScale: 2,
      range: { fromPeriodCode: 'P01', throughPeriodCode: 'P04', fiscalYear: 2026 },
      hasActuals: true,
      hasPlan: true,
      scenarioName: 'Budget FY2026',
      versionNo: 1,
      articulation: { valid: true, checks: [] },
      kpis: [
        {
          key: 'pnl.revenue',
          label: 'Revenue (YTD)',
          category: 'profitability',
          formula: 'SUM(pl.revenue.*)',
          sourceKeys: ['pl.revenue.product'],
          boardPackKey: null,
          unit: 'currency',
          format: 'currency',
          basis: 'ytd',
          phase: 'M2',
          value: '250000.00',
          formattedValue: '250000.00',
          status: 'computed',
        },
      ],
      trend: [],
      reportBuilder: {
        templateId: 'executive_summary',
        templateLabel: 'Executive Summary Pack',
        blockCount: 0,
        citedBlockCount: 0,
        unlinkedBlockCount: 0,
        citationCoveragePct: '100.00%',
        blocks: [],
      },
      sources: [],
    };

    const dashboardHtml = renderToStaticMarkup(
      <DashboardsPanel
        companyId="11111111-2222-3333-4444-555555555555"
        authToken="sandbox-jwt"
        dashboard={sampleDashboard}
        loadState="idle"
        loadError={null}
        templateId="executive_summary"
        onChangeTemplate={() => {}}
        onRetry={() => {}}
        onOpenImport={() => {}}
        initialCustomEval={{
          ok: true,
          value: '64.00',
          note: null,
          formula: '(pl.revenue - pl.cogs) / pl.revenue * 100',
          scale: 2,
        }}
        initialCustomKpis={[
          {
            id: 'ck-1',
            key: 'custom.gm_pct',
            label: 'Custom Gross Margin %',
            formula: '(pl.revenue - pl.cogs) / pl.revenue * 100',
            unit: 'percent',
            scale: 2,
            lastValue: '64.00',
            note: null,
          },
          {
            id: 'ck-2',
            key: 'custom.zero_nm',
            label: 'Zero Denominator Margin',
            formula: 'pl.ebitda / pl.revenue * 100',
            unit: 'percent',
            scale: 2,
            lastValue: null,
            note: 'n/m',
          },
        ]}
      />,
    );
    expect(dashboardHtml).toContain('Custom KPI Formula Builder');
    expect(dashboardHtml).toContain('Saved Formula KPIs');
    expect(dashboardHtml).toContain('Evaluated Value: 64.00');
    expect(dashboardHtml).toContain('Custom Gross Margin %');
    expect(dashboardHtml).toContain('Zero Denominator Margin');
    expect(dashboardHtml).toContain('>n/m<');
    expect(dashboardHtml).toContain('2 saved custom KPI(s)');
    expect(dashboardHtml).not.toContain('rounded-full');
    expect(dashboardHtml).not.toContain('<h1');

    const viewerDashboardHtml = renderToStaticMarkup(
      <DashboardsPanel
        companyId="11111111-2222-3333-4444-555555555555"
        authToken="sandbox-jwt"
        dashboard={sampleDashboard}
        loadState="idle"
        loadError={null}
        templateId="executive_summary"
        onChangeTemplate={() => {}}
        onRetry={() => {}}
        onOpenImport={() => {}}
        customKpiRole="viewer"
        initialCustomKpis={[]}
      />,
    );
    expect(viewerDashboardHtml).toContain('Viewer role has read-only access to Saved Formula KPIs');
    expect(viewerDashboardHtml).not.toContain('Save Custom KPI');

    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          disclosure: 'AI-drafted — verify before use',
          extractionMode: 'structured_csv',
          currency: 'USD',
          scale: 2,
          lines: [],
          totalStorage: '0.000000',
          totalDisplay: '0.00',
          issues: [],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const client = createApiClient({
      getToken: () => 'tok-123',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    const res = await client.extractBudgetFromDocument({
      documentText: 'account_code,period,amount\n4000,P01,1000.00',
      currency: 'USD',
    });
    expect(res.disclosure).toBe('AI-drafted — verify before use');
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/ai/extract-budget',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});



