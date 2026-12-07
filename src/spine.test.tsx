import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  I18N_MESSAGES,
  SPINE_HELP_KEYS,
  formatLocalizedCurrencyDisplay,
  getMissingTranslationKeys,
  getTranslationCoverage,
} from '../shared/guidance.js';
import { SPINE_ROUTE_DEFS } from '../shared/spine.js';
import { App } from './App.js';
import BoardPackPage, { BoardPackPreview } from './pages/BoardPackPage.js';
import type {
  ApiClient,
  ArchivingOverviewResponse,
  BoardPackReportPayload,
  ChartAccountPayload,
  ConnectorsOverviewResponse,
  IndustryPackDetail,
  OnboardingChecklistResponse,
  OnboardingValidationReport,
  PagedTrialBalanceReport,
} from './api/client.js';
import { ApiWebhooksPanel } from './components/ApiWebhooksPanel.js';
import { BillingPanel } from './components/BillingPanel.js';
import { ConnectorsPanel } from './components/ConnectorsPanel.js';
import { DimensionRbacPanel } from './components/DimensionRbacPanel.js';
import { DistributionsDrawer } from './components/DistributionsDrawer.js';
import { HelpGuidanceDrawer } from './components/HelpGuidanceDrawer.js';
import { OnboardingPipelinePanel } from './components/OnboardingPipelinePanel.js';
import { PrivacyDsrPanel } from './components/PrivacyDsrPanel.js';
import { SoxControlsPanel } from './components/SoxControlsPanel.js';
import { SsoConfigPanel } from './components/SsoConfigPanel.js';
import CoaMapperPage, { CoaMappingEditor, IndustryPackCatalogPanel } from './pages/CoaMapperPage.js';
import ImportWizardPage, { ImportWizardContent } from './pages/ImportWizardPage.js';
import ModelGridPage, { ActualsGrid } from './pages/ModelGridPage.js';
import SetupWizardPage from './pages/SetupWizardPage.js';
import { DesktopSyncPanel } from './components/DesktopSyncPanel.js';
import SignInPage from './pages/SignInPage.js';
import StatementsPage from './pages/StatementsPage.js';

describe('7-Screen Spine Inventory, Landmarks & Five-State Honesty (U1–U3, §9.1–§9.6)', () => {
  it('enforces exact 7 spine routes and 7 page modules with zero cut-line screens (U1)', () => {
    expect(SPINE_ROUTE_DEFS.map((r) => r.path)).toEqual([
      '/sign-in',
      '/setup',
      '/import',
      '/coa-mapper',
      '/model-grid',
      '/statements',
      '/board-pack',
    ]);
    const pageFiles = readdirSync(join(process.cwd(), 'src/pages')).sort();
    expect(pageFiles).toEqual([
      'BoardPackPage.tsx',
      'CoaMapperPage.tsx',
      'ImportWizardPage.tsx',
      'ModelGridPage.tsx',
      'SetupWizardPage.tsx',
      'SignInPage.tsx',
      'StatementsPage.tsx',
    ]);
  });

  it('mounts exactly one skip link and all four WCAG AA landmarks across shell render', () => {
    const html = renderToStaticMarkup(createElement(App, { initialPath: '/sign-in' }));
    const skipMatches = html.match(/href="#main-content"/g) ?? [];
    expect(skipMatches.length).toBe(1);
    expect(html).toContain('role="banner"');
    expect(html).toContain('aria-label="Primary Spine Navigation"');
    expect(html).toContain('id="main-content"');
    expect(html).toContain('role="main"');
    expect(html).toContain('role="contentinfo"');
  });

  it('renders honest loading, empty, and error states across all 7 spine screens without invented data', () => {
    const pages = [
      SignInPage,
      SetupWizardPage,
      ImportWizardPage,
      CoaMapperPage,
      ModelGridPage,
      StatementsPage,
      BoardPackPage,
    ];
    const noop = (): void => {};

    for (const PageComponent of pages) {
      const loadingHtml = renderToStaticMarkup(
        createElement(PageComponent, { onNavigate: noop, forcedState: 'loading' }),
      );
      expect(loadingHtml).toContain('role="status"');
      expect(loadingHtml).toContain('aria-busy="true"');

      const emptyHtml = renderToStaticMarkup(
        createElement(PageComponent, { onNavigate: noop, forcedState: 'empty' }),
      );
      expect(emptyHtml).toContain('<h1');
      expect(emptyHtml).toContain('<button');
      expect(emptyHtml).not.toContain('—%');
      expect(emptyHtml).not.toContain('(0%)');

      const errorHtml = renderToStaticMarkup(
        createElement(PageComponent, { onNavigate: noop, forcedState: 'error' }),
      );
      expect(errorHtml).toContain('role="alert"');
      expect(errorHtml).toContain('Retry failed action');
    }
  });

  it('renders versioned mapping sources, targets and typed quarantine controls from server rows (WI-0028)', () => {
    const noop = (): void => {};
    const report = {
      companyId: '11111111-1111-4111-8111-111111111111',
      sourceSystem: 'csv' as const,
      effectiveFrom: '2026-11-25',
      mappings: [
        {
          sourceSystem: 'csv' as const,
          sourceCode: 'BANK-EXT',
          accountCode: '1000',
          accountName: 'Operating bank',
          mappingVersion: 2,
          effectiveFrom: '2026-11-25',
          status: 'mapped' as const,
          quarantineReason: null,
          targetConflict: false,
          rowCount: 3,
          sampleValues: ['Client receipt'],
        },
        {
          sourceSystem: 'csv' as const,
          sourceCode: 'HOLD-EXT',
          accountCode: null,
          accountName: null,
          mappingVersion: 1,
          effectiveFrom: '2026-11-25',
          status: 'quarantined' as const,
          quarantineReason: 'MANUAL_QUARANTINE' as const,
          targetConflict: false,
          rowCount: 2,
          sampleValues: ['Manual hold'],
        },
      ],
      availableAccounts: [{ code: '1000', name: 'Operating bank' }],
      mappedCount: 1,
      quarantinedCount: 1,
      unmappedCount: 0,
      conflictCount: 0,
    };
    const account: ChartAccountPayload = {
      code: '1000',
      name: 'Operating bank',
      type: 'asset',
      normalSide: 'debit',
      isContra: false,
      isPostable: true,
      statementLineKey: 'bs.asset.cash',
      parentCode: null,
      active: true,
      version: 1,
    };
    const html = renderToStaticMarkup(
      createElement(CoaMappingEditor, {
        report,
        accounts: [account],
        drafts: {
          'BANK-EXT': { status: 'mapped', accountCode: '1000', reason: null },
          'HOLD-EXT': { status: 'quarantined', accountCode: null, reason: 'MANUAL_QUARANTINE' },
        },
        notice: null,
        commitResult: null,
        onChange: noop,
        onAcceptAuto: noop,
        onQuarantineUnmapped: noop,
        onSave: noop,
        onReload: noop,
        onNavigate: noop,
      }),
    );

    expect(html).toContain('Source → account mapping');
    expect(html).toContain('BANK-EXT');
    expect(html).toContain('Client receipt');
    expect(html).toContain('2 (2026-11-25)');
    expect(html).toContain('MANUAL_QUARANTINE');
    expect(html).toContain('value="1000"');
    expect(html).toContain('Accept all auto (exact code matches)');
    expect(html).toContain('Quarantine unmapped');
    expect(html).toContain('Save mapping versions');
    expect(html).toContain('Reload mappings');
    expect(html).not.toContain('Go to Import Wizard');

    const emptyHtml = renderToStaticMarkup(
      createElement(CoaMappingEditor, {
        report: null,
        accounts: [],
        drafts: {},
        notice: null,
        commitResult: null,
        onChange: noop,
        onAcceptAuto: noop,
        onQuarantineUnmapped: noop,
        onSave: noop,
        onReload: noop,
        onNavigate: noop,
      }),
    );
    expect(emptyHtml).toContain('The mapping report could not be read.');
    expect(emptyHtml).toContain('Go to Import Wizard');
  });

  it('renders the populated board pack from server-issued rows only (U2/U5)', () => {
    const pack: BoardPackReportPayload = {
      companyId: '11111111-1111-4111-8111-111111111111',
      companyName: 'Preview Co',
      baseCurrency: 'USD',
      range: { fromPeriodCode: 'P01', throughPeriodCode: 'P02', fiscalYear: 2026 },
      rows: [
        {
          section: 'cover',
          key: 'statement:pnl.revenue',
          label: 'Revenue (YTD)',
          value: '987.65',
          detail: 'Year to date P01 to P02, FY2026',
        },
        {
          section: 'bva',
          key: 'bva:4000',
          label: '4000 - Service revenue',
          value: '750.25',
          detail: 'Plan not planned; variance not planned; not planned; na',
        },
      ],
      articulation: {
        valid: false,
        checks: [
          {
            id: 'A3',
            name: 'Balance sheet',
            passed: false,
            delta: '1.00',
            detail: 'assets != liabilities + equity',
          },
        ],
      },
      sources: [
        {
          batchId: '22222222-2222-4222-8222-222222222222',
          sourceFilename: 'preview.csv',
          sourceHash: 'b'.repeat(64),
          importedAt: '2026-11-25T00:00:00.000Z',
        },
      ],
      hasPlan: true,
      basis: 'Year to date P01 to P02, FY2026; plan basis: Budget FY2026 v1',
      disclosure: 'All figures are engine output.',
      bva: {
        companyId: '11111111-1111-4111-8111-111111111111',
        fiscalYear: 2026,
        throughPeriodCode: 'P02',
        scenarioId: null,
        scenarioName: 'Budget FY2026',
        planVersionId: null,
        versionNo: 1,
        hasPlan: true,
        rows: [
          {
            accountCode: '4000',
            accountName: 'Service revenue',
            accountType: 'revenue',
            actual: '750.25',
            plan: null,
            varianceAmount: null,
            variancePctKind: 'null',
            variancePctFormatted: null,
            favorability: 'na',
          },
        ],
        totals: {
          actual: '750.25',
          plan: '0.00',
          unplannedActual: '750.25',
          varianceAmount: '0.00',
          plannedRows: 0,
          unplannedRows: 1,
          favorable: 0,
          unfavorable: 0,
          neutral: 0,
          na: 1,
        },
        byType: [],
      },
    };

    const html = renderToStaticMarkup(
      createElement(BoardPackPreview, {
        pack,
        periods: [{ code: 'P02', label: 'P02 (Feb 2026)' }],
        period: 'P02',
        partial: true,
        onPeriodChange: () => {},
        onExport: () => {},
        onOpenDistributions: () => {},
      }),
    );

    for (const row of pack.rows) {
      expect(html).toContain(row.label);
      expect(html).toContain(row.value);
      if (row.detail !== null) expect(html).toContain(row.detail);
    }
    expect(html).toContain('>Board Pack Export</h1>');
    expect(html).toContain('Export XLSX');
    expect(html).toContain('Export PDF');
    expect(html).toContain('Export PPTX');
    expect(html).toContain('Partial workspace data');
    expect(html).toContain('A3 fail 1.00');
    expect(html).not.toContain('—%');
  });

  it('renders M2 data-only industry packs inside CoaMapperPage without inventing metrics (WI-0039)', () => {
    const noop = (): void => {};
    const packs: readonly IndustryPackDetail[] = [
      {
        key: 'saas',
        name: 'SaaS / Tech',
        version: '2.1.1',
        description: 'SaaS revenue and unit economics baseline.',
        defaultCalendar: '12month',
        defaultCurrencyHint: 'USD',
        localeHint: 'en-US',
        dataOnly: true,
        sha256ManifestHash: 'a'.repeat(64),
        accounts: [
          {
            code: '4000',
            name: 'Subscription Revenue',
            packType: 'revenue',
            section: 'Revenue',
            type: 'revenue',
            normalSide: 'credit',
            statementLineKey: 'pl.revenue.product',
            isControl: true,
            isPostable: true,
          },
        ],
        drivers: [
          {
            key: 'arpu',
            name: 'ARPU',
            type: 'manual',
            unit: 'money',
            low: '0',
            high: '1000000000',
            defaultMethod: 'manual',
            links: ['revenue'],
          },
        ],
        kpis: [
          {
            key: 'nrr',
            name: 'Net Revenue Retention %',
            unit: 'nrr_pct',
            formula: '100 - churn * 100',
            targetValue: '115',
            targetDirection: 'gte',
            definition: 'Net Revenue Retention %',
            goodThreshold: '110',
            watchThreshold: '100',
          },
        ],
        layouts: [],
      },
    ];

    const populatedHtml = renderToStaticMarkup(
      createElement(IndustryPackCatalogPanel, {
        packs,
        selectedKey: 'saas',
        appliedResult: {
          companyId: '11111111-1111-4111-8111-111111111111',
          packKey: 'saas',
          packVersion: '2.1.1',
          inserted: 7,
          updated: 0,
          accounts: [],
        },
        onSelect: noop,
        onApply: noop,
      }),
    );

    expect(populatedHtml).toContain('Data-only industry pack templates (1 verified)');
    expect(populatedHtml).toContain('SaaS / Tech');
    expect(populatedHtml).toContain('DATA-ONLY');
    expect(populatedHtml).toContain('Apply SaaS / Tech chart');
    expect(populatedHtml).toContain('Applied saas v2.1.1: 7 created, 0 updated.');
    expect(populatedHtml).toContain('pl.revenue.product');
    expect(populatedHtml).toContain('Net Revenue Retention %');
    expect(populatedHtml).toContain('Search industry packs');
    expect(populatedHtml).toContain('Filter by calendar');
    expect(populatedHtml).toContain('Showing 1 of 1 verified packs');

    const emptyHtml = renderToStaticMarkup(
      createElement(IndustryPackCatalogPanel, {
        packs: [],
        selectedKey: null,
        appliedResult: null,
        onSelect: noop,
        onApply: noop,
      }),
    );
    expect(emptyHtml).toContain('No verified industry packs were loaded for this workspace.');
  });

  it('mounts Connectors radio option inside ImportWizardPage (1 h1) and renders all ConnectorsPanel states honestly (WI-0040)', () => {
    const noop = (): void => {};
    const companyId = '11111111-1111-4111-8111-111111111111';

    const wizardHtml = renderToStaticMarkup(
      createElement(ImportWizardContent, {
        company: {
          id: companyId,
          name: 'Wire Co',
          currency: 'USD',
          calendarKind: '12month',
          fiscalYear: 2026,
          calendarYears: [],
          periodCount: 12,
        },
        authToken: 'token-123',
        onNavigate: noop,
      }),
    );
    expect(wizardHtml.match(/<h1\b/g)?.length).toBe(1);
    expect(wizardHtml).toContain('Actuals — GL journal CSV');
    expect(wizardHtml).toContain('Budget — account × period plan CSV');
    expect(wizardHtml).toContain('Connectors — Google Sheets, QBO, Xero, NetSuite &amp; D365 sync');

    const loadingHtml = renderToStaticMarkup(
      createElement(ConnectorsPanel, {
        companyId,
        authToken: 'token-123',
        onNavigate: noop,
        initialState: 'loading',
      }),
    );
    expect(loadingHtml).toContain('role="status"');
    expect(loadingHtml).toContain('Loading connectors and sync ledger...');

    const emptyHtml = renderToStaticMarkup(
      createElement(ConnectorsPanel, {
        companyId,
        authToken: 'token-123',
        onNavigate: noop,
        initialState: 'empty',
        initialOverview: { companyId, baseCurrency: 'USD', connectors: [], recentRuns: [] },
      }),
    );
    expect(emptyHtml).toContain('No external connectors are configured for this company yet.');
    expect(emptyHtml).toContain('Reload Connectors');
    expect(emptyHtml).toContain('<option value="netsuite">NetSuite</option>');
    expect(emptyHtml).toContain('<option value="dynamics_365">Dynamics 365</option>');

    const errorHtml = renderToStaticMarkup(
      createElement(ConnectorsPanel, {
        companyId,
        authToken: 'token-123',
        onNavigate: noop,
        initialState: 'error',
        initialFailure: {
          code: 'TENANT_FORBIDDEN',
          message: 'Only workspace owners or editors may configure or run external connectors.',
          action: 'load',
        },
      }),
    );
    expect(errorHtml).toContain('TENANT_FORBIDDEN');
    expect(errorHtml).toContain('Retry failed action');

    const overviewWithQuarantine: ConnectorsOverviewResponse = {
      companyId,
      baseCurrency: 'USD',
      connectors: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          companyId,
          sourceSystem: 'quickbooks_online',
          name: 'QBO Sandbox Primary',
          externalRef: 'realm-913035',
          syncCursor: '2026-04-30',
          status: 'active',
          lastSyncedAt: '2026-11-26T00:00:00.000Z',
          createdAt: '2026-11-26T00:00:00.000Z',
          updatedAt: '2026-11-26T00:00:00.000Z',
        },
        {
          id: '44444444-4444-4444-8444-444444444444',
          companyId,
          sourceSystem: 'netsuite',
          name: 'NetSuite US Parent',
          externalRef: '9001234_SB1',
          syncCursor: 'ns-cursor-04',
          status: 'active',
          lastSyncedAt: '2026-12-01T00:00:00.000Z',
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
        {
          id: '55555555-5555-4555-8555-555555555555',
          companyId,
          sourceSystem: 'dynamics_365',
          name: 'D365 Finance USMF',
          externalRef: 'usmf.operations.dynamics.com',
          syncCursor: 'd365-cursor-04',
          status: 'active',
          lastSyncedAt: '2026-12-01T00:05:00.000Z',
          createdAt: '2026-12-01T00:05:00.000Z',
          updatedAt: '2026-12-01T00:05:00.000Z',
        },
      ],
      recentRuns: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          companyId,
          connectorId: '22222222-2222-4222-8222-222222222222',
          sourceSystem: 'quickbooks_online',
          connectorName: 'QBO Sandbox Primary',
          mode: 'incremental',
          status: 'quarantined',
          cursorBefore: '2026-04-01',
          cursorAfter: '2026-04-01',
          sourceHash: 'a'.repeat(64),
          rowsPulled: 2,
          rowsImported: 0,
          rowsQuarantined: 2,
          totalDebits: '500.00',
          totalCredits: '450.00',
          reconciliationStatus: 'mismatch_quarantined',
          reconciliationReason: 'RECONCILIATION_IMBALANCE:ref=QBO-BAD:debit=500.00:credit=450.00',
          importBatchId: null,
          replacedRunId: null,
          startedAt: '2026-11-26T00:05:00.000Z',
          completedAt: '2026-11-26T00:05:01.000Z',
        },
        {
          id: '66666666-6666-4666-8666-666666666666',
          companyId,
          connectorId: '44444444-4444-4444-8444-444444444444',
          sourceSystem: 'netsuite',
          connectorName: 'NetSuite US Parent',
          mode: 'incremental',
          status: 'completed',
          cursorBefore: null,
          cursorAfter: 'ns-cursor-04',
          sourceHash: 'b'.repeat(64),
          rowsPulled: 4,
          rowsImported: 4,
          rowsQuarantined: 0,
          totalDebits: '2600.75',
          totalCredits: '2600.75',
          reconciliationStatus: 'matched',
          reconciliationReason: null,
          importBatchId: '77777777-7777-4777-8777-777777777777',
          replacedRunId: null,
          startedAt: '2026-12-01T00:01:00.000Z',
          completedAt: '2026-12-01T00:01:01.000Z',
        },
        {
          id: '88888888-8888-4888-8888-888888888888',
          companyId,
          connectorId: '55555555-5555-4555-8555-555555555555',
          sourceSystem: 'dynamics_365',
          connectorName: 'D365 Finance USMF',
          mode: 'incremental',
          status: 'completed',
          cursorBefore: null,
          cursorAfter: 'd365-cursor-04',
          sourceHash: 'c'.repeat(64),
          rowsPulled: 4,
          rowsImported: 4,
          rowsQuarantined: 0,
          totalDebits: '3625.75',
          totalCredits: '3625.75',
          reconciliationStatus: 'matched',
          reconciliationReason: null,
          importBatchId: '99999999-9999-4999-8999-999999999999',
          replacedRunId: null,
          startedAt: '2026-12-01T00:02:00.000Z',
          completedAt: '2026-12-01T00:02:01.000Z',
        },
      ],
    };
    const partialHtml = renderToStaticMarkup(
      createElement(ConnectorsPanel, {
        companyId,
        authToken: 'token-123',
        onNavigate: noop,
        initialState: 'populated',
        initialOverview: overviewWithQuarantine,
      }),
    );
    expect(partialHtml).toContain('Partial workspace data');
    expect(partialHtml).toContain('QBO Sandbox Primary (QuickBooks Online)');
    expect(partialHtml).toContain('NetSuite US Parent (NetSuite)');
    expect(partialHtml).toContain('D365 Finance USMF (Dynamics 365)');
    expect(partialHtml).toContain('2600.75');
    expect(partialHtml).toContain('3625.75');
    expect(partialHtml).toContain('mismatch_quarantined: RECONCILIATION_IMBALANCE');
    expect(partialHtml).toContain('500.00');
    expect(partialHtml).toContain('450.00');
    expect(partialHtml).not.toContain('<h1>');
    expect(partialHtml).not.toContain('rounded-full');
  });

  it('mounts Onboarding radio option inside ImportWizardPage (1 h1) and renders all OnboardingPipelinePanel states honestly (WI-0042)', () => {
    const noop = (): void => {};
    const companyId = '11111111-1111-4111-8111-111111111111';

    const wizardHtml = renderToStaticMarkup(
      createElement(ImportWizardContent, {
        company: {
          id: companyId,
          name: 'Wire Co',
          currency: 'USD',
          calendarKind: '12month',
          fiscalYear: 2026,
          calendarYears: [],
          periodCount: 12,
        },
        authToken: 'token-123',
        onNavigate: noop,
      }),
    );
    expect(wizardHtml.match(/<h1\b/g)?.length).toBe(1);
    expect(wizardHtml).toContain('Onboarding — CoA match, validation &amp; cutover rehearsal');

    const loadingHtml = renderToStaticMarkup(
      createElement(OnboardingPipelinePanel, {
        companyId,
        authToken: 'token-123',
        onNavigate: noop,
        initialState: 'loading',
      }),
    );
    expect(loadingHtml).toContain('role="status"');
    expect(loadingHtml).toContain('Running deterministic CoA matching');

    const emptyHtml = renderToStaticMarkup(
      createElement(OnboardingPipelinePanel, {
        companyId,
        authToken: 'token-123',
        onNavigate: noop,
        initialState: 'empty',
      }),
    );
    expect(emptyHtml).toContain('No partner migration payload has been validated yet.');
    expect(emptyHtml).toContain('Validate Partner Export');

    const errorHtml = renderToStaticMarkup(
      createElement(OnboardingPipelinePanel, {
        companyId,
        authToken: 'token-123',
        onNavigate: noop,
        initialState: 'error',
        initialFailure: {
          code: 'TENANT_FORBIDDEN',
          message: 'Only workspace owners or editors may run customer onboarding.',
          action: 'validate',
        },
      }),
    );
    expect(errorHtml).toContain('TENANT_FORBIDDEN');
    expect(errorHtml).toContain('Retry failed action');

    const validationReport: OnboardingValidationReport = {
      companyId,
      sourceHash: 'd'.repeat(64),
      asOfDate: '2026-11-26',
      rowsIn: 10,
      importableCount: 8,
      quarantinedCount: 2,
      rowAccountingTies: true,
      duplicatesDetected: 0,
      entryCount: 4,
      totalDebits: '58000.00',
      totalCredits: '58000.00',
      coveredPeriods: ['FY2026 P01', 'FY2026 P02', 'FY2026 P04'],
      missingInteriorPeriods: ['FY2026 P03'],
      leadingZeroCollisions: [],
      quarantineBreakdown: [{ category: 'BLANK_ROW', count: 1 }],
      quarantined: [{ rowNo: 10, reason: 'BLANK_ROW' }],
      anomalies: [
        {
          kind: 'calendar_gap',
          severity: 'review',
          title: 'Potential exception — review calendar gap',
          detail: 'Potential exception — review: Missing interior fiscal period(s): FY2026 P03.',
        },
      ],
      suggestions: [
        {
          sourceCode: 'OPS-CASH',
          rowCount: 3,
          sampleValues: ['Collection'],
          currentStatus: 'unmapped',
          currentAccountCode: null,
          suggestedAccountCode: '1000',
          suggestedAccountName: 'Operating Cash',
          matchRule: 'token_name_match',
          confidenceScore: 74,
          reason: 'Deterministic keyword match',
          requiresHumanApproval: true,
        },
      ],
      availableAccounts: [{ code: '1000', name: 'Operating Cash' }],
      goLiveStatus: 'ready_with_warnings',
      blockers: [],
      warnings: ['Potential exception — review: Missing interior fiscal period(s): FY2026 P03.'],
    };

    const populatedHtml = renderToStaticMarkup(
      createElement(OnboardingPipelinePanel, {
        companyId,
        authToken: 'token-123',
        onNavigate: noop,
        initialState: 'populated',
        initialValidation: validationReport,
        initialRehearsals: [
          {
            companyId,
            mode: 'dry_run',
            rehearsalHash: 'a'.repeat(64),
            sourceHash: 'd'.repeat(64),
            validation: validationReport,
            committed: null,
            trialBalanceAfter: {
              isBalanced: true,
              totalDebit: '58000.00',
              totalCredit: '58000.00',
              accountCount: 4,
            },
            executedAt: '2026-11-26T05:30:00.000Z',
          },
        ],
      }),
    );
    expect(populatedHtml).toContain('Partial workspace data');
    expect(populatedHtml).toContain('Row accounting ties');
    expect(populatedHtml).toContain('FY2026 P03');
    expect(populatedHtml).toContain('Approve Selected CoA Mappings');
    expect(populatedHtml).toContain('Cutover rehearsal ledger (1 run(s))');
    expect(populatedHtml).toContain('58000.00');
    expect(populatedHtml).not.toContain('<h1>');
    expect(populatedHtml).not.toContain('rounded-full');
  });

  it('covers DOC1 contextual screen help, LOC1-LOC3 i18n/RTL/currency display precision, and DOC3 onboarding checklist states (WI-0043)', () => {
    const noop = (): void => {};
    const companyId = '11111111-1111-4111-8111-111111111111';

    // LOC1: 100% translation key parity across en-US, ar-SA, and pseudo
    expect(getMissingTranslationKeys('en-US')).toEqual([]);
    expect(getMissingTranslationKeys('ar-SA')).toEqual([]);
    expect(getMissingTranslationKeys('pseudo')).toEqual([]);
    const arCov = getTranslationCoverage('ar-SA');
    expect(arCov.translatedKeys).toBe(arCov.totalKeys);
    expect(arCov.totalKeys).toBeGreaterThanOrEqual(40);

    // DOC1: every spine route has keyed title, summary, whatToCheck, nextStep in both locales
    for (const route of SPINE_ROUTE_DEFS) {
      const key = SPINE_HELP_KEYS[route.id];
      expect(I18N_MESSAGES['en-US'][`${key}.title`].length).toBeGreaterThan(3);
      expect(I18N_MESSAGES['ar-SA'][`${key}.title`].length).toBeGreaterThan(3);
    }

    // LOC2: 0/2/3-decimal currencies via exact string + BigInt formatting (no JS float loss)
    expect(formatLocalizedCurrencyDisplay('1234567.89', 'JPY', 'en-US')).toBe('JPY 1,234,567');
    expect(formatLocalizedCurrencyDisplay('1234567.89', 'USD', 'en-US')).toBe('USD 1,234,567.89');
    expect(formatLocalizedCurrencyDisplay('1234567.891', 'KWD', 'en-US')).toBe('KWD 1,234,567.891');
    expect(formatLocalizedCurrencyDisplay('1000.5', 'KWD', 'pseudo')).toBe('[~KWD 1,000.500~]');

    // LOC3: App shell toggles dir="rtl" cleanly with ar-SA while keeping 1 skip-link & closed drawer hidden
    const rtlShell = renderToStaticMarkup(
      createElement(App, { initialPath: '/setup', initialLocale: 'ar-SA' }),
    );
    expect(rtlShell).toContain('dir="rtl"');
    expect(rtlShell).toContain('data-locale="ar-SA"');
    expect(rtlShell.match(/href="#main-content"/g)?.length).toBe(1);
    expect(rtlShell).toContain('المساعدة والدليل');
    expect(rtlShell).not.toContain('data-help-key=');
    expect(rtlShell).not.toContain('<aside');

    const readyChecklist: OnboardingChecklistResponse = {
      companyId,
      actorRole: 'owner',
      steps: [
        { id: 'company_setup', done: true, evidence: '12 fiscal periods active.', actionPath: '/setup' },
        { id: 'chart_of_accounts', done: true, evidence: '8 postable accounts configured.', actionPath: '/coa-mapper' },
        { id: 'actuals_import', done: true, evidence: '1 actuals batch committed.', actionPath: '/import' },
        { id: 'plan_baseline', done: true, evidence: '1 current plan version committed.', actionPath: '/model-grid' },
        { id: 'owner_signoff', done: false, evidence: 'Awaiting owner sign-off.', actionPath: '/setup' },
      ],
      completedCount: 4,
      totalCount: 5,
      readyForSignoff: true,
      isComplete: false,
      signedOffAt: null,
      signedOffByName: null,
    };

    const readyHtml = renderToStaticMarkup(
      createElement(HelpGuidanceDrawer, {
        isOpen: true,
        onClose: noop,
        currentPath: '/model-grid',
        company: {
          id: companyId,
          name: 'Wire Co',
          currency: 'USD',
          calendarKind: '12month',
          fiscalYear: 2026,
          calendarYears: [],
          periodCount: 12,
        },
        authToken: 'token-123',
        displayLocale: 'en-US',
        displayTimeZone: 'America/New_York',
        onChangeLocale: noop,
        onChangeTimeZone: noop,
        onNavigate: noop,
        initialChecklist: readyChecklist,
      }),
    );
    expect(readyHtml).toContain('data-help-key="help.screen.model_grid"');
    expect(readyHtml).toContain('4/5');
    expect(readyHtml).toContain('Complete Onboarding');
    expect(readyHtml).not.toContain('<h1>');
    expect(readyHtml).not.toContain('rounded-full');

    const errorHtml = renderToStaticMarkup(
      createElement(HelpGuidanceDrawer, {
        isOpen: true,
        onClose: noop,
        currentPath: '/sign-in',
        company: {
          id: companyId,
          name: 'Wire Co',
          currency: 'USD',
          calendarKind: '12month',
          fiscalYear: 2026,
          calendarYears: [],
          periodCount: 12,
        },
        authToken: 'token-123',
        displayLocale: 'pseudo',
        displayTimeZone: 'UTC',
        onChangeLocale: noop,
        onChangeTimeZone: noop,
        onNavigate: noop,
        initialError: { code: 'TENANT_FORBIDDEN', message: 'Forbidden checklist test.' },
      }),
    );
    expect(errorHtml).toContain('TENANT_FORBIDDEN');
    expect(errorHtml).toContain('[~');
  });

  it('renders ActualsGrid server-side paging controls, queryDurationMs, excluded cold-archive disclosure, and ColdArchivePanel without rounded-full pills (WI-0061B)', () => {
    const noop = (): void => {};
    const companyId = '11111111-1111-4111-8111-111111111111';
    const userId = '22222222-2222-4222-8222-222222222222';
    const archiveId = '33333333-3333-4333-8333-333333333333';

    const pagedReport: PagedTrialBalanceReport = {
      companyId,
      throughPeriodCode: 'P12',
      fiscalYear: 2026,
      offset: 0,
      limit: 25,
      search: '',
      includeArchived: false,
      totalRows: 120,
      rows: [
        {
          accountId: '44444444-4444-4444-8444-444444444444',
          code: '1000',
          name: 'Operating Cash',
          type: 'asset',
          normalSide: 'debit',
          statementLineKey: 'bs.asset.cash',
          totalDebit: '3000.00',
          totalCredit: '0.00',
          naturalActivity: '3000.00',
          sheetContribution: '3000.00',
        },
      ],
      totalDebit: '3000.00',
      totalCredit: '3000.00',
      isBalanced: true,
      unbalancedEntryIds: [],
      archivedFiscalYears: [2025],
      excludedArchivedYears: [2025],
      queryDurationMs: 4.2,
      sources: [
        {
          batchId: '55555555-5555-4555-8555-555555555555',
          sourceFilename: 'fy2026.csv',
          sourceHash: 'c'.repeat(64),
          importedAt: '2026-12-04T00:00:00.000Z',
        },
      ],
    };

    const overview: ArchivingOverviewResponse = {
      companyId,
      policies: [
        {
          id: '66666666-6666-4666-8666-666666666666',
          companyId,
          dataClass: 'audit_trail',
          activeRetentionDays: 365,
          archiveAfterDays: 2555,
          deleteAfterDays: null,
          holdLegal: true,
          updatedBy: userId,
          updatedAt: '2026-12-04T00:00:00.000Z',
        },
      ],
      fiscalYears: [
        {
          fiscalYear: 2025,
          periodCount: 12,
          hardClosedCount: 12,
          allHardClosed: true,
          isArchived: true,
          canArchive: false,
          canRestore: true,
          activeArchiveId: archiveId,
        },
        {
          fiscalYear: 2026,
          periodCount: 12,
          hardClosedCount: 2,
          allHardClosed: false,
          isArchived: false,
          canArchive: false,
          canRestore: false,
          activeArchiveId: null,
        },
      ],
      archives: [],
      multiYearSummary: [
        {
          fiscalYear: 2025,
          sourceTier: 'cold_archive',
          entryCount: 1,
          rowCount: 2,
          totalDebit: '5000.00',
          totalCredit: '5000.00',
          revenueTotal: '5000.00',
          netIncome: '5000.00',
          closingCash: '5000.00',
        },
        {
          fiscalYear: 2026,
          sourceTier: 'active_gl',
          entryCount: 1,
          rowCount: 2,
          totalDebit: '3000.00',
          totalCredit: '3000.00',
          revenueTotal: '3000.00',
          netIncome: '3000.00',
          closingCash: '3000.00',
        },
      ],
      summaryQueryDurationMs: 1.9,
    };

    const html = renderToStaticMarkup(
      createElement(ActualsGrid, {
        companyId,
        authToken: 'tok-grid',
        currency: 'USD',
        periodCount: 12,
        fiscalYear: 2026,
        onNavigate: noop,
        initialPagedReport: pagedReport,
        initialArchivingOverview: overview,
      }),
    );

    expect(html).toContain('Showing 1–1 of 120 account(s)');
    expect(html).toContain('Server page query: 4.2ms');
    expect(html).toContain('Cold-archived fiscal year(s) FY2025 are excluded from live recalculation');
    expect(html).toContain('Cold Archive');
    expect(html).toContain('Active GL');
    expect(html).toContain('Restore FY2025');
    expect(html).toContain('Archive FY2026');
    expect(html).toContain('Multi-year summary: 1.9ms');
    expect(html).not.toContain('<h1>');
    expect(html).not.toContain('rounded-full');
  });

  it('renders DistributionsDrawer correctly without prohibited rounded-full pills', () => {
    const mockClient = {
      listReportSchedules: async () => [],
      listAlertRules: async () => [],
    } as unknown as ApiClient;

    const html = renderToStaticMarkup(
      createElement(DistributionsDrawer, {
        companyId: '00000000-0000-4000-8000-000000000001',
        client: mockClient,
        onClose: () => {},
      }),
    );
    expect(html).toContain('Distributions &amp; Alerts');
    expect(html).toContain('Report Schedules');
    expect(html).toContain('Threshold Alerts');
    expect(html).not.toContain('rounded-full');
  });

  it('WI-0070B: renders ApiWebhooksPanel across loading, empty, error, owner populated, and viewer read-only states with zero pills and zero extra h1', () => {
    const companyId = '00000000-0000-4000-8000-000000000001';
    const mockClient = {} as unknown as ApiClient;

    const loadingHtml = renderToStaticMarkup(
      createElement(ApiWebhooksPanel, {
        companyId,
        client: mockClient,
        isOwner: true,
        forcedState: 'loading',
      }),
    );
    expect(loadingHtml).toContain('role="status"');
    expect(loadingHtml).toContain('Loading Public API keys, HMAC webhooks, and feature flags');
    expect(loadingHtml).not.toContain('rounded-full');
    expect(loadingHtml).not.toContain('<h1');

    const emptyHtml = renderToStaticMarkup(
      createElement(ApiWebhooksPanel, {
        companyId,
        client: mockClient,
        isOwner: true,
        forcedState: 'empty',
      }),
    );
    expect(emptyHtml).toContain('No API keys, webhook subscriptions, or tenant feature flags are configured yet.');
    expect(emptyHtml).not.toContain('rounded-full');

    const errorHtml = renderToStaticMarkup(
      createElement(ApiWebhooksPanel, {
        companyId,
        client: mockClient,
        isOwner: true,
        forcedState: 'error',
      }),
    );
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain('Retry');

    const populatedHtml = renderToStaticMarkup(
      createElement(ApiWebhooksPanel, {
        companyId,
        client: mockClient,
        isOwner: true,
        initialKeys: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            companyId,
            name: 'BI Warehouse Sync',
            keyPrefix: 'ofpa_live_abcd',
            scopes: ['read:statements'],
            revokedAt: null,
            createdBy: '22222222-2222-4222-8222-222222222222',
            createdAt: '2026-12-05T00:00:00.000Z',
          },
        ],
        initialWebhooks: [
          {
            id: '33333333-3333-4333-8333-333333333333',
            companyId,
            url: 'https://hooks.example.com/onefpa',
            events: ['plan.approved'],
            status: 'active',
            createdBy: '22222222-2222-4222-8222-222222222222',
            createdAt: '2026-12-05T00:00:00.000Z',
          },
        ],
        initialFlags: { 'public-api-v1': true },
      }),
    );
    expect(populatedHtml).toContain('BI Warehouse Sync');
    expect(populatedHtml).toContain('ofpa_live_abcd');
    expect(populatedHtml).toContain('https://hooks.example.com/onefpa');
    expect(populatedHtml).toContain('Send Test Ping');
    expect(populatedHtml).toContain('public-api-v1');
    expect(populatedHtml).not.toContain('rounded-full');
    expect(populatedHtml).not.toContain('<h1');

    const viewerHtml = renderToStaticMarkup(
      createElement(ApiWebhooksPanel, {
        companyId,
        client: mockClient,
        isOwner: false,
        initialKeys: [],
        initialWebhooks: [],
        initialFlags: {},
      }),
    );
    expect(viewerHtml).toContain('API key minting, webhook configuration, and feature flag overrides are restricted to company owners.');
    expect(viewerHtml).not.toContain('rounded-full');
  });

  it('WI-0066C: renders SoxControlsPanel across loading, empty, error, and populated states with zero pills and zero extra h1', () => {
    const companyId = '00000000-0000-4000-8000-000000000001';
    const noop = () => {};

    const loadingHtml = renderToStaticMarkup(
      createElement(SoxControlsPanel, {
        companyId,
        authToken: 'tok-sox',
        onNavigate: noop,
        forcedState: 'loading',
      }),
    );
    expect(loadingHtml).toContain('Loading SOX controls');
    expect(loadingHtml).not.toContain('rounded-full');
    expect(loadingHtml).not.toContain('<h1');

    const emptyHtml = renderToStaticMarkup(
      createElement(SoxControlsPanel, {
        companyId,
        authToken: 'tok-sox',
        onNavigate: noop,
        forcedState: 'empty',
      }),
    );
    expect(emptyHtml).toContain('Sign in and configure a company workspace to inspect SOX controls');
    expect(emptyHtml).toContain('Go to Sign In');
    expect(emptyHtml).not.toContain('rounded-full');

    const errorHtml = renderToStaticMarkup(
      createElement(SoxControlsPanel, {
        companyId,
        authToken: 'tok-sox',
        onNavigate: noop,
        forcedState: 'error',
      }),
    );
    expect(errorHtml).toContain('SOX_CONTROLS_ERROR');

    const populatedHtml = renderToStaticMarkup(
      createElement(SoxControlsPanel, {
        companyId,
        authToken: 'tok-sox',
        onNavigate: noop,
        initialRules: [
          {
            id: '44444444-4444-4444-8444-444444444444',
            companyId,
            actionKind: 'plan_approval',
            minAmount: '100000.01',
            maxAmount: null,
            requiredRole: 'owner',
            createdBy: '66666666-6666-4666-8666-666666666666',
            createdAt: '2026-12-05T00:00:00.000Z',
          },
        ],
        initialAttestations: [
          {
            id: '55555555-5555-4555-8555-555555555555',
            companyId,
            fiscalPeriodCode: 'P01',
            controlKey: 'SOX-CTRL-01',
            attestedBy: '66666666-6666-4666-8666-666666666666',
            statementText: 'GL reconciled to sub-ledger with zero exceptions.',
            attestedAt: '2026-12-05T00:00:00.000Z',
            createdAt: '2026-12-05T00:00:00.000Z',
            sha256_digest: 'a'.repeat(64),
          },
        ],
      }),
    );
    expect(populatedHtml).toContain('plan_approval');
    expect(populatedHtml).toContain('100000.01');
    expect(populatedHtml).toContain('SOX-CTRL-01');
    expect(populatedHtml).not.toContain('rounded-full');
    expect(populatedHtml).not.toContain('<h1');
  });

  it('WI-0064B/0065B/0067C/0068C: renders M4 enterprise setup panels without rounded-full pills or extra h1', () => {
    const companyId = '00000000-0000-4000-8000-000000000001';
    const userId = '00000000-0000-4000-8000-000000000002';
    const mockClient = {} as unknown as ApiClient;

    const panels = [
      renderToStaticMarkup(createElement(DimensionRbacPanel, { companyId, client: mockClient, isOwner: true, currentUserId: userId })),
      renderToStaticMarkup(createElement(SsoConfigPanel, { companyId, client: mockClient, isOwner: true })),
      renderToStaticMarkup(createElement(PrivacyDsrPanel, { companyId, companyName: 'Acme Corp', client: mockClient, isOwner: true })),
      renderToStaticMarkup(createElement(BillingPanel, { companyId, client: mockClient, isOwner: true })),
    ];

    for (const html of panels) {
      expect(html.length).toBeGreaterThan(80);
      expect(html).not.toContain('rounded-full');
      expect(html).not.toContain('<h1');
    }
  });

  it('WI-0098A: renders DesktopSyncPanel across loading, error, empty, in-sync, conflict, and viewer states with zero pills and zero extra h1', () => {
    const companyId = '00000000-0000-4000-8000-000000000001';
    const mockClient = {} as unknown as ApiClient;

    const loadingHtml = renderToStaticMarkup(
      createElement(DesktopSyncPanel, { companyId, client: mockClient, isOwner: true, forcedState: 'loading' }),
    );
    expect(loadingHtml).toContain('Loading local desktop sync status');
    expect(loadingHtml).not.toContain('rounded-full');
    expect(loadingHtml).not.toContain('<h1');

    const errorHtml = renderToStaticMarkup(
      createElement(DesktopSyncPanel, { companyId, client: mockClient, isOwner: true, forcedState: 'error' }),
    );
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain('Retry');

    const emptyHtml = renderToStaticMarkup(
      createElement(DesktopSyncPanel, {
        companyId,
        client: mockClient,
        isOwner: true,
        initialStatus: {
          companyId,
          firstSync: true,
          checkpoint: null,
          evaluation: { state: 'in_sync', action: 'noop' },
          conflictNotice: null,
        },
      }),
    );
    expect(emptyHtml).toContain('No sync checkpoint yet');
    expect(emptyHtml).toContain('Local offline workspace mode');

    const checkpoint = {
      id: '11111111-1111-4111-8111-111111111111',
      companyId,
      remoteLabel: 'OneFP&A Cloud',
      direction: 'push' as const,
      lastAuditHash: 'audit-checked:4',
      localSnapshotSha256: 'a'.repeat(64),
      remoteSnapshotSha256: 'a'.repeat(64),
      conflictPolicy: 'manual_review' as const,
      status: 'in_sync' as const,
      syncedAt: '2026-12-06T17:00:00.000Z',
    };

    const inSyncHtml = renderToStaticMarkup(
      createElement(DesktopSyncPanel, {
        companyId,
        client: mockClient,
        isOwner: true,
        initialStatus: {
          companyId,
          firstSync: false,
          checkpoint,
          evaluation: { state: 'in_sync', action: 'noop' },
          conflictNotice: null,
        },
      }),
    );
    expect(inSyncHtml).toContain('Nothing to sync');
    expect(inSyncHtml).toContain('aaaaaaaaaaaa…');
    expect(inSyncHtml).toContain('Push to cloud');
    expect(inSyncHtml).not.toContain('rounded-full');

    const conflictHtml = renderToStaticMarkup(
      createElement(DesktopSyncPanel, {
        companyId,
        client: mockClient,
        isOwner: true,
        initialStatus: {
          companyId,
          firstSync: false,
          checkpoint: { ...checkpoint, status: 'conflict' },
          evaluation: { state: 'conflict', action: 'manual_review' },
          conflictNotice: 'Local and remote snapshots diverged.',
        },
      }),
    );
    expect(conflictHtml).toContain('Both sides changed');
    expect(conflictHtml).toContain('Keep this desktop (prefer_local)');
    expect(conflictHtml).toContain('Keep the cloud copy (prefer_remote)');
    expect(conflictHtml).not.toContain('rounded-full');

    const viewerHtml = renderToStaticMarkup(
      createElement(DesktopSyncPanel, {
        companyId,
        client: mockClient,
        isOwner: false,
        initialStatus: {
          companyId,
          firstSync: false,
          checkpoint,
          evaluation: { state: 'local_ahead', action: 'push_ready' },
          conflictNotice: null,
        },
      }),
    );
    expect(viewerHtml).toContain('Read-only: only owners and editors may run a sync.');
    expect(viewerHtml).toContain('This desktop has newer data.');
    expect(viewerHtml).not.toContain('<h1');
  });

  it('WI-0071: renders explicit read-only offline banner in App shell and verifies PWA manifest + GET-only SW cache', () => {
    const offlineHtml = renderToStaticMarkup(
      createElement(App, { initialPath: '/statements', initialOffline: true }),
    );
    expect(offlineHtml).toContain('data-testid="offline-readonly-banner"');
    expect(offlineHtml).toContain('Offline — read-only cached view; edits disabled');
    expect(offlineHtml).not.toContain('rounded-full');

    const onlineHtml = renderToStaticMarkup(
      createElement(App, { initialPath: '/statements', initialOffline: false }),
    );
    expect(onlineHtml).not.toContain('data-testid="offline-readonly-banner"');

    const manifest = JSON.parse(readFileSync(join(process.cwd(), 'public/manifest.webmanifest'), 'utf8')) as {
      name?: string;
      display?: string;
    };
    expect(manifest.name).toBe('OneFP&A');
    expect(manifest.display).toBe('standalone');

    const swText = readFileSync(join(process.cwd(), 'public/sw.js'), 'utf8');
    expect(swText).toContain("request.method !== 'GET'");
  });

  it('FIX-02: tracks real session userRole/userId in workspaceStore and renders non-owner read-only UI without hardcoded isOwner={true}', async () => {
    const { useWorkspaceStore } = await import('./state/workspaceStore.js');
    const { BenchmarksPanel } = await import('./components/BenchmarksPanel.js');

    useWorkspaceStore
      .getState()
      .signInSuccess('viewer@company.test', '11111111-1111-4111-8111-111111111111', 'viewer');
    expect(useWorkspaceStore.getState().userId).toBe('11111111-1111-4111-8111-111111111111');
    expect(useWorkspaceStore.getState().userRole).toBe('viewer');

    for (const file of [
      'src/pages/SetupWizardPage.tsx',
      'src/pages/StatementsPage.tsx',
      'src/pages/CoaMapperPage.tsx',
      'src/pages/ModelGridPage.tsx',
    ]) {
      const source = readFileSync(join(process.cwd(), file), 'utf8');
      expect(source).not.toContain('isOwner={true}');
      expect(source).not.toContain('currentUserId={company.id}');
    }

    const mockClient = {
      listDimensionPolicies: async () => [],
      getSsoConfig: async () => null,
      listDsrRequests: async () => [],
      listBenchmarkSeries: async () => [],
      listMaTransactions: async () => [],
      listEquityRounds: async () => [],
      listMarketplaceListings: async () => [],
      listMarketplaceInstalls: async () => [],
    } as unknown as ApiClient;

    const rbacHtml = renderToStaticMarkup(
      createElement(DimensionRbacPanel, {
        companyId: '22222222-2222-4222-8222-222222222222',
        client: mockClient,
        isOwner: false,
        currentUserId: '11111111-1111-4111-8111-111111111111',
      }),
    );
    expect(rbacHtml).not.toContain('+ Add Policy');

    const benchHtml = renderToStaticMarkup(
      createElement(BenchmarksPanel, {
        companyId: '22222222-2222-4222-8222-222222222222',
        client: mockClient,
        isOwner: false,
      }),
    );
    expect(benchHtml).not.toContain('Ingest Partner Feed');

    const syncHtml = renderToStaticMarkup(
      createElement(DesktopSyncPanel, {
        companyId: '22222222-2222-4222-8222-222222222222',
        client: mockClient,
        isOwner: false,
        initialStatus: {
          companyId: '22222222-2222-4222-8222-222222222222',
          firstSync: true,
          checkpoint: null,
          evaluation: { state: 'in_sync', action: 'noop' },
          conflictNotice: null,
        },
      }),
    );
    expect(syncHtml).toContain('Read-only: only owners and editors may run a sync.');

    useWorkspaceStore.getState().signOut();
    expect(useWorkspaceStore.getState().userId).toBeNull();
    expect(useWorkspaceStore.getState().userRole).toBeNull();
  });

  it('FIX-10 (NEON-027..NEON-030): enforces unique form labels, blank SSO secret preservation, and accessible modal dialog/tablist attributes', () => {
    const noop = () => {};
    const companyId = '00000000-0000-4000-8000-000000000001';
    const mockClient = {
      listReportSchedules: async () => [],
      listAlertRules: async () => [],
    } as unknown as ApiClient;

    // 1. SsoConfigPanel never submits a hardcoded 'placeholder-secret' when preserving existing secrets.
    const ssoSource = readFileSync(join(process.cwd(), 'src/components/SsoConfigPanel.tsx'), 'utf8');
    expect(ssoSource).not.toContain('placeholder-secret');
    expect(ssoSource).toContain('trimmedSecret.length > 0 ? { clientSecret: trimmedSecret } : {}');

    // 2. Every <label> in enterprise forms binds via htmlFor to a matching control id in the same component.
    const formFiles = [
      'src/components/SsoConfigPanel.tsx',
      'src/pages/SignInPage.tsx',
      'src/components/SoxControlsPanel.tsx',
      'src/components/BenchmarksPanel.tsx',
      'src/components/PrivacyDsrPanel.tsx',
      'src/components/DimensionRbacPanel.tsx',
      'src/components/ResidencyPanel.tsx',
      'src/components/DistributionsDrawer.tsx',
    ];
    for (const file of formFiles) {
      const src = readFileSync(join(process.cwd(), file), 'utf8');
      const labels = Array.from(src.matchAll(/<label\b([^>]*)>/g));
      expect(labels.length, `${file} should have labels`).toBeGreaterThan(0);
      for (const match of labels) {
        const attrs = match[1] ?? '';
        const htmlForMatch = /htmlFor="([^"]+)"/.exec(attrs);
        expect(htmlForMatch, `${file} label missing htmlFor: ${match[0]}`).not.toBeNull();
        const targetId = htmlForMatch![1]!;
        expect(src, `${file} missing id="${targetId}"`).toContain(`id="${targetId}"`);
      }
    }

    // 3. SignInPage & SoxControlsPanel rendered HTML include matching for/id pairs.
    const signInHtml = renderToStaticMarkup(createElement(SignInPage, { onNavigate: noop }));
    expect(signInHtml).toContain('for="sso-signin-company-id"');
    expect(signInHtml).toContain('id="sso-signin-company-id"');
    expect(signInHtml).toContain('for="sso-signin-email"');
    expect(signInHtml).toContain('id="sso-signin-email"');
    expect(signInHtml).toContain('for="sso-signin-issuer"');
    expect(signInHtml).toContain('id="sso-signin-issuer"');

    const soxHtml = renderToStaticMarkup(
      createElement(SoxControlsPanel, {
        companyId,
        authToken: 'tok-sox',
        onNavigate: noop,
        initialRules: [],
        initialAttestations: [],
      }),
    );
    expect(soxHtml).toContain('for="sox-rule-action-kind"');
    expect(soxHtml).toContain('id="sox-rule-action-kind"');
    expect(soxHtml).toContain('for="sox-att-period-code"');
    expect(soxHtml).toContain('id="sox-att-period-code"');

    // 4. DistributionsDrawer renders accessible dialog + WAI-ARIA tablist and Escape/focus-trap handlers.
    const drawerHtml = renderToStaticMarkup(
      createElement(DistributionsDrawer, {
        companyId,
        client: mockClient,
        onClose: noop,
      }),
    );
    expect(drawerHtml).toContain('role="dialog"');
    expect(drawerHtml).toContain('aria-modal="true"');
    expect(drawerHtml).toContain('aria-labelledby="distributions-drawer-title"');
    expect(drawerHtml).toContain('id="distributions-drawer-title"');
    expect(drawerHtml).toContain('role="tablist"');
    expect(drawerHtml).toContain('role="tab"');
    expect(drawerHtml).toContain('aria-controls="dist-panel-schedules"');
    expect(drawerHtml).toContain('tabindex="0"');
    expect(drawerHtml).toContain('tabindex="-1"');
    expect(drawerHtml).toContain('role="tabpanel"');
    expect(drawerHtml).toContain('aria-labelledby="dist-tab-schedules"');

    const drawerSource = readFileSync(join(process.cwd(), 'src/components/DistributionsDrawer.tsx'), 'utf8');
    expect(drawerSource).toContain("event.key === 'Escape'");
    expect(drawerSource).toContain("event.key === 'Tab'");
    expect(drawerSource).toContain('previousFocus?.focus?.()');
  });
});



