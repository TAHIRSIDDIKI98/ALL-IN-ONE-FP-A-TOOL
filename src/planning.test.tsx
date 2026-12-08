import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type {
  DriverPlanCommitResponse,
  DriverPlanPreviewResponse,
  RollingForecastResponse,
  ScenarioComparisonResponse,
  ScenarioSummary,
} from '../shared/planning.js';
import type { WorkflowOverviewResponse } from '../shared/workflow.js';
import type { WorkforcePreviewResponse, WorkforceWorkspaceResponse } from '../shared/workforce.js';
import type { FluxAnalysisResponse, PvmBridgeResponse } from '../shared/variance.js';
import type { DashboardSummaryResponse } from '../shared/dashboards.js';
import type { SaasWorkspaceResponse } from '../shared/saas.js';
import type { ProfitabilityReport, ProfitabilityWorkspaceResponse } from '../shared/profitability.js';
import type { LrpWorkspaceResponse } from '../shared/lrp.js';
import type { StatementLineLineageGraph } from '../shared/lineage.js';
import {
  buildExcelOfficeManifestXml,
  buildGoogleAppsScriptAdapter,
  type SpreadsheetPullResponse,
} from '../shared/spreadsheets.js';
import type {
  AccountDrilldownPayload,
  ChartAccountPayload,
  TrialBalancePayload,
} from './api/client.js';
import { SpreadsheetAddinPanel } from './components/SpreadsheetAddinPanel.js';
import { MonteCarloPanel } from './components/MonteCarloPanel.js';
import type { PersistedSimulationRun } from '../shared/montecarlo.js';
import { DashboardsPanel } from './components/DashboardsPanel.js';
import { LongRangePlanPanel } from './components/LongRangePlanPanel.js';
import { ProfitabilityPanel } from './components/ProfitabilityPanel.js';
import { CloseManagementPanel } from './components/CloseManagementPanel.js';
import { ExceptionsInboxPanel } from './components/ExceptionsInboxPanel.js';
import { ConsolidationPanel } from './components/ConsolidationPanel.js';
import { AiIntelligencePanel } from './components/AiIntelligencePanel.js';
import { CapexPanel } from './components/CapexPanel.js';
import { TreasuryPanel } from './components/TreasuryPanel.js';
import {
  resolveOfflineMutationGuard,
  resolveOptimisticConflictRollback,
} from './state/offlineGuard.js';
import { SalesPlanningPanel } from './components/SalesPlanningPanel.js';
import StatementsPage from './pages/StatementsPage.js';
import { FluxPvmPanel } from './components/FluxPvmPanel.js';
import {
  DriverAuthoringPanel,
  DriverPlanPreviewTable,
  RollingForecastTable,
  ScenarioComparisonTable,
  ScenarioInventory,
  WorkflowPanel,
} from './components/PlanningWorkspace.js';
import { WorkforcePanel } from './components/WorkforcePanel.js';
import ModelGridPage, { ActualsGrid, SensitivitySlidersPanel } from './pages/ModelGridPage.js';
import polishOracle from '../fixtures/oracles/wave12/fpa_polish_oracle.json' with { type: 'json' };
import {
  availableTaskActions,
  buildCommentRequestPayload,
  buildDriverDefinitions,
  buildPvmBridgeItemsPayload,
  buildWorkforcePositionsPayload,
  createEmptyDriverRow,
  createEmptyPvmItemDraft,
  createInitialCommentDraft,
  createInitialDriverPlanDraft,
  createInitialWorkforceDraft,
  periodCodes,
  resolvePlanningDefaults,
  unreadNotificationCount,
  workforceDraftFromRecords,
  type DriverPlanDraft,
} from './state/planningView.js';

const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
const noop = (): void => {};

const forecast: RollingForecastResponse = {
  companyId: COMPANY_ID,
  fiscalYear: 2026,
  scenarioName: 'Forecast FY2026',
  planVersionNo: 3,
  cutoffPeriod: 'P02',
  periods: ['P01', 'P02', 'P03'],
  actualPeriods: ['P01', 'P02'],
  forecastPeriods: ['P03'],
  rows: [
    {
      accountCode: '4000',
      cells: [
        { periodCode: 'P01', basis: 'actual', amount: '1000.00' },
        { periodCode: 'P02', basis: 'actual', amount: null },
        { periodCode: 'P03', basis: 'forecast', amount: '500.00' },
      ],
      actualSubtotal: '1000.00',
      forecastSubtotal: '500.00',
      fullHorizonTotal: '1500.00',
      missingCellCount: 1,
    },
    {
      accountCode: '5000',
      cells: [
        { periodCode: 'P01', basis: 'actual', amount: null },
        { periodCode: 'P02', basis: 'actual', amount: null },
        { periodCode: 'P03', basis: 'forecast', amount: null },
      ],
      actualSubtotal: '0.00',
      forecastSubtotal: '0.00',
      fullHorizonTotal: '0.00',
      missingCellCount: 3,
    },
  ],
  totalActual: '1000.00',
  totalForecast: '500.00',
  totalFullHorizon: '1500.00',
  totalMissingCells: 4,
};

const comparison: ScenarioComparisonResponse = {
  companyId: COMPANY_ID,
  fiscalYear: 2026,
  baseScenarioName: 'Budget FY2026',
  targetScenarioName: 'Forecast FY2026',
  rows: [
    {
      accountCode: '4000',
      baseTotal: '1000.00',
      targetTotal: '1125.00',
      deltaAmount: '125.00',
      deltaPct: '12.50%',
      deltaPctStatus: 'computed',
    },
    {
      accountCode: '5000',
      baseTotal: '0.00',
      targetTotal: '0.00',
      deltaAmount: '0.00',
      deltaPct: '0.00%',
      deltaPctStatus: 'zero',
    },
    {
      accountCode: '6000',
      baseTotal: '0.00',
      targetTotal: '40.00',
      deltaAmount: '40.00',
      deltaPct: 'n/m',
      deltaPctStatus: 'nm',
    },
    {
      accountCode: '7000',
      baseTotal: null,
      targetTotal: '90.00',
      deltaAmount: null,
      deltaPct: null,
      deltaPctStatus: 'null',
    },
    {
      accountCode: '8000',
      baseTotal: '70.00',
      targetTotal: null,
      deltaAmount: null,
      deltaPct: null,
      deltaPctStatus: 'null',
    },
  ],
  totalBase: '1070.00',
  totalTarget: '1255.00',
  totalDelta: '185.00',
};

const scenarios: readonly ScenarioSummary[] = [
  {
    scenarioId: '22222222-2222-4222-8222-222222222222',
    name: 'Budget FY2026',
    kind: 'budget',
    currentVersionNo: 2,
    currentVersionLabel: 'FY2026 Budget v2',
  },
  {
    scenarioId: '33333333-3333-4333-8333-333333333333',
    name: 'Forecast FY2026',
    kind: 'forecast',
    currentVersionNo: null,
    currentVersionLabel: null,
  },
];

describe('M2 planning views inside the Model Grid (WI-0032)', () => {
  it('renders the rolling forecast exactly as the server issued it, tagging every period basis', () => {
    const html = renderToStaticMarkup(
      createElement(RollingForecastTable, { report: forecast, currency: 'USD' }),
    );

    for (const row of forecast.rows) {
      expect(html).toContain(row.accountCode);
      expect(html).toContain(row.actualSubtotal);
      expect(html).toContain(row.forecastSubtotal);
      expect(html).toContain(row.fullHorizonTotal);
      for (const cell of row.cells) {
        if (cell.amount !== null) expect(html).toContain(cell.amount);
      }
    }

    expect(html).toContain('1000.00');
    expect(html).toContain('500.00');
    expect(html).toContain('1500.00');
    expect(html).toContain('current plan version v3');
    expect(html).toContain('Actual basis: P01, P02');
    expect(html).toContain('Forecast basis: P03');
    expect(html).toContain('cutoff P02');
    expect(html).toContain('4 horizon cell(s) carry no value');
  });

  it('never substitutes zero for an absent actual or plan cell', () => {
    const html = renderToStaticMarkup(
      createElement(RollingForecastTable, { report: forecast, currency: 'USD' }),
    );

    expect(html).toContain('not posted');
    expect(html).toContain('not planned');
    expect(html).not.toContain('—%');
    expect(html).not.toContain('(0%)');
    // Row 5000 has no amounts at all: three cells not planned, and the row says so explicitly.
    expect(html).toContain('Cells not planned');
    expect(html).toContain('>3</td>');
    expect(html).toContain('4 horizon cell(s) carry no value');
  });

  it('states plainly when a scenario has no current plan version instead of showing planned zeros', () => {
    const html = renderToStaticMarkup(
      createElement(RollingForecastTable, {
        report: { ...forecast, planVersionNo: null },
        currency: 'USD',
      }),
    );

    expect(html).toContain('no current plan version for this scenario');
    expect(html).toContain('This scenario has no current plan version');
    expect(html).toContain('No planned amount was inferred');
  });

  it('applies the zero-base comparison rules from the server status, including n/m and not planned', () => {
    const html = renderToStaticMarkup(
      createElement(ScenarioComparisonTable, { report: comparison, currency: 'USD' }),
    );

    expect(html).toContain('12.50%');
    expect(html).toContain('0.00%');
    expect(html).toContain('n/m');
    expect(html).toContain('125.00');
    expect(html).toContain('40.00');
    expect(html).toContain('not planned in base');
    expect(html).toContain('not planned in target');
    expect(html).toContain('both scenarios');
    expect(html).toContain('Base &quot;Budget FY2026&quot; vs target &quot;Forecast FY2026&quot;');
    expect(html).not.toContain('—%');
  });

  it('lists scenarios with their real current plan version and marks the forecast selection', () => {
    const html = renderToStaticMarkup(
      createElement(ScenarioInventory, {
        scenarios,
        selectedScenario: 'Forecast FY2026',
        onSelect: noop,
      }),
    );

    expect(html).toContain('Budget FY2026');
    expect(html).toContain('v2 · FY2026 Budget v2');
    expect(html).toContain('no current version');
    expect(html).toContain('Selected for forecast');
    expect(html).toContain('Use for forecast');
    expect(html).toContain('Kind');
    expect(html).toContain('Current plan version');
  });

  it('opens on a forecast scenario, keeps only selections that still exist, and never invents one', () => {
    const fresh = resolvePlanningDefaults(scenarios, {
      selectedScenario: null,
      baseScenario: null,
      targetScenario: null,
    });
    expect(fresh).toEqual({
      selectedScenario: 'Forecast FY2026',
      baseScenario: 'Budget FY2026',
      targetScenario: 'Forecast FY2026',
    });

    const kept = resolvePlanningDefaults(scenarios, {
      selectedScenario: 'Budget FY2026',
      baseScenario: 'Forecast FY2026',
      targetScenario: 'Budget FY2026',
    });
    expect(kept.selectedScenario).toBe('Budget FY2026');
    expect(kept.baseScenario).toBe('Forecast FY2026');
    expect(kept.targetScenario).toBe('Budget FY2026');

    const vanished = resolvePlanningDefaults(scenarios, {
      selectedScenario: 'Scenario that no longer exists',
      baseScenario: 'Scenario that no longer exists',
      targetScenario: 'Scenario that no longer exists',
    });
    expect(vanished.selectedScenario).toBe('Forecast FY2026');
    expect(vanished.baseScenario).toBe('Budget FY2026');

    const single = resolvePlanningDefaults([scenarios[0]!], fresh);
    expect(single.selectedScenario).toBe('Budget FY2026');
    expect(single.targetScenario).toBeNull();

    const none = resolvePlanningDefaults([], fresh);
    expect(none).toEqual({ selectedScenario: null, baseScenario: null, targetScenario: null });
  });

  it('derives the horizon codes from the fiscal calendar, never a guess', () => {
    expect(periodCodes(12)).toEqual([
      'P01',
      'P02',
      'P03',
      'P04',
      'P05',
      'P06',
      'P07',
      'P08',
      'P09',
      'P10',
      'P11',
      'P12',
    ]);
    expect(periodCodes(13).at(-1)).toBe('P13');
    expect(periodCodes(0)).toEqual(['P01']);
  });

  it('keeps exactly one h1 and both views on the Model Grid, with planning states honest', () => {
    const actuals = renderToStaticMarkup(
      createElement(ModelGridPage, { onNavigate: noop, forcedState: 'empty' }),
    );
    expect((actuals.match(/<h1/g) ?? []).length).toBe(1);
    expect(actuals).toContain('Model Grid');
    expect(actuals).toContain('role="tablist"');
    expect(actuals).toContain('Sign in and create a company workspace before reading the trial balance');

    const planningEmpty = renderToStaticMarkup(
      createElement(ModelGridPage, {
        onNavigate: noop,
        forcedState: 'empty',
        initialView: 'planning',
      }),
    );
    expect((planningEmpty.match(/<h1/g) ?? []).length).toBe(1);
    expect(planningEmpty).toContain('aria-label="Planning view"');
    expect(planningEmpty).toContain('No planning scenario exists for this company yet');
    expect(planningEmpty).toContain('<button');

    const planningLoading = renderToStaticMarkup(
      createElement(ModelGridPage, {
        onNavigate: noop,
        forcedState: 'loading',
        initialView: 'planning',
      }),
    );
    expect(planningLoading).toContain('role="status"');
    expect(planningLoading).toContain('aria-busy="true"');

    const planningError = renderToStaticMarkup(
      createElement(ModelGridPage, {
        onNavigate: noop,
        forcedState: 'error',
        initialView: 'planning',
      }),
    );
    expect(planningError).toContain('role="alert"');
    expect(planningError).toContain('Retry failed action');
    expect(planningError).toContain('PLANNING_UNAVAILABLE');
  });
});

const sampleChartAccounts: readonly ChartAccountPayload[] = [
  {
    code: '4000',
    name: 'Subscription Revenue',
    type: 'revenue',
    normalSide: 'credit',
    isContra: false,
    isPostable: true,
    statementLineKey: 'pl.revenue.service',
    parentCode: null,
    active: true,
    version: 1,
  },
  {
    code: '5000',
    name: 'Direct Hosting',
    type: 'expense',
    normalSide: 'debit',
    isContra: false,
    isPostable: true,
    statementLineKey: 'pl.cogs.direct',
    parentCode: null,
    active: true,
    version: 1,
  },
  {
    code: '4999',
    name: 'Summary Header',
    type: 'revenue',
    normalSide: 'credit',
    isContra: false,
    isPostable: false,
    statementLineKey: 'pl.revenue.service',
    parentCode: null,
    active: true,
    version: 1,
  },
  {
    code: '9000',
    name: 'Retired Account',
    type: 'expense',
    normalSide: 'debit',
    isContra: false,
    isPostable: true,
    statementLineKey: 'pl.opex.ga',
    parentCode: null,
    active: false,
    version: 1,
  },
];

const samplePreview: DriverPlanPreviewResponse = {
  fiscalYear: 2026,
  currencyScale: 2,
  periods: ['P01', 'P02', 'P03'],
  lines: [
    {
      accountCode: '4000',
      periodCode: 'P01',
      amount: '1000.00',
      source: 'driver',
      driverKey: 'rev_growth',
      assumptionLabel: 'Core revenue assumption',
    },
    {
      accountCode: '4000',
      periodCode: 'P02',
      amount: '1250.00',
      source: 'override',
      driverKey: 'rev_growth',
      assumptionLabel: 'Core revenue assumption',
    },
    {
      accountCode: '5000',
      periodCode: 'P01',
      amount: '300.00',
      source: 'driver',
      driverKey: 'cogs_ratio',
      assumptionLabel: 'Hosting ratio assumption',
    },
  ],
  totalsByAccount: { '4000': '2250.00', '5000': '300.00' },
  totalsByPeriod: { P01: '1300.00', P02: '1250.00', P03: '0.00' },
  grandTotal: '2550.00',
};

const sampleCommit: DriverPlanCommitResponse = {
  scenarioId: '44444444-4444-4444-8444-444444444444',
  scenarioName: 'Q2 Rolling Forecast',
  scenarioKind: 'forecast',
  planVersionId: '55555555-5555-4555-8555-555555555555',
  versionNo: 2,
  lineCount: 36,
  grandTotal: '14400.00',
  totalsByAccount: { '4000': '14400.00' },
};

describe('M2 driver-plan authoring inside the Model Grid (WI-0033)', () => {
  it('builds typed wire definitions for all four driver kinds and enforces preview vs commit rules', () => {
    const draft: DriverPlanDraft = {
      scenarioName: '  ',
      scenarioKind: 'forecast',
      drivers: [
        {
          ...createEmptyDriverRow('d1', '4000'),
          kind: 'fixed',
          driverKey: 'sub_base',
          assumptionLabel: 'Flat monthly baseline',
          amount: '1000.00',
          overrides: [{ id: 'ov1', periodCode: 'P02', amount: '1250.00' }],
        },
        {
          ...createEmptyDriverRow('d2', '4100'),
          kind: 'growth_rate',
          driverKey: 'exp_rev',
          assumptionLabel: 'Expansion growth',
          baseAmount: '500.00',
          ratePerPeriod: '0.10',
        },
        {
          ...createEmptyDriverRow('d3', '5000'),
          kind: 'percent_of_account',
          driverKey: 'cogs_share',
          assumptionLabel: 'Direct share of 4000',
          sourceAccountCode: '4000',
          ratio: '0.30',
        },
        {
          ...createEmptyDriverRow('d4', '4200'),
          kind: 'price_times_volume',
          driverKey: 'seats_pv',
          assumptionLabel: 'Seats x unit price',
          unitPrice: '50.00',
          volume: '10',
          unitPriceByPeriod: { P02: '60.00' },
          volumeByPeriod: { P03: '15' },
        },
      ],
    };

    const previewBuilt = buildDriverDefinitions(draft, ['P01', 'P02', 'P03'], {
      requireScenarioName: false,
    });
    expect(previewBuilt.ok).toBe(true);
    if (previewBuilt.ok) {
      expect(previewBuilt.drivers).toHaveLength(4);
      expect(previewBuilt.drivers[0]).toEqual({
        kind: 'fixed',
        driverKey: 'sub_base',
        accountCode: '4000',
        assumptionLabel: 'Flat monthly baseline',
        amount: '1000.00',
        periodOverrides: { P02: '1250.00' },
      });
      expect(previewBuilt.drivers[3]).toEqual({
        kind: 'price_times_volume',
        driverKey: 'seats_pv',
        accountCode: '4200',
        assumptionLabel: 'Seats x unit price',
        unitPriceByPeriod: { P01: '50.00', P02: '60.00', P03: '50.00' },
        volumeByPeriod: { P01: '10', P02: '10', P03: '15' },
      });
    }

    const commitMissingName = buildDriverDefinitions(draft, ['P01', 'P02', 'P03'], {
      requireScenarioName: true,
    });
    expect(commitMissingName.ok).toBe(false);
    if (!commitMissingName.ok) {
      expect(commitMissingName.issues[0]).toContain('SCENARIO_NAME_REQUIRED');
    }
  });

  it('rejects non-canonical decimals, duplicate period overrides, and empty driver lists without calling the API', () => {
    const badDraft: DriverPlanDraft = {
      scenarioName: 'Bad Plan',
      scenarioKind: 'budget',
      drivers: [
        {
          ...createEmptyDriverRow('d1', '4000'),
          kind: 'fixed',
          driverKey: 'rev',
          assumptionLabel: 'Bad decimals',
          amount: '1,000.00',
          overrides: [
            { id: 'ov1', periodCode: 'P01', amount: '500.00' },
            { id: 'ov2', periodCode: 'P01', amount: '600.00' },
          ],
        },
      ],
    };

    const badResult = buildDriverDefinitions(badDraft, ['P01', 'P02'], { requireScenarioName: true });
    expect(badResult.ok).toBe(false);
    if (!badResult.ok) {
      expect(badResult.issues.some((msg) => msg.includes('duplicate override for period P01'))).toBe(true);
      expect(badResult.issues.some((msg) => msg.includes('canonical decimal string'))).toBe(true);
    }

    const emptyDrivers = buildDriverDefinitions(
      { scenarioName: 'Empty', scenarioKind: 'forecast', drivers: [] },
      ['P01'],
      { requireScenarioName: true },
    );
    expect(emptyDrivers.ok).toBe(false);
    if (!emptyDrivers.ok) {
      expect(emptyDrivers.issues[0]).toContain('NO_DRIVERS');
    }
  });

  it('renders DriverPlanPreviewTable strictly from server strings with totals and source tags', () => {
    const html = renderToStaticMarkup(
      createElement(DriverPlanPreviewTable, { report: samplePreview, currency: 'USD' }),
    );

    expect(html).toContain('Driver plan preview');
    expect(html).toContain('grand total 2550.00 USD');
    expect(html).toContain('2250.00');
    expect(html).toContain('1250.00');
    expect(html).toContain('override');
    expect(html).toContain('rev_growth');
    expect(html).toContain('Core revenue assumption');
  });

  it('renders real chart options, empty-chart CoA banner, busy/error/commit states, and all 4 driver kinds cleanly', () => {
    const multiKindDraft: DriverPlanDraft = {
      scenarioName: 'Q2 Rolling Forecast',
      scenarioKind: 'forecast',
      drivers: [
        { ...createEmptyDriverRow('d1', '4000'), kind: 'fixed', driverKey: 'k1' },
        { ...createEmptyDriverRow('d2', '4000'), kind: 'growth_rate', driverKey: 'k2' },
        { ...createEmptyDriverRow('d3', '5000'), kind: 'percent_of_account', driverKey: 'k3' },
        { ...createEmptyDriverRow('d4', '4000'), kind: 'price_times_volume', driverKey: 'k4' },
      ],
    };

    const populatedHtml = renderToStaticMarkup(
      createElement(DriverAuthoringPanel, {
        fiscalYear: 2026,
        periods: ['P01', 'P02', 'P03'],
        currency: 'USD',
        accounts: sampleChartAccounts,
        chartState: 'idle',
        chartFailure: null,
        onRetryChart: noop,
        onOpenCoaMapper: noop,
        draft: multiKindDraft,
        onChangeDraft: noop,
        previewResult: samplePreview,
        commitResult: sampleCommit,
        actionBusy: null,
        actionFailure: null,
        onPreview: noop,
        onCommit: noop,
        onRetryAction: noop,
      }),
    );

    expect(populatedHtml).toContain('4000 — Subscription Revenue');
    expect(populatedHtml).toContain('5000 — Direct Hosting');
    expect(populatedHtml).not.toContain('4999 — Summary Header');
    expect(populatedHtml).not.toContain('9000 — Retired Account');
    expect(populatedHtml).toContain('Growth rate per period (decimal ratio)');
    expect(populatedHtml).toContain('Ratio of source account (decimal)');
    expect(populatedHtml).toContain('Default unit price (USD)');
    expect(populatedHtml).toContain('Committed scenario &quot;Q2 Rolling Forecast&quot; (forecast) as plan version v2');
    expect(populatedHtml).toContain('grand total 14400.00 USD');
    expect(populatedHtml).not.toContain('—%');
    expect(populatedHtml).not.toContain('(0%)');
    expect(populatedHtml).not.toContain('<h1');

    const emptyChartHtml = renderToStaticMarkup(
      createElement(DriverAuthoringPanel, {
        fiscalYear: 2026,
        periods: ['P01', 'P02'],
        currency: 'USD',
        accounts: [],
        chartState: 'idle',
        chartFailure: null,
        onRetryChart: noop,
        onOpenCoaMapper: noop,
        draft: createInitialDriverPlanDraft(''),
        onChangeDraft: noop,
        previewResult: null,
        commitResult: null,
        actionBusy: null,
        actionFailure: {
          code: 'VALIDATION_FAILED',
          message: 'Driver plan validation failed; nothing was written.',
          issues: ['CYCLE_DETECTED:4000->5000'],
          action: 'commit',
        },
        onPreview: noop,
        onCommit: noop,
        onRetryAction: noop,
      }),
    );

    expect(emptyChartHtml).toContain('Open CoA Mapper');
    expect(emptyChartHtml).toContain('role="alert"');
    expect(emptyChartHtml).toContain('VALIDATION_FAILED');
    expect(emptyChartHtml).toContain('CYCLE_DETECTED:4000-&gt;5000');
    expect(emptyChartHtml).toContain('Retry failed action');

    const busyHtml = renderToStaticMarkup(
      createElement(DriverAuthoringPanel, {
        fiscalYear: 2026,
        periods: ['P01', 'P02'],
        currency: 'USD',
        accounts: sampleChartAccounts,
        chartState: 'loading',
        chartFailure: null,
        onRetryChart: noop,
        onOpenCoaMapper: noop,
        draft: createInitialDriverPlanDraft('4000'),
        onChangeDraft: noop,
        previewResult: null,
        commitResult: null,
        actionBusy: 'commit',
        actionFailure: null,
        onPreview: noop,
        onCommit: noop,
        onRetryAction: noop,
      }),
    );

    expect(busyHtml).toContain('Loading chart of accounts for driver target selection');
    expect(busyHtml).toContain('Validating accounts and committing versioned plan lines');
  });
});

const sampleWorkflow: WorkflowOverviewResponse = {
  companyId: COMPANY_ID,
  actorRole: 'owner',
  members: [
    {
      userId: '66666666-6666-4666-8666-666666666666',
      email: 'owner@onefpa.test',
      displayName: 'Owner',
      role: 'owner',
    },
    {
      userId: '77777777-7777-4777-8777-777777777777',
      email: 'reviewer@onefpa.test',
      displayName: 'Reviewer',
      role: 'reviewer',
    },
  ],
  planVersions: [
    {
      planVersionId: '55555555-5555-4555-8555-555555555555',
      scenarioId: '44444444-4444-4444-8444-444444444444',
      scenarioName: 'Q2 Rolling Forecast',
      scenarioKind: 'forecast',
      versionNo: 2,
      label: 'Q2 Rolling Forecast v2',
      isCurrent: true,
      lockedAt: null,
    },
  ],
  tasks: [
    {
      id: '88888888-8888-4888-8888-888888888888',
      companyId: COMPANY_ID,
      scenarioId: '44444444-4444-4444-8444-444444444444',
      scenarioName: 'Q2 Rolling Forecast',
      planVersionId: '55555555-5555-4555-8555-555555555555',
      versionNo: 2,
      versionLabel: 'Q2 Rolling Forecast v2',
      title: 'Review Q2 Rolling Forecast',
      status: 'submitted',
      version: 2,
      createdBy: '66666666-6666-4666-8666-666666666666',
      createdByName: 'Owner',
      assigneeId: '77777777-7777-4777-8777-777777777777',
      assigneeName: 'Reviewer',
      submittedBy: '66666666-6666-4666-8666-666666666666',
      submittedAt: '2026-11-25T12:00:00.000Z',
      decidedBy: null,
      decidedByName: null,
      decidedAt: null,
      decisionReason: null,
      createdAt: '2026-11-25T11:55:00.000Z',
      updatedAt: '2026-11-25T12:00:00.000Z',
    },
  ],
  comments: [
    {
      id: '99999999-9999-4999-8999-999999999999',
      companyId: COMPANY_ID,
      planVersionId: '55555555-5555-4555-8555-555555555555',
      versionNo: 2,
      scenarioName: 'Q2 Rolling Forecast',
      anchorKind: 'cell',
      anchorKey: 'cell:4000:P01',
      accountCode: '4000',
      periodCode: 'P01',
      statementLineKey: null,
      authorId: '66666666-6666-4666-8666-666666666666',
      authorName: 'Owner',
      authorEmail: 'owner@onefpa.test',
      body: 'Verify seasonality with @reviewer@onefpa.test',
      mentionedUserIds: ['77777777-7777-4777-8777-777777777777'],
      createdAt: '2026-11-25T12:00:00.000Z',
    },
  ],
  notifications: [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      companyId: COMPANY_ID,
      recipientId: '66666666-6666-4666-8666-666666666666',
      jobId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      eventKind: 'mention',
      planVersionId: '55555555-5555-4555-8555-555555555555',
      taskId: null,
      commentId: '99999999-9999-4999-8999-999999999999',
      title: 'Mentioned on cell:4000:P01',
      body: 'Verify seasonality with @reviewer@onefpa.test',
      readAt: null,
      createdAt: '2026-11-25T12:00:00.000Z',
    },
  ],
};

describe('M2 collaboration & workflow view inside the Model Grid (WI-0034)', () => {
  it('enforces pure comment payload validation and role-based approval action rules', () => {
    const emptyDraft = createInitialCommentDraft('', '', '');
    const invalid = buildCommentRequestPayload(emptyDraft);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.issues.some((i) => i.includes('PLAN_VERSION_REQUIRED'))).toBe(true);
      expect(invalid.issues.some((i) => i.includes('COMMENT_BODY_REQUIRED'))).toBe(true);
    }

    const cellBuilt = buildCommentRequestPayload({
      planVersionId: '55555555-5555-4555-8555-555555555555',
      anchorKind: 'cell',
      accountCode: '4000',
      periodCode: 'P01',
      statementLineKey: '',
      body: 'Check @reviewer@onefpa.test',
    });
    expect(cellBuilt.ok).toBe(true);
    if (cellBuilt.ok) {
      expect(cellBuilt.payload.anchor).toEqual({
        kind: 'cell',
        accountCode: '4000',
        periodCode: 'P01',
      });
    }

    expect(availableTaskActions('editor', 'draft')).toEqual(['submit']);
    expect(availableTaskActions('editor', 'submitted')).toEqual([]);
    expect(availableTaskActions('reviewer', 'submitted')).toEqual(['approve', 'reject']);
    expect(availableTaskActions('viewer', 'submitted')).toEqual([]);
    expect(availableTaskActions('owner', 'approved')).toEqual([]);
    expect(unreadNotificationCount(sampleWorkflow.notifications)).toBe(1);
  });

  it('renders WorkflowPanel across loading, error, populated owner, and read-only viewer states without adding h1s', () => {
    const populatedHtml = renderToStaticMarkup(
      createElement(WorkflowPanel, {
        workflow: sampleWorkflow,
        workflowState: 'idle',
        workflowFailure: null,
        onRetryLoad: noop,
        actionBusy: null,
        actionFailure: null,
        actionNotice: 'Approved version v2.',
        accounts: sampleChartAccounts,
        periods: ['P01', 'P02', 'P03'],
        onCreateTask: noop,
        onTransitionTask: noop,
        onCreateComment: noop,
        onMarkNotificationRead: noop,
        onAddMember: noop,
      }),
    );

    expect(populatedHtml).toContain('Collaboration, approvals &amp; inbox');
    expect(populatedHtml).toContain('Review Q2 Rolling Forecast');
    expect(populatedHtml).toContain('cell:4000:P01');
    expect(populatedHtml).toContain('Mentioned on cell:4000:P01');
    expect(populatedHtml).toContain('1 unread notification(s)');
    expect(populatedHtml).toContain('Approve &amp; lock');
    expect(populatedHtml).toContain('Mark read');
    expect(populatedHtml).toContain('Add member');
    expect(populatedHtml).not.toContain('<h1');

    const viewerHtml = renderToStaticMarkup(
      createElement(WorkflowPanel, {
        workflow: { ...sampleWorkflow, actorRole: 'viewer' },
        workflowState: 'idle',
        workflowFailure: null,
        onRetryLoad: noop,
        actionBusy: null,
        actionFailure: null,
        actionNotice: null,
        accounts: sampleChartAccounts,
        periods: ['P01', 'P02', 'P03'],
        onCreateTask: noop,
        onTransitionTask: noop,
        onCreateComment: noop,
        onMarkNotificationRead: noop,
        onAddMember: noop,
      }),
    );
    expect(viewerHtml).toContain('No actions available');
    expect(viewerHtml).not.toContain('Post anchored comment');
    expect(viewerHtml).not.toContain('Add member');

    const loadingHtml = renderToStaticMarkup(
      createElement(WorkflowPanel, {
        workflow: null,
        workflowState: 'loading',
        workflowFailure: null,
        onRetryLoad: noop,
        actionBusy: null,
        actionFailure: null,
        actionNotice: null,
        accounts: [],
        periods: ['P01'],
        onCreateTask: noop,
        onTransitionTask: noop,
        onCreateComment: noop,
        onMarkNotificationRead: noop,
        onAddMember: noop,
      }),
    );
    expect(loadingHtml).toContain('role="status"');
    expect(loadingHtml).toContain('aria-busy="true"');

    const errorHtml = renderToStaticMarkup(
      createElement(WorkflowPanel, {
        workflow: null,
        workflowState: 'error',
        workflowFailure: { code: 'TENANT_FORBIDDEN', message: 'Forbidden' },
        onRetryLoad: noop,
        actionBusy: null,
        actionFailure: null,
        actionNotice: null,
        accounts: [],
        periods: ['P01'],
        onCreateTask: noop,
        onTransitionTask: noop,
        onCreateComment: noop,
        onMarkNotificationRead: noop,
        onAddMember: noop,
      }),
    );
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain('TENANT_FORBIDDEN');
    expect(errorHtml).toContain('Retry failed action');
  });
});

const sampleWorkforceWorkspace: WorkforceWorkspaceResponse = {
  companyId: COMPANY_ID,
  fiscalYear: 2026,
  currency: 'USD',
  currencyScale: 2,
  actorRole: 'owner',
  moduleSpec: {
    moduleKey: 'workforce',
    moduleName: 'Workforce & Headcount Compensation',
    version: '2.0.0',
    dimensions: ['department', 'position', 'account'],
    driverKinds: ['fixed'],
    recommendedStatementLineKeys: ['pl.opex.payroll', 'pl.cogs.direct'],
    inputColumns: [],
    reportPackSections: ['headcount_fte', 'compensation_breakdown'],
  },
  periods: ['P01', 'P02', 'P03'],
  accounts: [
    { code: '5100', name: 'Direct Engineering Payroll', type: 'expense' },
    { code: '6100', name: 'OpEx Payroll & Benefits', type: 'expense' },
  ],
  positions: [
    {
      id: '77777777-7777-4777-8777-777777777777',
      positionCode: 'ENG-001',
      title: 'Senior Platform Engineer',
      departmentName: 'Engineering',
      accountCode: '5100',
      accountName: 'Direct Engineering Payroll',
      startPeriodCode: 'P01',
      endPeriodCode: null,
      fte: '1.00',
      annualSalary: '120000.00',
      burdenRate: '0.20',
      bonusRate: '0.10',
      rampFirstPeriodPct: '1.00',
      meritPeriodCode: null,
      meritIncreasePct: '0.00',
      status: 'active',
      createdAt: '2026-11-25T12:00:00.000Z',
      updatedAt: '2026-11-25T12:00:00.000Z',
    },
  ],
};

const sampleWorkforcePreview: WorkforcePreviewResponse = {
  companyId: COMPANY_ID,
  fiscalYear: 2026,
  currency: 'USD',
  currencyScale: 2,
  periods: ['P01', 'P02', 'P03'],
  positionPeriodRows: [],
  positionSummaries: [
    {
      positionCode: 'ENG-001',
      title: 'Senior Platform Engineer',
      departmentName: 'Engineering',
      accountCode: '5100',
      status: 'active',
      fteMonths: '3.00',
      totalBasePay: '30000.00',
      totalBenefits: '6000.00',
      totalBonus: '3000.00',
      totalCost: '39000.00',
    },
  ],
  departmentSummaries: [{ departmentName: 'Engineering', fteMonths: '3.00', totalCost: '39000.00' }],
  fteByPeriod: { P01: '1.00', P02: '1.00', P03: '1.00' },
  costByPeriod: { P01: '13000.00', P02: '13000.00', P03: '13000.00' },
  grandTotalFteMonths: '3.00',
  grandTotalCost: '39000.00',
  compiledDrivers: [],
  driverPlan: {
    fiscalYear: 2026,
    currencyScale: 2,
    periods: ['P01', 'P02', 'P03'],
    lines: [],
    totalsByAccount: { '5100': '39000.00' },
    totalsByPeriod: { P01: '13000.00', P02: '13000.00', P03: '13000.00' },
    grandTotal: '39000.00',
  },
};

describe('M2 Workforce module view inside Model Grid (WI-0035)', () => {
  it('validates Workforce draft positions strictly by string shape and builds wire payloads without client math', () => {
    const initial = createInitialWorkforceDraft(2026, '5100', 'P01');
    const missingSalary = buildWorkforcePositionsPayload(initial, ['P01', 'P02', 'P03'], {
      requireScenarioName: true,
    });
    expect(missingSalary.ok).toBe(false);
    if (!missingSalary.ok) {
      expect(missingSalary.issues.some((i) => i.includes('position code is required'))).toBe(true);
      expect(missingSalary.issues.some((i) => i.includes('annual salary'))).toBe(true);
    }

    const hydrated = workforceDraftFromRecords(
      sampleWorkforceWorkspace.positions,
      2026,
      '5100',
      'P01',
    );
    const built = buildWorkforcePositionsPayload(hydrated, ['P01', 'P02', 'P03'], {
      requireScenarioName: true,
    });
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.scenarioName).toBe('Workforce Plan FY2026');
      expect(built.positions[0]?.positionCode).toBe('ENG-001');
      expect(built.positions[0]?.annualSalary).toBe('120000.00');
    }
  });

  it('renders WorkforcePanel across loading, error, read-only viewer, and populated preview states without h1s or pill clutter', () => {
    const draft = workforceDraftFromRecords(sampleWorkforceWorkspace.positions, 2026, '5100', 'P01');

    const populatedHtml = renderToStaticMarkup(
      createElement(WorkforcePanel, {
        workspace: sampleWorkforceWorkspace,
        loadState: 'idle',
        loadFailure: null,
        onRetryLoad: noop,
        onOpenCoaMapper: noop,
        draft,
        onChangeDraft: noop,
        previewResult: sampleWorkforcePreview,
        commitResult: null,
        actionBusy: null,
        actionFailure: null,
        actionNotice: 'Saved 1 Workforce position(s) to database.',
        onSaveRoster: noop,
        onPreview: noop,
        onCommit: noop,
        onRetryAction: noop,
      }),
    );

    expect(populatedHtml).toContain('Workforce &amp; headcount module');
    expect(populatedHtml).toContain('ENG-001');
    expect(populatedHtml).toContain('Senior Platform Engineer');
    expect(populatedHtml).toContain('39000.00');
    expect(populatedHtml).toContain('3.00');
    expect(populatedHtml).toContain('Commit to scenario');
    expect(populatedHtml).not.toContain('<h1');
    expect(populatedHtml).not.toContain('rounded-full');

    const viewerHtml = renderToStaticMarkup(
      createElement(WorkforcePanel, {
        workspace: { ...sampleWorkforceWorkspace, actorRole: 'viewer' },
        loadState: 'idle',
        loadFailure: null,
        onRetryLoad: noop,
        onOpenCoaMapper: noop,
        draft,
        onChangeDraft: noop,
        previewResult: null,
        commitResult: null,
        actionBusy: null,
        actionFailure: null,
        actionNotice: null,
        onSaveRoster: noop,
        onPreview: noop,
        onCommit: noop,
        onRetryAction: noop,
      }),
    );
    expect(viewerHtml).toContain('read-only');
    expect(viewerHtml).not.toContain('Save roster');
    expect(viewerHtml).not.toContain('Commit to scenario');

    const loadingHtml = renderToStaticMarkup(
      createElement(WorkforcePanel, {
        workspace: null,
        loadState: 'loading',
        loadFailure: null,
        onRetryLoad: noop,
        onOpenCoaMapper: noop,
        draft,
        onChangeDraft: noop,
        previewResult: null,
        commitResult: null,
        actionBusy: null,
        actionFailure: null,
        actionNotice: null,
        onSaveRoster: noop,
        onPreview: noop,
        onCommit: noop,
        onRetryAction: noop,
      }),
    );
    expect(loadingHtml).toContain('aria-busy="true"');

    const errorHtml = renderToStaticMarkup(
      createElement(WorkforcePanel, {
        workspace: null,
        loadState: 'error',
        loadFailure: { code: 'TENANT_FORBIDDEN', message: 'Forbidden' },
        onRetryLoad: noop,
        onOpenCoaMapper: noop,
        draft,
        onChangeDraft: noop,
        previewResult: null,
        commitResult: null,
        actionBusy: null,
        actionFailure: null,
        actionNotice: null,
        onSaveRoster: noop,
        onPreview: noop,
        onCommit: noop,
        onRetryAction: noop,
      }),
    );
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain('TENANT_FORBIDDEN');
  });
});

const sampleFlux: FluxAnalysisResponse = {
  companyId: COMPANY_ID,
  fiscalYear: 2026,
  throughPeriodCode: 'P01',
  scenarioId: null,
  scenarioName: 'Budget FY2026',
  planVersionId: null,
  versionNo: 1,
  hasPlan: true,
  minAbsVariance: '100.00',
  topN: 2,
  totalPlannedAccounts: 4,
  materialCount: 3,
  otherPlannedCount: 2,
  drivers: [
    {
      rank: 1,
      accountCode: '4000',
      accountName: 'Service revenue',
      accountType: 'revenue',
      actual: '11850.00',
      plan: '10000.00',
      varianceAmount: '1850.00',
      absVarianceAmount: '1850.00',
      variancePctKind: 'computed',
      variancePctFormatted: '18.50%',
      shareOfAbsVariancePct: '52.86%',
      favorability: 'favorable',
      isMaterial: true,
    },
  ],
  unplannedAccounts: [
    {
      accountCode: '6300',
      accountName: 'Legal advisory',
      accountType: 'expense',
      actual: '300.00',
    },
  ],
  bridge: {
    planTotal: '18300.00',
    topDriversVariance: '3050.00',
    otherPlannedVariance: '-350.00',
    plannedVarianceTotal: '2700.00',
    plannedActualTotal: '21000.00',
    unplannedActualTotal: '300.00',
    actualTotal: '21300.00',
    totalAbsPlannedVariance: '3500.00',
    revenueVariance: '1850.00',
    expenseVariance: '850.00',
    netOperatingVariance: '1000.00',
    tieOutValid: true,
  },
};

const samplePvm: PvmBridgeResponse = {
  companyId: COMPANY_ID,
  fiscalYear: 2026,
  periodCode: 'P01',
  baseCurrency: 'USD',
  scenarioName: 'Budget FY2026',
  totalPlanUnits: '200.00',
  totalActualUnits: '230.00',
  totalPlanRevenue: '3000.00',
  totalActualRevenue: '3410.00',
  totalVariance: '410.00',
  variancePct: '13.67%',
  variancePctStatus: 'computed',
  priceVariance: '10.00',
  volumeVariance: '450.00',
  mixVariance: '-50.00',
  invariantPassed: true,
  invariantDelta: '0',
  items: [
    {
      key: 'SKU_A',
      label: 'Enterprise Seat',
      planUnits: '100.00',
      planPrice: '10.00',
      actualUnits: '120.00',
      actualPrice: '11.00',
      planRevenue: '1000.00',
      actualRevenue: '1320.00',
      totalVariance: '320.00',
      priceEffect: '120.00',
      volumeAtPlanPrice: '200.00',
      mixContribution: '-25.00',
      favorability: 'favorable',
    },
  ],
};

describe('M2 Flux Waterfall & PVM Bridge view inside StatementsPage (WI-0036)', () => {
  it('validates PVM segment drafts strictly by decimal string shape and builds wire items without float arithmetic', () => {
    const emptyBuilt = buildPvmBridgeItemsPayload([]);
    expect(emptyBuilt.ok).toBe(false);
    if (!emptyBuilt.ok) {
      expect(emptyBuilt.issues[0]).toContain('NO_PVM_ITEMS');
    }

    const badRows = [
      { ...createEmptyPvmItemDraft('1'), key: 'SKU_A', label: 'A', planUnits: '-5', planPrice: '10.00', actualUnits: '10', actualPrice: '11.00' },
      { ...createEmptyPvmItemDraft('2'), key: 'SKU_A', label: 'Duplicate', planUnits: '10', planPrice: '10.00', actualUnits: '12', actualPrice: 'bad' },
    ];
    const invalidBuilt = buildPvmBridgeItemsPayload(badRows);
    expect(invalidBuilt.ok).toBe(false);
    if (!invalidBuilt.ok) {
      expect(invalidBuilt.issues.some((i) => i.includes('DUPLICATE_ITEM_KEY:SKU_A'))).toBe(true);
      expect(invalidBuilt.issues.some((i) => i.includes('plan units must be a non-negative'))).toBe(true);
      expect(invalidBuilt.issues.some((i) => i.includes('actual price must be a canonical decimal'))).toBe(true);
    }

    const validBuilt = buildPvmBridgeItemsPayload([
      {
        id: '1',
        key: 'SKU_A',
        label: 'Enterprise Seat',
        planUnits: '100',
        planPrice: '10.00',
        actualUnits: '120',
        actualPrice: '11.00',
      },
    ]);
    expect(validBuilt.ok).toBe(true);
    if (validBuilt.ok) {
      expect(validBuilt.items[0]?.planPrice).toBe('10.00');
      expect(validBuilt.items[0]?.actualUnits).toBe('120');
    }
  });

  it('renders FluxPvmPanel across loading, empty, error, partial unplanned disclosure, and populated PVM invariant states cleanly', () => {
    const populatedHtml = renderToStaticMarkup(
      createElement(FluxPvmPanel, {
        period: 'P01',
        flux: sampleFlux,
        fluxState: 'idle',
        fluxError: null,
        minAbsInput: '100.00',
        topNInput: 2,
        filterError: null,
        onChangeMinAbs: noop,
        onChangeTopN: noop,
        onApplyFilter: noop,
        onRetryFlux: noop,
        onOpenImport: noop,
        pvmItems: [
          {
            id: '1',
            key: 'SKU_A',
            label: 'Enterprise Seat',
            planUnits: '100',
            planPrice: '10.00',
            actualUnits: '120',
            actualPrice: '11.00',
          },
        ],
        onChangePvmItems: noop,
        pvmResult: samplePvm,
        pvmState: 'idle',
        pvmIssues: [],
        pvmError: null,
        onComputePvm: noop,
        onResetPvm: noop,
      }),
    );

    expect(populatedHtml).toContain('Material Flux Waterfall Bridge');
    expect(populatedHtml).toContain('18300.00');
    expect(populatedHtml).toContain('52.86%');
    expect(populatedHtml).toContain('Tie-out valid');
    expect(populatedHtml).toContain('Partial workspace data:');
    expect(populatedHtml).toContain('6300');
    expect(populatedHtml).toContain('Legal advisory');
    expect(populatedHtml).toContain('Price-Volume-Mix (PVM) Decomposition Bridge');
    expect(populatedHtml).toContain('Invariant holds');
    expect(populatedHtml).toContain('410.00');
    expect(populatedHtml).toContain('-50.00');
    expect(populatedHtml).not.toContain('<h1');
    expect(populatedHtml).not.toContain('rounded-full');

    const emptyHtml = renderToStaticMarkup(
      createElement(FluxPvmPanel, {
        period: 'P01',
        flux: { ...sampleFlux, hasPlan: false, drivers: [], unplannedAccounts: [] },
        fluxState: 'idle',
        fluxError: null,
        minAbsInput: '0.00',
        topNInput: 10,
        filterError: null,
        onChangeMinAbs: noop,
        onChangeTopN: noop,
        onApplyFilter: noop,
        onRetryFlux: noop,
        onOpenImport: noop,
        pvmItems: [createEmptyPvmItemDraft('1')],
        onChangePvmItems: noop,
        pvmResult: null,
        pvmState: 'idle',
        pvmIssues: [],
        pvmError: null,
        onComputePvm: noop,
        onResetPvm: noop,
      }),
    );
    expect(emptyHtml).toContain('Open Import Wizard');

    const errorHtml = renderToStaticMarkup(
      createElement(FluxPvmPanel, {
        period: 'P01',
        flux: null,
        fluxState: 'error',
        fluxError: { code: 'PERIOD_NOT_FOUND', message: 'Missing period' },
        minAbsInput: '0.00',
        topNInput: 10,
        filterError: null,
        onChangeMinAbs: noop,
        onChangeTopN: noop,
        onApplyFilter: noop,
        onRetryFlux: noop,
        onOpenImport: noop,
        pvmItems: [createEmptyPvmItemDraft('1')],
        onChangePvmItems: noop,
        pvmResult: null,
        pvmState: 'error',
        pvmIssues: ['EMPTY_ITEM_KEY'],
        pvmError: { code: 'VALIDATION_FAILED', message: 'Invalid PVM' },
        onComputePvm: noop,
        onResetPvm: noop,
      }),
    );
    expect(errorHtml).toContain('PERIOD_NOT_FOUND');
    expect(errorHtml).toContain('VALIDATION_FAILED');
    expect(errorHtml).toContain('EMPTY_ITEM_KEY');
  });

  it('renders DashboardsPanel across populated, unplanned partial, empty, loading, and error states without h1 or pill badges', () => {
    const sampleDashboard: DashboardSummaryResponse = {
      companyId: COMPANY_ID,
      companyName: 'Aurora SaaS Corp',
      baseCurrency: 'USD',
      currencyScale: 2,
      range: { fromPeriodCode: 'P01', throughPeriodCode: 'P04', fiscalYear: 2026 },
      hasActuals: true,
      hasPlan: false,
      scenarioName: null,
      versionNo: null,
      articulation: { valid: true, checks: [] },
      kpis: [
        {
          key: 'pnl.revenue',
          label: 'Revenue (YTD)',
          category: 'profitability',
          formula: 'SUM(pl.revenue.*)',
          sourceKeys: ['pl.revenue.product'],
          boardPackKey: 'statement:pnl.revenue',
          unit: 'currency',
          format: 'currency',
          basis: 'ytd',
          phase: 'M2',
          value: '1200.00',
          formattedValue: '1200.00',
          status: 'computed',
        },
        {
          key: 'pnl.ebitda',
          label: 'EBITDA',
          category: 'profitability',
          formula: 'pnl.gross_profit - SUM(pl.opex.*)',
          sourceKeys: ['pl.opex.payroll'],
          boardPackKey: null,
          unit: 'currency',
          format: 'currency',
          basis: 'ytd',
          phase: 'M2',
          value: '360.00',
          formattedValue: '360.00',
          status: 'computed',
        },
        {
          key: 'pnl.net_income',
          label: 'Net Income (YTD)',
          category: 'profitability',
          formula: 'pnl.ebit + pl.nonop.* - pl.tax.income_tax',
          sourceKeys: ['pl.tax.income_tax'],
          boardPackKey: 'statement:pnl.netIncome',
          unit: 'currency',
          format: 'currency',
          basis: 'ytd',
          phase: 'M2',
          value: '252.00',
          formattedValue: '252.00',
          status: 'computed',
        },
        {
          key: 'cf.ending_cash',
          label: 'Ending Cash',
          category: 'cash',
          formula: 'bs.asset.cash',
          sourceKeys: ['bs.asset.cash'],
          boardPackKey: 'statement:cf.endingCash',
          unit: 'currency',
          format: 'currency',
          basis: 'point_in_time',
          phase: 'M2',
          value: '1500.00',
          formattedValue: '1500.00',
          status: 'computed',
        },
        {
          key: 'plan.revenue_attainment',
          label: 'Revenue Plan Attainment %',
          category: 'plan',
          formula: '(pnl.revenue / plan.revenue) * 100',
          sourceKeys: ['pl.revenue.product'],
          boardPackKey: null,
          unit: 'percent',
          format: 'percent',
          basis: 'ytd',
          phase: 'M2',
          value: null,
          formattedValue: 'not planned',
          status: 'not_planned',
        },
      ],
      trend: [
        {
          periodCode: 'P01',
          periodNo: 1,
          fiscalYear: 2026,
          revenue: '1200.00',
          ebitda: '360.00',
          netIncome: '252.00',
          operatingCashFlow: '300.00',
          endingCash: '1500.00',
          revenueBarPct: 80,
          ebitdaBarPct: 24,
          cashBarPct: 100,
          ebitdaPositive: true,
          cashPositive: true,
        },
      ],
      reportBuilder: {
        templateId: 'executive_summary',
        templateLabel: 'Executive Summary Pack',
        blockCount: 2,
        citedBlockCount: 2,
        unlinkedBlockCount: 0,
        citationCoveragePct: '100.00%',
        blocks: [
          {
            id: 'exec-rev',
            kind: 'metric',
            title: 'YTD Revenue',
            citationKey: 'pnl.revenue',
            unit: 'currency',
            value: '1200.00',
            formattedValue: '1200.00',
            status: 'computed',
            cited: true,
          },
          {
            id: 'exec-cash',
            kind: 'statement_line',
            title: 'Cash & Equivalents Line',
            citationKey: 'bs.asset.cash',
            unit: 'currency',
            value: '1500.00',
            formattedValue: '1500.00',
            status: 'computed',
            cited: true,
          },
        ],
      },
      sources: [],
    };

    const populatedHtml = renderToStaticMarkup(
      createElement(DashboardsPanel, {
        dashboard: sampleDashboard,
        loadState: 'idle',
        loadError: null,
        templateId: 'executive_summary',
        onChangeTemplate: noop,
        onRetry: noop,
        onOpenImport: noop,
      }),
    );

    expect(populatedHtml).toContain('Executive KPIs &amp; Report Builder');
    expect(populatedHtml).toContain('1200.00');
    expect(populatedHtml).toContain('360.00');
    expect(populatedHtml).toContain('1500.00');
    expect(populatedHtml).toContain('not planned');
    expect(populatedHtml).toContain('Partial workspace data:');
    expect(populatedHtml).toContain('100.00% cited');
    expect(populatedHtml).toContain('2/2 blocks cited (100.00%)');
    expect(populatedHtml).toContain('bs.asset.cash');
    expect(populatedHtml).not.toContain('<h1');
    expect(populatedHtml).not.toContain('rounded-full');

    const emptyHtml = renderToStaticMarkup(
      createElement(DashboardsPanel, {
        dashboard: { ...sampleDashboard, hasActuals: false },
        loadState: 'idle',
        loadError: null,
        templateId: 'executive_summary',
        onChangeTemplate: noop,
        onRetry: noop,
        onOpenImport: noop,
      }),
    );
    expect(emptyHtml).toContain('Open Import Wizard');

    const loadingHtml = renderToStaticMarkup(
      createElement(DashboardsPanel, {
        dashboard: null,
        loadState: 'loading',
        loadError: null,
        templateId: 'executive_summary',
        onChangeTemplate: noop,
        onRetry: noop,
        onOpenImport: noop,
      }),
    );
    expect(loadingHtml).toContain('Evaluating KPI catalog');

    const errorHtml = renderToStaticMarkup(
      createElement(DashboardsPanel, {
        dashboard: null,
        loadState: 'error',
        loadError: { code: 'PERIOD_NOT_FOUND', message: 'Period P99 does not exist.' },
        templateId: 'executive_summary',
        onChangeTemplate: noop,
        onRetry: noop,
        onOpenImport: noop,
      }),
    );
    expect(errorHtml).toContain('PERIOD_NOT_FOUND');
    expect(errorHtml).toContain('Period P99 does not exist.');
  });

  it('renders Close tab inside Model Grid preserving 1 h1 and five UI states without client math (WI-0045)', () => {
    const closeRouteHtml = renderToStaticMarkup(
      createElement(ModelGridPage, { onNavigate: noop, initialView: 'close' }),
    );
    expect(closeRouteHtml.match(/<h1\b/g)?.length ?? 0).toBe(1);
    expect(closeRouteHtml).toContain('Model Grid');
    expect(closeRouteHtml).toContain('Close view');
    expect(closeRouteHtml).toContain('No active company workspace');

    const loadingHtml = renderToStaticMarkup(
      createElement(CloseManagementPanel, {
        companyId: '11111111-1111-4111-8111-111111111111',
        authToken: 'tok',
        fiscalYear: 2026,
        onNavigate: noop,
        forcedState: 'loading',
      }),
    );
    expect(loadingHtml).toContain('Loading close checklist');

    const errorHtml = renderToStaticMarkup(
      createElement(CloseManagementPanel, {
        companyId: '11111111-1111-4111-8111-111111111111',
        authToken: 'tok',
        fiscalYear: 2026,
        onNavigate: noop,
        forcedState: 'error',
      }),
    );
    expect(errorHtml).toContain('Close management workspace could not be loaded.');
    expect(errorHtml).toContain('Retry failed action');
  });

  it('renders Exceptions tab inside Model Grid preserving 1 h1 and five UI states without client math (WI-0046)', () => {
    const exceptionsRouteHtml = renderToStaticMarkup(
      createElement(ModelGridPage, { onNavigate: noop, initialView: 'exceptions' }),
    );
    expect(exceptionsRouteHtml.match(/<h1\b/g)?.length ?? 0).toBe(1);
    expect(exceptionsRouteHtml).toContain('Model Grid');
    expect(exceptionsRouteHtml).toContain('Exceptions view');
    expect(exceptionsRouteHtml).toContain('Go to Import Wizard');

    const loadingHtml = renderToStaticMarkup(
      createElement(ExceptionsInboxPanel, {
        companyId: '11111111-1111-4111-8111-111111111111',
        authToken: 'tok',
        fiscalYear: 2026,
        onNavigate: noop,
        forcedState: 'loading',
      }),
    );
    expect(loadingHtml).toContain('Loading exception rules');

    const errorHtml = renderToStaticMarkup(
      createElement(ExceptionsInboxPanel, {
        companyId: '11111111-1111-4111-8111-111111111111',
        authToken: 'tok',
        fiscalYear: 2026,
        onNavigate: noop,
        forcedState: 'error',
      }),
    );
    expect(errorHtml).toContain('Unable to load exception inbox.');
    expect(errorHtml).toContain('Retry failed action');
  });

  it('renders Consolidation tab inside Financial Statements preserving 1 h1 and five UI states without client math (WI-0047)', () => {
    const emptyRouteHtml = renderToStaticMarkup(
      createElement(StatementsPage, { onNavigate: noop }),
    );
    expect(emptyRouteHtml.match(/<h1\b/g)?.length ?? 0).toBe(1);
    expect(emptyRouteHtml).toContain('Financial Statements');

    const loadingHtml = renderToStaticMarkup(
      createElement(ConsolidationPanel, {
        companyId: '11111111-1111-4111-8111-111111111111',
        authToken: 'tok',
        periodCode: 'P01',
        fiscalYear: 2026,
        forcedState: 'loading',
      }),
    );
    expect(loadingHtml).toContain('Loading multi-entity consolidation workspace');

    const errorHtml = renderToStaticMarkup(
      createElement(ConsolidationPanel, {
        companyId: '11111111-1111-4111-8111-111111111111',
        authToken: 'tok',
        periodCode: 'P01',
        fiscalYear: 2026,
        forcedState: 'error',
      }),
    );
    expect(errorHtml).toContain('Unable to load consolidation workspace.');
    expect(errorHtml).toContain('Retry failed action');

    const populatedHtml = renderToStaticMarkup(
      createElement(ConsolidationPanel, {
        companyId: '11111111-1111-4111-8111-111111111111',
        authToken: 'tok',
        periodCode: 'P01',
        fiscalYear: 2026,
        initialWorkspace: {
          companyId: '11111111-1111-4111-8111-111111111111',
          baseCurrency: 'USD',
          entities: [
            {
              id: '22222222-2222-4222-8222-222222222221',
              code: 'ENT-US',
              name: 'US Parent',
              currency: 'USD',
              parentId: null,
              active: true,
            },
            {
              id: '22222222-2222-4222-8222-222222222222',
              code: 'ENT-UK',
              name: 'UK Sub',
              currency: 'GBP',
              parentId: '22222222-2222-4222-8222-222222222221',
              active: true,
            },
          ],
          ownerships: [],
          fxRates: [],
          icRules: [],
          latestRun: {
            runId: '33333333-3333-4333-8333-333333333333',
            fiscalYear: 2026,
            periodId: '44444444-4444-4444-8444-444444444444',
            periodCode: 'P01',
            asOfDate: '2026-01-31',
            reportingCurrency: 'USD',
            status: 'quarantined_residuals',
            groupTbBalanced: true,
            groupBsBalanced: true,
            totalAssets: '97560.00',
            totalLiabilities: '10000.00',
            totalEquityBeforeNci: '86159.25',
            controllingEquity: '83560.00',
            minorityInterest: '4000.00',
            totalGroupEquity: '87560.00',
            totalCta: '1400.75',
            totalRevenue: '50400.00',
            totalExpenses: '29640.75',
            consolidatedNetIncome: '20759.25',
            controllingNetIncome: '19353.00',
            nciNetIncome: '1406.25',
            totalEliminations: '16840.00',
            unmatchedIcCount: 1,
            hasUnmatchedIc: true,
            groupTbTotalDebit: '139200.75',
            groupTbTotalCredit: '139200.75',
            accountingEquationImbalance: '0.00',
            ctaAccountCode: '3900',
            ctaAccountName: 'Cumulative Translation Adjustment (CTA)',
            entityTranslations: [],
            minorityInterests: [],
            icReconciliations: [],
            eliminationLines: [],
            consolidatedTrialBalance: [],
            createdAt: '2026-11-26T00:00:00.000Z',
          },
          recentRuns: [],
        },
      }),
    );
    expect(populatedHtml).not.toContain('<h1');
    expect(populatedHtml).toContain('USD 97560.00');
    expect(populatedHtml).toContain('USD 1400.75');
    expect(populatedHtml).toContain('USD 4000.00');
    expect(populatedHtml).toContain('A - (L + E) = 0.00');
    expect(populatedHtml).toContain('quarantined_residuals');
  });

  it('renders AI & Commentary panel inside Financial Statements across all 5 states with AID1 banner, clickable citations, and zero pills (WI-R6)', () => {
    const loadingHtml = renderToStaticMarkup(
      createElement(AiIntelligencePanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        periodCode: 'P12',
        forcedState: 'loading',
      }),
    );
    expect(loadingHtml).toContain('role="status"');
    expect(loadingHtml).toContain('Loading AI governance policy');

    const errorHtml = renderToStaticMarkup(
      createElement(AiIntelligencePanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        periodCode: 'P12',
        forcedState: 'error',
      }),
    );
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain('Unable to load AI governance policy.');
    expect(errorHtml).toContain('Retry failed action');

    const emptyHtml = renderToStaticMarkup(
      createElement(AiIntelligencePanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        periodCode: 'P12',
        initialPolicy: null,
      }),
    );
    expect(emptyHtml).toContain('No AI policy or commentary artifacts');
    expect(emptyHtml).toContain('Initialize AI Policy View');

    const partialAndPopulatedHtml = renderToStaticMarkup(
      createElement(AiIntelligencePanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        periodCode: 'P12',
        initialPolicy: {
          id: '55555555-5555-4555-8555-555555555555',
          companyId: COMPANY_ID,
          aiEnabled: false,
          consentNoticeVersion: 'v1',
          consentRecordedAt: null,
          consentRecordedBy: null,
          maxRequestsPerHour: 60,
          updatedAt: '2026-11-28T00:00:00.000Z',
        },
        initialCommentary: {
          id: '66666666-6666-4666-8666-666666666666',
          companyId: COMPANY_ID,
          periodId: '77777777-7777-4777-8777-777777777777',
          statementLineKey: 'pl.revenue',
          versionNo: 1,
          status: 'ai_draft',
          provenance: 'deterministic_fallback',
          disclosure: 'AI-drafted — verify before use',
          sentences: [
            {
              text: 'Revenue reached 12500.00 [cite:statement:pl.revenue:P12].',
              citationKeys: ['statement:pl.revenue:P12'],
            },
          ],
          citationCoveragePct: '100.00%',
          createdAt: '2026-11-28T00:00:00.000Z',
          approvedAt: null,
        },
        initialCommentaryMode: 'deterministic_fallback',
        initialRedactionCount: 0,
        initialNlq: {
          intent: 'statement_metric',
          targetKeys: ['pl.revenue'],
          periodCode: 'P12',
          fiscalYear: 2026,
          answerText: 'Revenue (P12): 12500.00 [cite:statement:pl.revenue:P12]',
          facts: [
            {
              citationKey: 'statement:pl.revenue:P12',
              statementLineKey: 'pl.revenue',
              periodCode: 'P12',
              label: 'Revenue',
              value: '12500.00',
              basis: 'YTD',
            },
          ],
          rejectedReason: null,
        },
        initialFormula: {
          valid: true,
          normalizedFormula: '(pl.revenue - pl.cogs) / pl.revenue * 100',
          referencedKeys: ['pl.revenue', 'pl.cogs'],
          value: '60.00',
          errorCode: null,
        },
        onSelectCitation: noop,
      }),
    );

    expect(partialAndPopulatedHtml).not.toContain('<h1');
    expect(partialAndPopulatedHtml).not.toContain('rounded-full');
    expect(partialAndPopulatedHtml).toContain('AI-drafted — verify before use');
    expect(partialAndPopulatedHtml).toContain('Kill Switch ON');
    expect(partialAndPopulatedHtml).toContain('provenance: deterministic_fallback');
    expect(partialAndPopulatedHtml).toContain('[cite:statement:pl.revenue:P12]');
    expect(partialAndPopulatedHtml).toContain('12500.00');
    expect(partialAndPopulatedHtml).toContain('60.00');
    expect(partialAndPopulatedHtml).toContain('Approve Narrative');
  });

  it('renders CapexPanel across all 5 states preserving 1 h1, string-only schedules, commit summary, and zero pills (WI-0049C)', () => {
    const loadingHtml = renderToStaticMarkup(
      createElement(CapexPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        periodCode: 'P01',
        forcedState: 'loading',
      }),
    );
    expect(loadingHtml).toContain('role="status"');
    expect(loadingHtml).toContain('Loading CapEx operating module assets');

    const errorHtml = renderToStaticMarkup(
      createElement(CapexPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        periodCode: 'P01',
        forcedState: 'error',
      }),
    );
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain('Unable to load CapEx workspace.');
    expect(errorHtml).toContain('Retry failed action');

    const emptyHtml = renderToStaticMarkup(
      createElement(CapexPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        periodCode: 'P01',
        forcedState: 'empty',
        initialWorkspace: {
          companyId: COMPANY_ID,
          companyName: 'Wire Co',
          baseCurrency: 'USD',
          currencyScale: 2,
          calendarKind: '12month',
          periods: [
            {
              id: 'p1',
              code: 'P01',
              label: 'P01',
              fiscalYear: 2026,
              periodNo: 1,
              quarter: 1,
              startDate: '2026-01-01',
              endDate: '2026-01-31',
              isAdjustment: false,
            },
          ],
          entities: [{ id: 'e1', code: 'ENT-1', name: 'HQ' }],
        },
        initialAssets: [],
      }),
    );
    expect(emptyHtml).toContain('No CapEx assets have been registered');
    expect(emptyHtml).toContain('Register First CapEx Asset');

    const populatedHtml = renderToStaticMarkup(
      createElement(CapexPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        periodCode: 'P01',
        initialWorkspace: {
          companyId: COMPANY_ID,
          companyName: 'Wire Co',
          baseCurrency: 'USD',
          currencyScale: 2,
          calendarKind: '12month',
          periods: [
            {
              id: 'p1',
              code: 'P01',
              label: 'P01',
              fiscalYear: 2026,
              periodNo: 1,
              quarter: 1,
              startDate: '2026-01-01',
              endDate: '2026-01-31',
              isAdjustment: false,
            },
          ],
          entities: [{ id: 'e1', code: 'ENT-1', name: 'HQ' }],
        },
        initialAssets: [
          {
            id: '44444444-4444-4444-8444-444444444444',
            companyId: COMPANY_ID,
            assetCode: 'AST-001',
            description: 'Server Rack Alpha',
            assetClass: 'it_hardware',
            entityCode: 'ENT-1',
            departmentCode: null,
            inServicePeriodCode: 'P01',
            usefulLifeMonths: 12,
            method: 'straight_line',
            costGross: '12000.00',
            salvageValue: '0.00',
            accumDeprOpening: '0.00',
            disposalPeriodCode: null,
            disposalProceeds: '0.00',
          },
        ],
        initialSchedules: [
          {
            assetId: '44444444-4444-4444-8444-444444444444',
            assetCode: 'AST-001',
            lines: [
              {
                periodCode: 'P01',
                costGross: '12000.00',
                salvageValue: '0.00',
                openingNbv: '12000.00',
                depreciationAmount: '1000.00',
                accumDeprEnding: '1000.00',
                nbvEnding: '11000.00',
                capexCashOutflow: '12000.00',
                disposalProceeds: '0.00',
                disposalGainLoss: '0.00',
                active: true,
              },
            ],
            totalDepreciation: '1000.00',
            finalNbv: '11000.00',
          },
        ],
        initialCommitSummary: null,
      }),
    );

    expect(populatedHtml).not.toContain('<h1');
    expect(populatedHtml).not.toContain('rounded-full');
    expect(populatedHtml).toContain('Partial workspace data:');
    expect(populatedHtml).toContain('AST-001');
    expect(populatedHtml).toContain('11000.00');
    expect(populatedHtml).toContain('Total Depreciation: 1000.00');
  });

  it('renders TreasuryPanel across all 5 states with GL cash tie-out citation, covenant breach banner, n/m runway, and zero pills (WI-0050C)', () => {
    const loadingHtml = renderToStaticMarkup(
      createElement(TreasuryPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        forcedState: 'loading',
      }),
    );
    expect(loadingHtml).toContain('role="status"');
    expect(loadingHtml).toContain('Loading 13-week direct cash forecast');

    const errorHtml = renderToStaticMarkup(
      createElement(TreasuryPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        forcedState: 'error',
      }),
    );
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain('Unable to load 13-week cash and treasury forecast.');
    expect(errorHtml).toContain('Retry failed action');

    const emptyHtml = renderToStaticMarkup(
      createElement(TreasuryPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        forcedState: 'empty',
        initialForecast: {
          companyId: COMPANY_ID,
          scenarioId: null,
          planVersionId: null,
          openingCash: '0.00',
          openingCashPeriodCode: null,
          hasPostedCash: false,
          hasPersistedFacility: false,
          hasPersistedWeeks: false,
          facility: {
            facilityName: 'Default Revolver',
            commitmentLimit: '0.00',
            currentDrawn: '0.00',
            interestRatePct: '6.5000',
            minCashBuffer: '0.00',
          },
          rows: Array.from({ length: 13 }, (_, idx) => ({
            weekIndex: idx + 1,
            weekLabel: `W${String(idx + 1).padStart(2, '0')}`,
            cashReceipts: '0.00',
            cashDisbursements: '0.00',
            openingCash: '0.00',
            netOperatingCashflow: '0.00',
            preFinancingEndingCash: '0.00',
            revolverDraw: '0.00',
            revolverPaydown: '0.00',
            endingCash: '0.00',
            revolverDrawnEnding: '0.00',
            covenantBreach: false,
          })),
          breaches: [],
          runway: {
            cashBalance: '0.00',
            averageMonthlyBurn: '0.00',
            runwayMonths: null,
            runwayDisplay: 'n/m',
          },
        },
      }),
    );
    expect(emptyHtml).toContain('No posted GL cash balance (bs.asset.cash)');
    expect(emptyHtml).toContain('Configure 13-Week Treasury');

    const breachAndNmHtml = renderToStaticMarkup(
      createElement(TreasuryPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        initialForecast: {
          companyId: COMPANY_ID,
          scenarioId: '55555555-5555-4555-8555-555555555555',
          planVersionId: '66666666-6666-4666-8666-666666666666',
          openingCash: '125000.00',
          openingCashPeriodCode: 'P01',
          hasPostedCash: false,
          hasPersistedFacility: true,
          hasPersistedWeeks: true,
          facility: {
            facilityName: 'Senior Revolver',
            commitmentLimit: '100000.00',
            currentDrawn: '5000.00',
            interestRatePct: '6.5000',
            minCashBuffer: '50000.00',
          },
          rows: Array.from({ length: 13 }, (_, idx) => ({
            weekIndex: idx + 1,
            weekLabel: `W${String(idx + 1).padStart(2, '0')}`,
            cashReceipts: '10000.00',
            cashDisbursements: '15000.00',
            openingCash: '45000.00',
            netOperatingCashflow: '-5000.00',
            preFinancingEndingCash: '40000.00',
            revolverDraw: '0.00',
            revolverPaydown: '0.00',
            endingCash: '40000.00',
            revolverDrawnEnding: '5000.00',
            covenantBreach: idx === 0,
          })),
          breaches: [
            {
              weekIndex: 1,
              weekLabel: 'W01',
              deficitAmount: '10000.00',
              covenantStatus: 'BREACH',
            },
          ],
          runway: {
            cashBalance: '125000.00',
            averageMonthlyBurn: '-21666.67',
            runwayMonths: null,
            runwayDisplay: 'n/m',
          },
        },
      }),
    );

    expect(breachAndNmHtml).not.toContain('<h1');
    expect(breachAndNmHtml).not.toContain('rounded-full');
    expect(breachAndNmHtml).toContain('Partial workspace data:');
    expect(breachAndNmHtml).toContain('COVENANT BREACH');
    expect(breachAndNmHtml).toContain('Deficit: 10000.00');
    expect(breachAndNmHtml).toContain('[cite:statement:bs.asset.cash]');
    expect(breachAndNmHtml).toContain('(5000.00)');
    expect(breachAndNmHtml).toContain('>n/m<');
  });

  it('WI-0051C: SalesPlanningPanel renders loading, empty, error, partial, populated states without pills or duplicate h1', () => {
    const loadingHtml = renderToStaticMarkup(
      createElement(SalesPlanningPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        fiscalYear: 2026,
        forcedState: 'loading',
      }),
    );
    expect(loadingHtml).toContain('Loading Sales Quotas');

    const errorHtml = renderToStaticMarkup(
      createElement(SalesPlanningPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        fiscalYear: 2026,
        forcedState: 'error',
      }),
    );
    expect(errorHtml).toContain('SALES_LOAD_FAILED');

    const emptyHtml = renderToStaticMarkup(
      createElement(SalesPlanningPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        fiscalYear: 2026,
        forcedState: 'empty',
        initialWorkspace: {
          companyId: COMPANY_ID,
          baseCurrency: 'USD',
          currencyScale: 2,
          fiscalYear: 2026,
          actorRole: 'owner',
          periods: ['P01', 'P02'],
          quotas: [],
          tiers: [],
          availableAccounts: [],
          computation: null,
        },
      }),
    );
    expect(emptyHtml).toContain('Configure Sales Quotas');

    const partialViewerHtml = renderToStaticMarkup(
      createElement(SalesPlanningPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        fiscalYear: 2026,
        initialWorkspace: {
          companyId: COMPANY_ID,
          baseCurrency: 'USD',
          currencyScale: 2,
          fiscalYear: 2026,
          actorRole: 'viewer',
          periods: ['P01', 'P02'],
          quotas: [
            {
              repCode: 'AE-US-01',
              repName: 'Maya Lin',
              segment: 'Enterprise',
              entityCode: 'HQ',
              startPeriodCode: 'P01',
              rampMonths: 3,
              monthlyQuota: '60000.00',
              attainmentRatio: '1.0000',
              bookingsByPeriod: {},
              revenueAccountCode: '4000',
              commissionAccountCode: '6300',
            },
          ],
          tiers: [],
          availableAccounts: [],
          computation: null,
        },
      }),
    );
    expect(partialViewerHtml).toContain('read-only access');
    expect(partialViewerHtml).toContain('commission accelerator tiers must start at 0.00%');
    expect(partialViewerHtml).not.toContain('Save Quotas');
    expect(partialViewerHtml).not.toContain('<h1');
    expect(partialViewerHtml).not.toContain('rounded-full');

    const populatedHtml = renderToStaticMarkup(
      createElement(SalesPlanningPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        fiscalYear: 2026,
        initialWorkspace: {
          companyId: COMPANY_ID,
          baseCurrency: 'USD',
          currencyScale: 2,
          fiscalYear: 2026,
          actorRole: 'owner',
          periods: ['P01', 'P02'],
          quotas: [
            {
              repCode: 'AE-US-01',
              repName: 'Maya Lin',
              segment: 'Enterprise',
              entityCode: 'HQ',
              startPeriodCode: 'P01',
              rampMonths: 3,
              monthlyQuota: '60000.00',
              attainmentRatio: '1.0000',
              bookingsByPeriod: {},
              revenueAccountCode: '4000',
              commissionAccountCode: '6300',
            },
          ],
          tiers: [
            {
              tierCode: 'T1_BASE',
              minAttainmentPct: '0.00',
              maxAttainmentPct: null,
              commissionRate: '0.0800',
            },
          ],
          availableAccounts: [
            { code: '4000', name: 'Revenue', statementLineKey: 'pl.revenue.product' },
            { code: '6300', name: 'Commissions', statementLineKey: 'pl.opex.sm' },
          ],
          computation: {
            periods: ['P01', 'P02'],
            currencyScale: 2,
            totalEffectiveQuota: '60000.00',
            totalProjectedBookings: '60000.00',
            totalCommissionAccrual: '4800.00',
            blendedAttainmentPct: '100.00',
            blendedAttainmentDisplay: '100.00%',
            totalsByPeriod: {},
            rows: [
              {
                repCode: 'AE-US-01',
                repName: 'Maya Lin',
                periodCode: 'P01',
                rampFactor: '0.3333',
                effectiveQuota: '20000.00',
                projectedBookings: '20000.00',
                attainmentPct: '100.00',
                attainmentDisplay: '100.00%',
                commissionAccrual: '1600.00',
              },
            ],
          },
        },
      }),
    );
    expect(populatedHtml).toContain('Sales Quotas &amp; Commission Accrual');
    expect(populatedHtml).toContain('100.00%');
    expect(populatedHtml).toContain('4800.00');
    expect(populatedHtml).toContain('tabular-nums');
    expect(populatedHtml).not.toContain('rounded-full');
    expect(populatedHtml).not.toContain('<h1');
  });

  it('WI-0052C: DashboardsPanel renders SaaS cohort unit economics across all 5 states without pills, extra h1s, or client arithmetic', () => {
    const baseDashboard: DashboardSummaryResponse = {
      companyId: COMPANY_ID,
      companyName: 'Aurora SaaS Corp',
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
          boardPackKey: 'statement:pnl.revenue',
          unit: 'currency',
          format: 'currency',
          basis: 'ytd',
          phase: 'M2',
          value: '120000.00',
          formattedValue: '120000.00',
          status: 'computed',
        },
      ],
      trend: [
        {
          periodCode: 'P04',
          periodNo: 4,
          fiscalYear: 2026,
          revenue: '120000.00',
          ebitda: '24000.00',
          netIncome: '18000.00',
          operatingCashFlow: '20000.00',
          endingCash: '350000.00',
          revenueBarPct: 100,
          ebitdaBarPct: 20,
          cashBarPct: 100,
          ebitdaPositive: true,
          cashPositive: true,
        },
      ],
      reportBuilder: {
        templateId: 'executive_summary',
        templateLabel: 'Executive Summary Pack',
        blockCount: 1,
        citedBlockCount: 1,
        unlinkedBlockCount: 0,
        citationCoveragePct: '100.00%',
        blocks: [
          {
            id: 'exec-rev',
            kind: 'metric',
            title: 'YTD Revenue',
            citationKey: 'pnl.revenue',
            unit: 'currency',
            value: '120000.00',
            formattedValue: '120000.00',
            status: 'computed',
            cited: true,
          },
        ],
      },
      sources: [],
    };

    const saasWorkspacePopulated: SaasWorkspaceResponse = {
      companyId: COMPANY_ID,
      baseCurrency: 'USD',
      currencyScale: 2,
      fiscalYear: 2026,
      actorRole: 'owner',
      cohorts: [
        {
          cohortMonth: '2026-01',
          periodCode: 'P04',
          startingArr: '100000.00',
          expansionArr: '15000.00',
          contractionArr: '2000.00',
          churnArr: '3000.00',
          endingArr: '110000.00',
          startingLogos: 20,
          newLogos: 4,
          churnedLogos: 1,
        },
      ],
      financialContext: {
        smExpense: '20000.00',
        priorQuarterSmSpend: '18000.00',
        priorArr: '100000.00',
        grossMarginPct: '80.00',
        fcfMarginPct: '15.00',
      },
      summary: {
        hasData: true,
        currencyScale: 2,
        latestPeriodCode: 'P04',
        totalEndingArr: '110000.00',
        netNewArr: '10000.00',
        nrrPct: '110.00',
        grrPct: '95.00',
        logoChurnPct: '5.00',
        cac: '5000.00',
        ltv: '80000.00',
        ltvToCac: '16.00',
        magicNumber: '2.22',
        ruleOf40: '25.00',
        periods: [],
      },
      evaluatedKpis: [
        {
          key: 'saas.arr',
          label: 'Ending ARR',
          category: 'saas',
          formula: 'SUM(endingArr)',
          sourceKeys: ['saas_cohort_fact'],
          boardPackKey: 'saas:saas.arr',
          unit: 'currency',
          format: 'currency',
          basis: 'point_in_time',
          phase: 'M3',
          value: '110000.00',
          formattedValue: '110000.00',
          status: 'computed',
        },
        {
          key: 'saas.nrr_pct',
          label: 'Net Revenue Retention (NRR %)',
          category: 'saas',
          formula: '(retainedEndingArr / startingArr) * 100',
          sourceKeys: ['saas_cohort_fact'],
          boardPackKey: 'saas:saas.nrr_pct',
          unit: 'percent',
          format: 'percent',
          basis: 'point_in_time',
          phase: 'M3',
          value: '110.00',
          formattedValue: '110.00%',
          status: 'computed',
        },
        {
          key: 'saas.cac',
          label: 'CAC',
          category: 'saas',
          formula: 'smExpense / newLogos',
          sourceKeys: ['saas_cohort_fact', 'pl.opex.sm'],
          boardPackKey: 'saas:saas.cac',
          unit: 'currency',
          format: 'currency',
          basis: 'ytd',
          phase: 'M3',
          value: '5000.00',
          formattedValue: '5000.00',
          status: 'computed',
        },
      ],
    };

    const populatedHtml = renderToStaticMarkup(
      createElement(DashboardsPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        periodCode: 'P04',
        dashboard: baseDashboard,
        loadState: 'idle',
        loadError: null,
        templateId: 'executive_summary',
        onChangeTemplate: noop,
        onRetry: noop,
        onOpenImport: noop,
        initialSaasWorkspace: saasWorkspacePopulated,
      }),
    );
    expect(populatedHtml).toContain('SaaS Cohort Retention &amp; Unit Economics');
    expect(populatedHtml).toContain('Ending ARR 110000.00');
    expect(populatedHtml).toContain('110.00%');
    expect(populatedHtml).toContain('5000.00');
    expect(populatedHtml).toContain('Add Cohort Row');
    expect(populatedHtml).toContain('Save Cohorts');
    expect(populatedHtml).toContain('tabular-nums');
    expect(populatedHtml).not.toContain('rounded-full');
    expect(populatedHtml).not.toContain('<h1');

    const viewerPartialHtml = renderToStaticMarkup(
      createElement(DashboardsPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        periodCode: 'P04',
        dashboard: baseDashboard,
        loadState: 'idle',
        loadError: null,
        templateId: 'executive_summary',
        onChangeTemplate: noop,
        onRetry: noop,
        onOpenImport: noop,
        initialSaasWorkspace: {
          ...saasWorkspacePopulated,
          actorRole: 'viewer',
          evaluatedKpis: [
            {
              key: 'saas.cac',
              label: 'CAC',
              category: 'saas',
              formula: 'smExpense / newLogos',
              sourceKeys: ['saas_cohort_fact', 'pl.opex.sm'],
              boardPackKey: 'saas:saas.cac',
              unit: 'currency',
              format: 'currency',
              basis: 'ytd',
              phase: 'M3',
              value: null,
              formattedValue: 'n/m',
              status: 'nm',
            },
          ],
        },
      }),
    );
    expect(viewerPartialHtml).toContain('read-only access');
    expect(viewerPartialHtml).toContain('n/m denominator &lt;= 0');
    expect(viewerPartialHtml).not.toContain('Save Cohorts');
    expect(viewerPartialHtml).not.toContain('rounded-full');

    const emptyCohortsHtml = renderToStaticMarkup(
      createElement(DashboardsPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        periodCode: 'P04',
        dashboard: baseDashboard,
        loadState: 'idle',
        loadError: null,
        templateId: 'executive_summary',
        onChangeTemplate: noop,
        onRetry: noop,
        onOpenImport: noop,
        initialSaasWorkspace: {
          ...saasWorkspacePopulated,
          cohorts: [],
          evaluatedKpis: [
            {
              key: 'saas.arr',
              label: 'Ending ARR',
              category: 'saas',
              formula: 'SUM(endingArr)',
              sourceKeys: ['saas_cohort_fact'],
              boardPackKey: 'saas:saas.arr',
              unit: 'currency',
              format: 'currency',
              basis: 'point_in_time',
              phase: 'M3',
              value: null,
              formattedValue: 'not planned',
              status: 'not_planned',
            },
          ],
        },
      }),
    );
    expect(emptyCohortsHtml).toContain('no cohort data');
    expect(emptyCohortsHtml).toContain('Add First Cohort Row');

    const loadingSaasHtml = renderToStaticMarkup(
      createElement(DashboardsPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        periodCode: 'P04',
        dashboard: baseDashboard,
        loadState: 'idle',
        loadError: null,
        templateId: 'executive_summary',
        onChangeTemplate: noop,
        onRetry: noop,
        onOpenImport: noop,
        forcedSaasState: 'loading',
      }),
    );
    expect(loadingSaasHtml).toContain('Evaluating SaaS cohorts and unit economics');

    const errorSaasHtml = renderToStaticMarkup(
      createElement(DashboardsPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        periodCode: 'P04',
        dashboard: baseDashboard,
        loadState: 'idle',
        loadError: null,
        templateId: 'executive_summary',
        onChangeTemplate: noop,
        onRetry: noop,
        onOpenImport: noop,
        forcedSaasState: 'error',
      }),
    );
    expect(errorSaasHtml).toContain('SAAS_LOAD_FAILED');
  });

  it('WI-0053C: ProfitabilityPanel renders loading, empty, error, partial unallocated/viewer, and populated ranking states without pills or extra h1s', () => {
    const baseWorkspace: ProfitabilityWorkspaceResponse = {
      companyId: COMPANY_ID,
      baseCurrency: 'USD',
      currencyScale: 2,
      fiscalYear: 2026,
      throughPeriodCode: 'P04',
      actorRole: 'owner',
      rules: [
        {
          ruleKey: 'shared_ga',
          dimensionType: 'project',
          sourceAccountPattern: '62*',
          allocationMethod: 'revenue_share',
          poolAmountOverride: null,
          active: true,
        },
      ],
      availableOverheadAccounts: [
        { code: '6200', name: 'Shared G&A Pool', statementLineKey: 'pl.opex.ga', balance: '100.00' },
        { code: '6500', name: 'Corporate Facilities', statementLineKey: 'pl.opex.ga', balance: '50.00' },
      ],
      totalGlOverheadPool: '150.00',
    };

    const sampleReport: ProfitabilityReport = {
      dimensionType: 'project',
      currencyScale: 2,
      totalRevenue: '300.00',
      totalDirectCost: '90.00',
      totalGrossContribution: '210.00',
      totalPoolAmount: '100.00',
      totalAllocatedOverhead: '100.00',
      totalNetContribution: '110.00',
      allocationTieOutDelta: '0.00',
      tieOutValid: true,
      glOverheadPoolTotal: '150.00',
      unallocatedGlOverhead: '50.00',
      poolBreakdowns: [
        {
          ruleKey: 'shared_ga',
          sourceAccountPattern: '62*',
          allocationMethod: 'revenue_share',
          poolAmount: '100.00',
          allocatedTotal: '100.00',
          tieOutDelta: '0.00',
          tieOutValid: true,
        },
      ],
      rows: [
        {
          dimensionValue: 'PRJ-A',
          revenue: '100.00',
          directCost: '20.00',
          grossContribution: '80.00',
          grossMarginPct: '80.00',
          grossMarginDisplay: '80.00%',
          allocatedOverhead: '33.34',
          allocatedByRule: { shared_ga: '33.34' },
          netContribution: '46.66',
          netMarginPct: '46.66',
          netMarginDisplay: '46.66%',
          rank: 1,
        },
      ],
    };

    const loadingHtml = renderToStaticMarkup(
      createElement(ProfitabilityPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        periodCode: 'P04',
        fiscalYear: 2026,
        forcedState: 'loading',
      }),
    );
    expect(loadingHtml).toContain('Loading dimensional profitability');

    const errorHtml = renderToStaticMarkup(
      createElement(ProfitabilityPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        periodCode: 'P04',
        fiscalYear: 2026,
        forcedState: 'error',
      }),
    );
    expect(errorHtml).toContain('PROFITABILITY_LOAD_FAILED');

    const emptyHtml = renderToStaticMarkup(
      createElement(ProfitabilityPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        periodCode: 'P04',
        fiscalYear: 2026,
        forcedState: 'empty',
        initialWorkspace: {
          ...baseWorkspace,
          rules: [],
          availableOverheadAccounts: [],
          totalGlOverheadPool: '0.00',
        },
      }),
    );
    expect(emptyHtml).toContain('Add First Allocation Rule');

    const populatedHtml = renderToStaticMarkup(
      createElement(ProfitabilityPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        periodCode: 'P04',
        fiscalYear: 2026,
        initialWorkspace: baseWorkspace,
        initialReport: sampleReport,
      }),
    );
    expect(populatedHtml).toContain('Dimensional Profitability &amp; Overhead Allocation');
    expect(populatedHtml).toContain('Tie-out verified');
    expect(populatedHtml).toContain('Unallocated GL overhead reconciliation: 50.00 of 150.00');
    expect(populatedHtml).toContain('PRJ-A');
    expect(populatedHtml).toContain('33.34');
    expect(populatedHtml).toContain('46.66%');
    expect(populatedHtml).toContain('Save Rules');
    expect(populatedHtml).toContain('tabular-nums');
    expect(populatedHtml).not.toContain('rounded-full');
    expect(populatedHtml).not.toContain('<h1');

    const viewerHtml = renderToStaticMarkup(
      createElement(ProfitabilityPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        periodCode: 'P04',
        fiscalYear: 2026,
        initialWorkspace: { ...baseWorkspace, actorRole: 'viewer' },
      }),
    );
    expect(viewerHtml).toContain('read-only rule access');
    expect(viewerHtml).not.toContain('Save Rules');
    expect(viewerHtml).not.toContain('rounded-full');
  });

  it('renders WI-0054C LongRangePlanPanel across all 5 UI states, 3-5Yr horizon toggle, cited MD&A tokens, and zero pills', () => {
    const openingBs = {
      baseFiscalYear: 2026,
      baseRevenue: '1000.00',
      cash: '200.00',
      workingCapital: '100.00',
      grossPpe: '500.00',
      accumDepr: '100.00',
      debt: '200.00',
      commonStock: '300.00',
      retainedEarnings: '200.00',
    };
    const assumptions = [2027, 2028, 2029].map((fiscalYear) => ({
      fiscalYear,
      revenueGrowthRate: '0.10',
      cogsPctRevenue: '0.40',
      opexPctRevenue: '0.30',
      depreciationPctGrossPpe: '0.10',
      interestRate: '0.05',
      taxRate: '0.25',
      workingCapitalPctRevenue: '0.10',
      capexPctRevenue: '0.08',
      netDebtIssuance: '0.00',
      equityIssuance: '0.00',
      dividends: '0.00',
    }));
    const activePlan = {
      id: '8ba7b810-9dad-11d1-80b4-00c04fd430c8',
      planName: '3Yr Strategic Case',
      horizonYears: 3 as const,
      status: 'draft' as const,
      openingBalanceSheet: openingBs,
      assumptions,
      approvedBy: null,
      approvedAt: null,
      updatedAt: '2026-11-30T00:00:00.000Z',
      evaluation: {
        planName: '3Yr Strategic Case',
        horizonYears: 3 as const,
        currencyScale: 2 as const,
        allYearsArticulate: true,
        totalCumulativeRevenue: '3641.00',
        totalCumulativeEbitda: '1092.30',
        totalCumulativeFreeCashFlow: '566.54',
        terminalEndingCash: '696.18',
        terminalNetPpe: '472.24',
        terminalRetainedEarnings: '757.52',
        revenueCagrPct: '10.00',
        revenueCagrDisplay: '10.00%',
        years: [
          {
            fiscalYear: 2027,
            revenue: '1100.00',
            cogs: '440.00',
            grossProfit: '660.00',
            opex: '330.00',
            ebitda: '330.00',
            depreciation: '50.00',
            ebit: '280.00',
            interestExpense: '10.00',
            ebt: '270.00',
            taxExpense: '67.50',
            netIncome: '202.50',
            operatingCashFlow: '242.50',
            investingCashFlow: '-88.00',
            financingCashFlow: '0.00',
            netChangeInCash: '154.50',
            freeCashFlow: '154.50',
            openingCash: '200.00',
            endingCash: '354.50',
            workingCapital: '110.00',
            grossPpe: '588.00',
            accumDepr: '150.00',
            netPpe: '438.00',
            totalAssets: '902.50',
            debt: '200.00',
            totalLiabilities: '200.00',
            commonStock: '300.00',
            retainedEarnings: '402.50',
            totalEquity: '702.50',
            imbalance: '0.00',
            articulationValid: true,
          },
        ],
        mdaBridge: [
          {
            stepKey: 'rev_bridge_2027',
            fiscalYear: 2027,
            label: 'FY2027 Revenue Expansion & Operating Bridge',
            deltaAmount: '100.00',
            endingValue: '1100.00',
            citationToken: '[cite:lrp:year:2027:revenue]',
            sentence:
              'FY2027 revenue moves +100.00 to 1100.00 [cite:lrp:year:2027:revenue], generating EBITDA of 330.00 [cite:lrp:year:2027:ebitda].',
          },
        ],
      },
    };
    const workspace: LrpWorkspaceResponse = {
      companyId: COMPANY_ID,
      baseCurrency: 'USD',
      currencyScale: 2,
      actorRole: 'owner',
      activePlan,
      defaultOpeningBalanceSheet: openingBs,
    };

    const loadingHtml = renderToStaticMarkup(
      createElement(LongRangePlanPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        forcedState: 'loading',
      }),
    );
    expect(loadingHtml).toContain('Loading 3-5Yr Long-Range Plan');

    const errorHtml = renderToStaticMarkup(
      createElement(LongRangePlanPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        forcedState: 'error',
      }),
    );
    expect(errorHtml).toContain('LRP_LOAD_FAILED');

    const emptyHtml = renderToStaticMarkup(
      createElement(LongRangePlanPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        forcedState: 'empty',
        initialWorkspace: { ...workspace, activePlan: null },
      }),
    );
    expect(emptyHtml).toContain('Create 3–5Yr Long-Range Plan');

    const populatedHtml = renderToStaticMarkup(
      createElement(LongRangePlanPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        initialWorkspace: workspace,
      }),
    );
    expect(populatedHtml).toContain('3Yr');
    expect(populatedHtml).toContain('4Yr');
    expect(populatedHtml).toContain('5Yr');
    expect(populatedHtml).toContain('A - (L+E) = 0.00');
    expect(populatedHtml).toContain('[cite:lrp:year:2027:revenue]');
    expect(populatedHtml).toContain('excluded from Board Pack exports until approved');
    expect(populatedHtml).toContain('Save &amp; Compute LRP');
    expect(populatedHtml).toContain('Approve LRP');
    expect(populatedHtml).toContain('tabular-nums');
    expect(populatedHtml).not.toContain('rounded-full');
    expect(populatedHtml).not.toContain('<h1');

    const viewerHtml = renderToStaticMarkup(
      createElement(LongRangePlanPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        initialWorkspace: { ...workspace, actorRole: 'viewer' },
      }),
    );
    expect(viewerHtml).toContain('read-only access');
    expect(viewerHtml).not.toContain('Save &amp; Compute LRP');
    expect(viewerHtml).not.toContain('Approve LRP');
    expect(viewerHtml).not.toContain('rounded-full');
  });

  it('WI-0056C: renders stored multi-hop lineage breadcrumbs and batch hash inside Drill-to-Source while keeping #DRILL invariant', () => {
    const batchId = '22222222-2222-4222-8222-222222222222';
    const syncRunId = '33333333-3333-4333-8333-333333333333';
    const sourceHash = 'a1b2c3d4e5f60708091011121314151617181920212223242526272829303132';

    const report: TrialBalancePayload = {
      companyId: COMPANY_ID,
      throughPeriodCode: 'P04',
      rows: [
        {
          accountId: '44444444-4444-4444-8444-444444444444',
          code: '4000',
          name: 'Product Revenue',
          type: 'revenue',
          normalSide: 'credit',
          statementLineKey: 'pl.revenue.product',
          totalDebit: '0.00',
          totalCredit: '1250.50',
          naturalActivity: '1250.50',
          sheetContribution: '1250.50',
        },
      ],
      totalDebit: '1250.50',
      totalCredit: '1250.50',
      isBalanced: true,
      unbalancedEntryIds: [],
      sources: [
        {
          batchId,
          sourceFilename: 'netsuite_sync.csv',
          sourceHash,
          importedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    };

    const drill: AccountDrilldownPayload = {
      companyId: COMPANY_ID,
      accountCode: '4000',
      accountName: 'Product Revenue',
      throughPeriodCode: 'P04',
      rows: [
        {
          entryId: '55555555-5555-4555-8555-555555555555',
          entryDate: '2026-04-14',
          sourceRef: 'NS-LIN-1',
          periodCode: 'P04',
          debit: '0.00',
          credit: '1250.50',
          batchId,
          sourceFilename: 'netsuite_sync.csv',
          sourceHash,
          rowNo: 2,
          rawCells: ['NS-LIN-1', '2026-04-14', 'NS-REV-400', 'Product sales', '0.00', '1250.50'],
        },
      ],
      totalDebit: '0.00',
      totalCredit: '1250.50',
      naturalActivity: '1250.50',
    };

    const lineage: StatementLineLineageGraph = {
      companyId: COMPANY_ID,
      statementLineKey: 'pl.revenue.product',
      throughPeriodCode: 'P04',
      fiscalYear: 2026,
      currency: 'USD',
      totalAmount: '1250.50',
      lineageMatched: true,
      nodes: [],
      edges: [],
      breadcrumbs: [
        {
          depth: 0,
          kind: 'import_batch',
          nodeKey: `import_batch:${batchId}`,
          label: 'Batch netsuite_sync.csv',
          sourceHash,
          connectorSystem: 'netsuite',
          batchId,
          periodCode: 'P04',
          accountCode: null,
          amount: '1250.50',
          detail: 'SHA-256 a1b2c3d4e5f6…',
        },
        {
          depth: 1,
          kind: 'connector_sync',
          nodeKey: `connector_sync:${syncRunId}`,
          label: 'Connector Sync · netsuite',
          sourceHash,
          connectorSystem: 'netsuite',
          batchId,
          periodCode: 'P04',
          accountCode: null,
          amount: '1250.50',
          detail: `Sync run ${syncRunId}`,
        },
        {
          depth: 2,
          kind: 'coa_mapping',
          nodeKey: 'coa_mapping:66666666-6666-4666-8666-666666666666',
          label: 'CoA Mapping (NS-REV-400 -&gt; 4000)',
          sourceHash: null,
          connectorSystem: null,
          batchId,
          periodCode: 'P04',
          accountCode: '4000',
          amount: '1250.50',
          detail: '1 mapped posting(s)',
        },
        {
          depth: 3,
          kind: 'gl_entry',
          nodeKey: 'gl_entry:55555555-5555-4555-8555-555555555555',
          label: '1 GL posting line(s)',
          sourceHash,
          connectorSystem: 'netsuite',
          batchId,
          periodCode: 'P04',
          accountCode: '4000',
          amount: '1250.50',
          detail: 'Entries through P04',
        },
        {
          depth: 4,
          kind: 'statement_line',
          nodeKey: 'statement_line:pl.revenue.product',
          label: 'pl.revenue.product',
          sourceHash: null,
          connectorSystem: null,
          batchId: null,
          periodCode: 'P04',
          accountCode: null,
          amount: '1250.50',
          detail: 'Statement roll-forward total 1250.50 USD',
        },
      ],
      upstreamBatches: [
        {
          batchId,
          sourceFilename: 'netsuite_sync.csv',
          sourceHash,
          syncRunId,
          sourceSystem: 'netsuite',
        },
      ],
    };

    const loadingHtml = renderToStaticMarkup(
      createElement(ActualsGrid, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        currency: 'USD',
        periodCount: 12,
        onNavigate: noop,
        forcedState: 'loading',
      }),
    );
    expect(loadingHtml).toContain('Loading the paged trial balance');

    const errorHtml = renderToStaticMarkup(
      createElement(ActualsGrid, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        currency: 'USD',
        periodCount: 12,
        onNavigate: noop,
        forcedState: 'error',
      }),
    );
    expect(errorHtml).toContain('MODEL_VERSION_LOCKED');

    const emptyLineageHtml = renderToStaticMarkup(
      createElement(ActualsGrid, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        currency: 'USD',
        periodCount: 12,
        onNavigate: noop,
        initialReport: report,
        initialSelectedCode: '4000',
        initialDrill: drill,
        initialLineage: { ...lineage, lineageMatched: false, totalAmount: '0.00', breadcrumbs: [], upstreamBatches: [] },
      }),
    );
    expect(emptyLineageHtml).toContain('No stored multi-hop lineage trace was recorded');
    expect(emptyLineageHtml).toContain('Server totals tie to the grid row');

    const partialWarningHtml = renderToStaticMarkup(
      createElement(ActualsGrid, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        currency: 'USD',
        periodCount: 12,
        onNavigate: noop,
        initialReport: report,
        initialSelectedCode: '4000',
        initialDrill: drill,
        initialLineageError: 'TENANT_FORBIDDEN: scoped',
      }),
    );
    expect(partialWarningHtml).toContain('Lineage trace partial warning');
    expect(partialWarningHtml).toContain('TENANT_FORBIDDEN');

    const populatedHtml = renderToStaticMarkup(
      createElement(ActualsGrid, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        currency: 'USD',
        periodCount: 12,
        onNavigate: noop,
        initialReport: report,
        initialSelectedCode: '4000',
        initialDrill: drill,
        initialLineage: lineage,
      }),
    );
    expect(populatedHtml).toContain('Data lineage breadcrumbs');
    expect(populatedHtml).toContain('Batch netsuite_sync.csv');
    expect(populatedHtml).toContain('Connector Sync · netsuite');
    expect(populatedHtml).toContain('pl.revenue.product');
    expect(populatedHtml).toContain('sha256 a1b2c3d4e5f6…');
    expect(populatedHtml).toContain('Server totals tie to the grid row: debit 0.00, credit 1250.50.');
    expect(populatedHtml).toContain('tabular-nums');
    expect(populatedHtml).not.toContain('rounded-full');
    expect(populatedHtml).not.toContain('<h1');

    const drillMismatchHtml = renderToStaticMarkup(
      createElement(ActualsGrid, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        currency: 'USD',
        periodCount: 12,
        onNavigate: noop,
        initialReport: report,
        initialSelectedCode: '4000',
        initialDrill: { ...drill, totalCredit: '999.00' },
        initialLineage: lineage,
      }),
    );
    expect(drillMismatchHtml).toContain('#DRILL — the contributing rows do not tie back to the grid row');
    expect(drillMismatchHtml).toContain('sha256 a1b2c3d4e5f6…');
  });

  it('WI-0057B & WI-0058B: renders Excel & Google Sheets SpreadsheetAddinPanel across loading, empty, error, partial read-only, conflict, and populated states with adapter artifacts', () => {
    const scenarioId = '22222222-2222-4222-8222-222222222222';
    const planVersionId = '33333333-3333-4333-8333-333333333333';

    const loadingHtml = renderToStaticMarkup(
      createElement(SpreadsheetAddinPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        fiscalYear: 2026,
        forcedState: 'loading',
      }),
    );
    expect(loadingHtml).toContain('Loading Excel two-way workbook bridge from the server');

    const emptyHtml = renderToStaticMarkup(
      createElement(SpreadsheetAddinPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        fiscalYear: 2026,
        forcedState: 'empty',
      }),
    );
    expect(emptyHtml).toContain('No editable planning scenario workbook is ready for Excel sync yet');
    expect(emptyHtml).toContain('Import a Budget in Import Wizard');

    const errorHtml = renderToStaticMarkup(
      createElement(SpreadsheetAddinPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        fiscalYear: 2026,
        forcedState: 'error',
      }),
    );
    expect(errorHtml).toContain('SPREADSHEET_BRIDGE_UNAVAILABLE');
    expect(errorHtml).toContain('Retry');

    const populatedWorkbook: SpreadsheetPullResponse = {
      companyId: COMPANY_ID,
      source: 'excel',
      fiscalYear: 2026,
      baseCurrency: 'USD',
      currencyScale: 2,
      scenarioId,
      scenarioName: 'Excel Plan 2026',
      scenarioKind: 'budget',
      scenarioStatus: 'draft',
      planVersionId,
      versionNo: 1,
      lockedAt: null,
      isEditable: true,
      availableScenarios: ['Excel Plan 2026'],
      periods: ['P01', 'P02'],
      cells: [
        {
          canonicalKey: '4000::P01',
          accountCode: '4000',
          accountName: 'Revenue',
          statementLineKey: 'pl.revenue.service',
          periodCode: 'P01',
          periodLockStatus: 'open',
          amount: '10000.00',
          readOnly: false,
        },
        {
          canonicalKey: '4000::P02',
          accountCode: '4000',
          accountName: 'Revenue',
          statementLineKey: 'pl.revenue.service',
          periodCode: 'P02',
          periodLockStatus: 'hard_closed',
          amount: '12000.00',
          readOnly: true,
        },
      ],
    };

    const excelPartialHtml = renderToStaticMarkup(
      createElement(SpreadsheetAddinPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        fiscalYear: 2026,
        initialMode: 'excel',
        initialWorkbook: populatedWorkbook,
        initialConflict: {
          code: 'MODEL_VERSION_LOCKED',
          message: 'Stale version 1: server is now on version 2.',
          localVersionNo: 1,
          serverVersionNo: 2,
          blockedPeriodCode: null,
        },
      }),
    );
    expect(excelPartialHtml).toContain('Excel Two-Way Add-in &amp; Office.js Bridge');
    expect(excelPartialHtml).toContain('4000::P01');
    expect(excelPartialHtml).toContain('12000.00 (read-only)');
    expect(excelPartialHtml).toContain('hard_closed');
    expect(excelPartialHtml).toContain('MODEL_VERSION_LOCKED');
    expect(excelPartialHtml).toContain('Reload Latest Version');
    expect(excelPartialHtml).toContain('tabular-nums');
    expect(excelPartialHtml).not.toContain('rounded-full');
    expect(excelPartialHtml).not.toContain('<h1');

    const sheetsHtml = renderToStaticMarkup(
      createElement(SpreadsheetAddinPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        fiscalYear: 2026,
        initialMode: 'sheets',
        initialWorkbook: {
          ...populatedWorkbook,
          source: 'sheets',
          scenarioName: 'Sheets Plan 2026',
          isEditable: false,
          scenarioStatus: 'locked',
          lockedAt: '2026-12-01T00:00:00.000Z',
          cells: populatedWorkbook.cells.map((c) => ({ ...c, readOnly: true })),
        },
      }),
    );
    expect(sheetsHtml).toContain('Google Sheets Two-Way Add-on &amp; Apps Script Bridge');
    expect(sheetsHtml).toContain('Download Code.gs');
    expect(sheetsHtml).toContain('All cells are read-only in Google Sheets');
    expect(sheetsHtml).not.toContain('rounded-full');

    const manifestXml = buildExcelOfficeManifestXml({
      originUrl: 'https://fpa.example.com',
      companyId: COMPANY_ID,
    });
    expect(manifestXml).toContain('<OfficeApp');
    expect(manifestXml).toContain(`/model-grid?tab=planning&amp;bridge=excel&amp;companyId=${COMPANY_ID}`);

    const appsScript = buildGoogleAppsScriptAdapter({
      apiBaseUrl: 'https://fpa.example.com',
      companyId: COMPANY_ID,
      scenarioName: 'Sheets Plan 2026',
      fiscalYear: 2026,
    });
    expect(appsScript).toContain('function pullOneFpaPlan');
    expect(appsScript).toContain('function pushOneFpaEdits');
    expect(appsScript).toContain("'/spreadsheets/sheets/push'");
    expect(appsScript).toContain("'Idempotency-Key': key");
  });

  it('WI-0097B: offers a zero-admin HKCU desktop Excel sideloader and refuses a non-loopback origin', () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(SpreadsheetAddinPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        fiscalYear: 2026,
        forcedState: 'empty',
      }),
    );
    // The section is present in both the empty and populated layouts, with the HKCU promise stated.
    expect(emptyHtml).toContain('Local Desktop Excel Sideloader (HKCU)');
    expect(emptyHtml).toContain('no administrator rights, no UAC');
    expect(emptyHtml).toContain('Prepare local Excel manifest');
    expect(emptyHtml).not.toContain('rounded-full');
    expect(emptyHtml.match(/<h1/g) ?? []).toHaveLength(0);

    const populated: SpreadsheetPullResponse = {
      companyId: COMPANY_ID,
      source: 'excel',
      fiscalYear: 2026,
      baseCurrency: 'USD',
      currencyScale: 2,
      scenarioId: '22222222-2222-4222-8222-222222222222',
      scenarioName: 'Desktop Plan 2026',
      scenarioKind: 'budget',
      scenarioStatus: 'draft',
      planVersionId: '33333333-3333-4333-8333-333333333333',
      versionNo: 1,
      lockedAt: null,
      isEditable: true,
      availableScenarios: ['Desktop Plan 2026'],
      periods: ['P01'],
      cells: [
        {
          canonicalKey: '4000::P01',
          accountCode: '4000',
          accountName: 'Revenue',
          statementLineKey: 'pl.revenue.service',
          periodCode: 'P01',
          periodLockStatus: 'open',
          amount: '10000.00',
          readOnly: false,
        },
      ],
    };
    const populatedHtml = renderToStaticMarkup(
      createElement(SpreadsheetAddinPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        fiscalYear: 2026,
        initialWorkbook: populated,
      }),
    );
    expect(populatedHtml).toContain('Local Desktop Excel Sideloader (HKCU)');
    expect(populatedHtml).toContain('http://127.0.0.1');
    expect(populatedHtml).not.toContain('rounded-full');
    expect(populatedHtml.match(/<h1/g) ?? []).toHaveLength(0);
  });

  it('WI-0060C: renders MonteCarloPanel across loading, empty, error, partial zero-volatility, and oracle-populated states with disclosure and zero pills', () => {
    const loadingHtml = renderToStaticMarkup(
      createElement(MonteCarloPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        fiscalYear: 2026,
        periods: ['2026-01', '2026-02'],
        forcedState: 'loading',
      }),
    );
    expect(loadingHtml).toContain('role="status"');
    expect(loadingHtml).toContain('aria-busy="true"');
    expect(loadingHtml).toContain('Loading persisted Monte Carlo simulation runs');

    const emptyHtml = renderToStaticMarkup(
      createElement(MonteCarloPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        fiscalYear: 2026,
        periods: ['2026-01', '2026-02'],
        forcedState: 'empty',
      }),
    );
    expect(emptyHtml).toContain('Simulated Assumption Distribution');
    expect(emptyHtml).toContain('Configure Seeded Simulation');
    expect(emptyHtml).not.toContain('rounded-full');
    expect(emptyHtml).not.toContain('<h1');

    const errorHtml = renderToStaticMarkup(
      createElement(MonteCarloPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        fiscalYear: 2026,
        periods: ['2026-01', '2026-02'],
        forcedState: 'error',
      }),
    );
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain('SIMULATION_LOAD_FAILED');
    expect(errorHtml).toContain('Retry');

    const oracleRun: PersistedSimulationRun = {
      runId: '77777777-7777-4777-8777-777777777777',
      companyId: COMPANY_ID,
      jobId: '88888888-8888-4888-8888-888888888888',
      fiscalYear: 2026,
      scenarioName: 'FY26 Base',
      idempotencyKey: 'mc-seed42-iter10',
      status: 'completed',
      progressPct: 100,
      createdBy: '99999999-9999-4999-8999-999999999999',
      createdAt: '2026-12-04T00:00:00.000Z',
      completedAt: '2026-12-04T00:00:01.000Z',
      disclosure: 'Simulated Assumption Distribution',
      seed: 42,
      iterationCount: 10,
      currencyScale: 2,
      targetAccountCode: null,
      baseOutcome: '2400.00',
      percentiles: {
        min: '2000.74',
        p10: '2127.86',
        p50: '2353.62',
        p90: '2690.70',
        max: '2695.56',
        mean: '2376.14',
        spreadP90P10: '562.84',
      },
      tornadoRows: [
        {
          driverKey: 'rev.product',
          accountCode: 'pl.revenue.product',
          assumptionLabel: 'Monthly Product Revenue',
          parameter: 'amount',
          lowFactor: '0.800000',
          highFactor: '1.200000',
          lowOutput: '2000.00',
          baseOutput: '2400.00',
          highOutput: '2800.00',
          swingRange: '800.00',
        },
        {
          driverKey: 'opex.ga',
          accountCode: 'pl.opex.ga',
          assumptionLabel: 'Monthly G&A Spend',
          parameter: 'amount',
          lowFactor: '0.900000',
          highFactor: '1.100000',
          lowOutput: '2360.00',
          baseOutput: '2400.00',
          highOutput: '2440.00',
          swingRange: '80.00',
        },
      ],
      histogramBuckets: [
        { bucketIndex: 0, fromInclusive: '2000.74', toInclusive: '2348.15', count: 5 },
        { bucketIndex: 1, fromInclusive: '2348.15', toInclusive: '2695.56', count: 5 },
      ],
      resultChecksum: 'b'.repeat(64),
    };

    const populatedHtml = renderToStaticMarkup(
      createElement(MonteCarloPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        fiscalYear: 2026,
        periods: ['2026-01', '2026-02'],
        initialRuns: [oracleRun],
        initialActiveRun: oracleRun,
      }),
    );
    expect(populatedHtml).toContain('Simulated Assumption Distribution');
    expect(populatedHtml).toContain('Seed 42');
    expect(populatedHtml).toContain('10 runs');
    expect(populatedHtml).toContain('2400.00');
    expect(populatedHtml).toContain('2127.86');
    expect(populatedHtml).toContain('2353.62');
    expect(populatedHtml).toContain('2690.70');
    expect(populatedHtml).toContain('562.84');
    expect(populatedHtml).toContain('rev.product');
    expect(populatedHtml).toContain('800.00');
    expect(populatedHtml).toContain('opex.ga');
    expect(populatedHtml).toContain('80.00');
    expect(populatedHtml).toContain('tabular-nums');
    expect(populatedHtml).not.toContain('rounded-full');
    expect(populatedHtml).not.toContain('<h1');

    const zeroVolatilityRun: PersistedSimulationRun = {
      ...oracleRun,
      percentiles: {
        ...oracleRun.percentiles,
        min: '2400.00',
        p10: '2400.00',
        p50: '2400.00',
        p90: '2400.00',
        max: '2400.00',
        mean: '2400.00',
        spreadP90P10: '0.00',
      },
    };
    const partialHtml = renderToStaticMarkup(
      createElement(MonteCarloPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        fiscalYear: 2026,
        periods: ['2026-01', '2026-02'],
        initialRuns: [zeroVolatilityRun],
        initialActiveRun: zeroVolatilityRun,
      }),
    );
    expect(partialHtml).toContain('Zero volatility in current assumption bounds');
    expect(partialHtml).not.toContain('rounded-full');
  });

  it('WI-0071 (STATE3): rolls back optimistic plan draft on MODEL_VERSION_LOCKED and disables edits offline', () => {
    const rollback = resolveOptimisticConflictRollback({
      draftValue: '150000.00',
      serverValue: '125000.00',
      errorCode: 'MODEL_VERSION_LOCKED',
    });
    expect(rollback.conflictDetected).toBe(true);
    expect(rollback.value).toBe('125000.00');
    expect(rollback.notice).toContain('MODEL_VERSION_LOCKED');

    const nonConflict = resolveOptimisticConflictRollback({
      draftValue: '150000.00',
      serverValue: '125000.00',
      errorCode: 'OK',
    });
    expect(nonConflict.conflictDetected).toBe(false);
    expect(nonConflict.value).toBe('150000.00');

    const offline = resolveOfflineMutationGuard(false);
    expect(offline.allowed).toBe(false);
    expect(offline.message).toContain('Offline — read-only cached view; edits disabled');
    expect(resolveOfflineMutationGuard(true).allowed).toBe(true);
  });

  it('FIX-10 (NEON-030): implements WAI-ARIA tablist roles, roving tabIndex, aria-controls, and keyboard navigation on SpreadsheetAddinPanel, ModelGridPage, and StatementsPage', () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(SpreadsheetAddinPanel, {
        companyId: COMPANY_ID,
        authToken: 'tok',
        fiscalYear: 2026,
        forcedState: 'empty',
      }),
    );
    expect(emptyHtml).toContain('role="tablist"');
    expect(emptyHtml).toContain('id="spreadsheet-tab-excel"');
    expect(emptyHtml).toContain('aria-controls="spreadsheet-bridge-panel"');
    expect(emptyHtml).toContain('tabindex="0"');
    expect(emptyHtml).toContain('id="spreadsheet-tab-sheets"');
    expect(emptyHtml).toContain('tabindex="-1"');
    expect(emptyHtml).toContain('role="tabpanel"');
    expect(emptyHtml).toContain('id="spreadsheet-bridge-panel"');
    expect(emptyHtml).toContain('aria-labelledby="spreadsheet-tab-excel"');

    for (const file of [
      'src/components/SpreadsheetAddinPanel.tsx',
      'src/pages/ModelGridPage.tsx',
      'src/pages/StatementsPage.tsx',
    ]) {
      const src = readFileSync(join(process.cwd(), file), 'utf8');
      expect(src, `${file} missing role="tablist"`).toContain('role="tablist"');
      expect(src, `${file} missing role="tabpanel"`).toContain('role="tabpanel"');
      expect(src, `${file} missing aria-controls`).toContain('aria-controls=');
      expect(src, `${file} missing ArrowRight handler`).toContain('ArrowRight');
      expect(src, `${file} missing ArrowLeft handler`).toContain('ArrowLeft');
      expect(src, `${file} missing Home handler`).toContain('Home');
      expect(src, `${file} missing End handler`).toContain('End');
    }
  });

  it('WI-0107B: renders SensitivitySlidersPanel with range sliders and server-computed baseline, shocked, and delta figures cleanly', () => {
    const vec = polishOracle.sensitivitySliderVectors[0]!;
    const html = renderToStaticMarkup(
      createElement(SensitivitySlidersPanel, {
        currency: 'USD',
        revShockPct: vec.revenueShockPct,
        cogsShockPct: vec.cogsShockPct,
        busy: null,
        preview: {
          fiscalYear: 2026,
          currencyScale: 2,
          periods: vec.periods,
          lines: [],
          baselineTotalsByAccount: vec.expectedTotalBaselineByAccount,
          totalsByAccount: vec.expectedTotalShockedByAccount,
          deltasByAccount: vec.expectedTotalDeltaByAccount,
          totalsByPeriod: { P01: '148000.00', P02: '148000.00', P03: '148000.00' },
          grandTotal: '444000.00',
        },
        error: null,
        notice: null,
        onChangeRevPct: noop,
        onChangeCogsPct: noop,
        onReset: noop,
        onPreviewImpact: noop,
        onSaveShockedScenario: noop,
      }),
    );

    expect(html).toContain('Interactive What-If Sensitivity Sliders');
    expect(html).toContain('data-testid="sensitivity-rev-slider"');
    expect(html).toContain('data-testid="sensitivity-cogs-slider"');
    expect(html).toContain('min="-50"');
    expect(html).toContain('max="50"');
    expect(html).toContain('10%');
    expect(html).toContain('-5%');
    expect(html).toContain('300000.00');
    expect(html).toContain('330000.00');
    expect(html).toContain('30000.00');
    expect(html).toContain('114000.00');
    expect(html).toContain('-6000.00');
    expect(html).toContain('Save Shocked Scenario');
    expect(html).toContain('tabular-nums');
    expect(html).not.toContain('rounded-full');
    expect(html).not.toContain('<h1');
  });
});



