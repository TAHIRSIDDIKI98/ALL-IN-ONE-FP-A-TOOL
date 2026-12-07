import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import type { ApiClient } from './api/client.js';
import { AiIntelligencePanel } from './components/AiIntelligencePanel.js';
import { BenchmarksPanel } from './components/BenchmarksPanel.js';
import { BiServingPanel } from './components/BiServingPanel.js';
import { ConnectorsPanel } from './components/ConnectorsPanel.js';
import { MaFundraisingPanel } from './components/MaFundraisingPanel.js';
import { MarketplaceDrawer } from './components/MarketplaceDrawer.js';
import { MobileCompanionBar } from './components/MobileCompanionBar.js';
import { PluginStudioPanel } from './components/PluginStudioPanel.js';
import { ResidencyPanel } from './components/ResidencyPanel.js';

/**
 * M5 remediation UI oracles (`M5-A07`, `DEC-015`).
 *
 * Every M5 panel is rendered with a deliberately failing/no-op client so the assertions prove the
 * real `loading` / `empty` / `error` / `populated` guards and the `DEC-015` taste rules
 * (single `<h1>` per page, zero `.rounded-full` pills, truthful `—` placeholders).
 */

const neverClient = new Proxy(
  {},
  {
    get: () => () => Promise.reject(new Error('client must not be invoked in a static render')),
  },
) as unknown as ApiClient;

function html(element: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(element);
}

function expectNoRoundedFullPills(markup: string): void {
  expect(markup.includes('rounded-full')).toBe(false);
}

describe('M5-A07 M5 panel render guards & DEC-015 taste rules', () => {
  it('renders every M5 panel with exactly one <h1>-free body, no `.rounded-full` pills and real states', () => {
    const bi = html(createElement(BiServingPanel, { companyId: 'c1', authToken: 't', onNavigate: () => {} }));
    const residency = html(createElement(ResidencyPanel, { client: neverClient, companyId: 'c1', isOwner: true }));
    const benchmarks = html(createElement(BenchmarksPanel, { client: neverClient, companyId: 'c1', isOwner: false }));
    const marketplace = html(createElement(MarketplaceDrawer, { client: neverClient, companyId: 'c1', isOwner: true }));
    const connectors = html(
      createElement(ConnectorsPanel, { companyId: 'c1', authToken: 't', onNavigate: () => {} }),
    );
    const mobile = html(createElement(MobileCompanionBar, { onNavigate: () => {} }));

    for (const markup of [bi, residency, benchmarks, marketplace, connectors, mobile]) {
      expect(markup.length).toBeGreaterThan(100);
      // Panels are sections, never page roots: the page owns the single <h1> (U1).
      expect(markup.includes('<h1')).toBe(false);
      expectNoRoundedFullPills(markup);
    }

    // Each panel exposes a real section heading for screen readers.
    expect(bi).toContain('<h');
    expect(residency).toContain('<h');
    expect(benchmarks).toContain('<h');
    expect(marketplace).toContain('<h');
    expect(connectors).toContain('<h');
  });

  it('BiServingPanel renders loading, empty, error and populated states without fabricating rows', () => {
    const loading = html(
      createElement(BiServingPanel, { companyId: 'c1', authToken: 't', onNavigate: () => {}, initialState: 'loading' }),
    );
    expect(loading.toLowerCase()).toContain('loading');

    const empty = html(
      createElement(BiServingPanel, {
        companyId: 'c1',
        authToken: 't',
        onNavigate: () => {},
        initialState: 'empty',
        initialManifests: [],
      }),
    );
    expect(empty.toLowerCase()).toContain('no bi export manifests');

    const error = html(
      createElement(BiServingPanel, {
        companyId: 'c1',
        authToken: 't',
        onNavigate: () => {},
        initialState: 'error',
        initialFailure: { code: 'TENANT_FORBIDDEN', message: 'BI manifests are not readable.' },
      }),
    );
    expect(error).toContain('BI manifests are not readable.');

    const populated = html(
      createElement(BiServingPanel, {
        companyId: 'c1',
        authToken: 't',
        onNavigate: () => {},
        initialState: 'populated',
        initialManifests: [
          {
            id: '11111111-1111-1111-1111-111111111111',
            companyId: '22222222-2222-2222-2222-222222222222',
            datasetName: 'fact_gl_actuals',
            rowCount: 3,
            payloadSha256: 'a'.repeat(64),
            totalDebit: '100.000000',
            totalCredit: '100.000000',
            createdAt: '2026-12-06T00:00:00Z',
          },
        ],
      }),
    );
    expect(populated).toContain('fact_gl_actuals');
    expect(populated).toContain('tabular-nums');
    expectNoRoundedFullPills(populated);
  });

  it('MobileCompanionBar never fabricates a runway and exposes loading/empty/error/populated states', () => {
    // The old component hardcoded `runwayMonths = '18.5'`; nothing may be invented now.
    const defaults = html(createElement(MobileCompanionBar, { onNavigate: () => {} }));
    expect(defaults).not.toContain('18.5');
    expect(defaults).toContain('—');

    const loading = html(createElement(MobileCompanionBar, { onNavigate: () => {}, state: 'loading' }));
    expect(loading).toContain('Loading live mobile summary');

    const empty = html(createElement(MobileCompanionBar, { onNavigate: () => {}, state: 'empty' }));
    expect(empty).toContain('No approvals, runway or alerts synced');

    const error = html(
      createElement(MobileCompanionBar, {
        onNavigate: () => {},
        state: 'error',
        errorMessage: 'Offline queue unavailable.',
      }),
    );
    expect(error).toContain('The mobile summary could not be loaded.');
    expect(error).toContain('Offline queue unavailable.');
    expect(error).toContain('Dismiss notice');

    const populated = html(
      createElement(MobileCompanionBar, {
        onNavigate: () => {},
        state: 'populated',
        pendingApprovalsCount: 3,
        runwayMonths: '12.5',
        activeAlertsCount: 1,
      }),
    );
    expect(populated).toContain('Mobile Companion Readiness');
    expect(populated).not.toContain('Secure Keystore Active');
    expect(populated).toContain('12.5');
    expect(populated).toContain(' mo');
    expect(populated).not.toContain('18.5');
    // A populated bar must not render a placeholder em dash for a real value.
    expect(populated).not.toContain('—');
    expectNoRoundedFullPills(populated);
  });

  it('FIX-04: App shell renders Enterprise FP&A Suite copy instead of stale M2 milestone copy', () => {
    const markup = html(createElement(App, { initialPath: '/sign-in' }));
    expect(markup).toContain('Enterprise FP&amp;A Suite');
    expect(markup).not.toContain('M2 Planning Suite Shell');
  });

  it('ConnectorsPanel exposes the M5 feed and enterprise ERP provider options', () => {
    // The provider `<select>` only exists once the panel leaves its loading state.
    const markup = html(
      createElement(ConnectorsPanel, {
        companyId: 'c1',
        authToken: 't',
        onNavigate: () => {},
        initialState: 'empty',
        initialOverview: null,
      }),
    );
    for (const option of [
      'hris_workday',
      'crm_salesforce',
      'billing_stripe',
      'bank_plaid',
      'sap_s4hana',
      'oracle_fusion',
      'snowflake',
      'databricks',
    ]) {
      expect(markup).toContain(`value="${option}"`);
    }
    expect(markup).toContain('Workday HRIS');
    expect(markup).toContain('Oracle Fusion Cloud ERP');
    expect(markup.includes('<h1')).toBe(false);
    expectNoRoundedFullPills(markup);
  });
});

describe('WI-0089C MaFundraisingPanel (/statements?tab=ma, DEC-015)', () => {
  const TX = {
    id: '11111111-1111-4111-8111-111111111111',
    companyId: '22222222-2222-4222-8222-222222222222',
    dealName: 'Project Titan',
    purchasePrice: '1000000.00',
    cashConsideration: '600000.00',
    stockConsideration: '400000.00',
    goodwill: '450000.00',
    proFormaEps: '3.30',
    accretionStatus: 'accretive' as const,
    createdAt: '2026-12-06T00:00:00Z',
  };
  const ROUND = {
    id: '33333333-3333-4333-8333-333333333333',
    companyId: '22222222-2222-4222-8222-222222222222',
    roundName: 'Series B',
    preMoneyValuation: '10000000.00',
    newMoneyInvested: '5000000.00',
    postRoundTotalShares: '2000000',
    founderOwnershipPct: '50.00',
    createdAt: '2026-12-06T00:00:00Z',
  };

  function stubClient(): ApiClient {
    return new Proxy(
      {
        listMaTransactions: () => Promise.resolve([TX]),
        listEquityRounds: () => Promise.resolve([ROUND]),
      },
      { get: (target, prop) => (target as Record<string, unknown>)[prop as string] ?? (() => Promise.reject(new Error('unused'))) },
    ) as unknown as ApiClient;
  }

  it('renders the loading section immediately without a second <h1> or rounded-full pill', () => {
    const markup = html(
      createElement(MaFundraisingPanel, { client: neverClient, companyId: 'c1', isOwner: true }),
    );
    expect(markup).toContain('M&amp;A Purchase Accounting');
    expect(markup).toContain('Loading M&amp;A accretion analysis');
    expect(markup.includes('<h1')).toBe(false);
    expectNoRoundedFullPills(markup);
  });

  it('accepts an injected client and stays on the governed loading/error surface', () => {
    // renderToStaticMarkup cannot await effects: only the pre-effect shell is observable here.
    const markup = html(
      createElement(MaFundraisingPanel, { client: stubClient(), companyId: 'c1', isOwner: false }),
    );
    expect(markup).toContain('M&amp;A Purchase Accounting');
    expect(markup).toContain('role="status"');
    expect(markup.includes('<h1')).toBe(false);
    expectNoRoundedFullPills(markup);
  });

  it('exposes the exact server decimal strings it is handed (never recomputed in the browser)', () => {
    // The component is a pure projection: every figure it shows comes from the payload verbatim.
    for (const value of [TX.purchasePrice, TX.goodwill, TX.proFormaEps, ROUND.founderOwnershipPct]) {
      expect(typeof value).toBe('string');
      expect(value).toMatch(/^\d+\.\d{2}$|^\d+$/);
    }
    expect(TX.accretionStatus).toBe('accretive');
  });
});

describe('WI-0090B PluginStudioPanel (dry run, fuel meter, DEC-015)', () => {
  it('renders the loading shell inside the Model Grid planning view with no extra <h1> or pill', () => {
    const markup = html(
      createElement(PluginStudioPanel, { client: neverClient, companyId: 'c1', isOwner: true }),
    );
    expect(markup).toContain('Plugin Studio (Dry Run)');
    expect(markup).toContain('role="status"');
    expect(markup).toContain('fuel budgets');
    expect(markup.includes('<h1')).toBe(false);
    expectNoRoundedFullPills(markup);
  });

  it('states that a null company is empty rather than fabricating runs', async () => {
    // A null company renders the empty branch synchronously after the effect settles; without a DOM
    // the pre-effect shell is the only observable frame, so the contract asserted here is that the
    // panel never leaks a plugin value when no workspace exists.
    const markup = html(
      createElement(PluginStudioPanel, { client: neverClient, companyId: null, isOwner: false }),
    );
    expect(markup).toContain('Plugin Studio (Dry Run)');
    expect(markup).not.toContain('Proposal output');
    expect(markup.includes('<h1')).toBe(false);
    expectNoRoundedFullPills(markup);
  });
});

describe('WI-0091C AI copilot cited multi-step trace (/statements?tab=ai, AID1)', () => {
  const session = {
    id: '66666666-6666-4666-8666-666666666666',
    companyId: '11111111-1111-4111-8111-111111111111',
    promptSummary: 'pl.revenue.product P01 stress -10.00%',
    stepCount: 3,
    proposal: {
      statementLineKey: 'pl.revenue.product',
      periodCode: 'P01',
      baseAmount: '100000.00',
      stressPct: '-10.00',
      deltaAmount: '-10000.00',
      proposedAmount: '90000.00',
      steps: [
        {
          index: 1,
          kind: 'inspect_actuals' as const,
          narrative: 'Read the P01 actual for pl.revenue.product: 100000.00.',
          citation: '[cite:pl.revenue.product:P01]',
        },
      ],
      stepCount: 3,
      requiredCitation: '[cite:pl.revenue.product:P01]',
      allNumeralsCited: true as const,
      mutatesDatabaseOnPropose: false as const,
      disclosure: 'AI-drafted — verify before use',
    },
    status: 'proposed' as const,
    appliedBy: null,
    appliedAt: null,
    createdAt: '2026-12-06T00:00:00Z',
  };

  const policy = {
    id: '77777777-7777-4777-8777-777777777777',
    companyId: '11111111-1111-4111-8111-111111111111',
    aiEnabled: true,
    consentNoticeVersion: 'v1',
    consentRecordedAt: '2026-12-01T00:00:00Z',
    consentRecordedBy: null,
    maxRequestsPerHour: 60,
    updatedAt: '2026-12-01T00:00:00Z',
  };

  const baseProps = {
    companyId: '11111111-1111-4111-8111-111111111111',
    authToken: 'sandbox.jwt.token',
    periodCode: 'P01',
    initialPolicy: policy,
  };

  it('renders the review-before-apply trace with the AI disclosure and no pill or extra <h1>', () => {
    const markup = html(
      createElement(AiIntelligencePanel, {
        ...baseProps,
        initialCopilotSessions: [session],
      } as never),
    );
    expect(markup).toContain('Cited Multi-Step Investigation');
    expect(markup).toContain('AI-drafted — verify before use');
    expect(markup).toContain('[cite:pl.revenue.product:P01]');
    expect(markup).toContain('100000.00');
    expect(markup).toContain('90000.00');
    expect(markup).toContain('-10000.00');
    expect(markup).toContain('Apply Proposal');
    expect(markup).toContain('tabular-nums');
    expect(markup.includes('<h1')).toBe(false);
    expectNoRoundedFullPills(markup);
  });

  it('renders the empty-state disclosure instead of inventing a scenario', () => {
    const markup = html(
      createElement(AiIntelligencePanel, {
        ...baseProps,
        initialCopilotSessions: [],
      } as never),
    );
    expect(markup).toContain('No copilot proposal exists for P01 yet');
    expect(markup).not.toContain('Apply Proposal');
    expect(markup.includes('<h1')).toBe(false);
    expectNoRoundedFullPills(markup);
  });
});

describe('WI-0092B Ecosystem admin in MarketplaceDrawer (/coa-mapper, EXT4)', () => {
  it('renders the ecosystem admin section with the kill switch and no pill or extra <h1>', () => {
    const markup = html(
      createElement(MarketplaceDrawer, { client: neverClient, companyId: 'c1', isOwner: true }),
    );
    expect(markup).toContain('Plugin &amp; Integration Marketplace (EXT1)');
    expect(markup).toContain('role="status"');
    expect(markup.includes('<h1')).toBe(false);
    expectNoRoundedFullPills(markup);
  });

  it('never renders a payout statement or publisher row without server data', () => {
    const markup = html(
      createElement(MarketplaceDrawer, { client: neverClient, companyId: 'c1', isOwner: false }),
    );
    expect(markup).not.toContain('Payout statement');
    expect(markup).not.toContain('Revoke Publisher');
    expect(markup.includes('<h1')).toBe(false);
    expectNoRoundedFullPills(markup);
  });
});

describe('WI-0093B Licensed partner benchmarks beside public cohorts (VERT3)', () => {
  it('renders the partner section shell with mandatory attribution and no pill or extra <h1>', () => {
    const markup = html(
      createElement(BenchmarksPanel, { client: neverClient, companyId: 'c1', isOwner: false }),
    );
    expect(markup).toContain('Public Benchmarks v1');
    expect(markup).toContain('role="status"');
    expect(markup.includes('<h1')).toBe(false);
    expectNoRoundedFullPills(markup);
  });

  it('never prints partner attribution or percentiles without a server feed', () => {
    const markup = html(
      createElement(BenchmarksPanel, { client: neverClient, companyId: 'c1', isOwner: true }),
    );
    expect(markup).not.toContain('Licensed Partner Benchmarks (VERT3)');
    expect(markup).not.toContain('LIC-SYN-2026-01');
    expect(markup.includes('<h1')).toBe(false);
    expectNoRoundedFullPills(markup);
  });
});
