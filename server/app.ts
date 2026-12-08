import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
import express, {
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import { z } from 'zod';
import { generateFiscalYears, type CalendarGenerateOptions, buildSlackSignatureBaseString, isSlackTimestampFresh, parseOmniApprovalAction, buildOmniNotificationPayload } from '../core/index.js';
import { evaluateMessyGlCsv } from '../core/import/index.js';
import { buildDesktopLoopbackExcelManifest, DesktopExcelManifestResponseSchema } from '../shared/spreadsheets.js';
import { money, serialize } from '../core/money/index.js';
import { AppError } from '../shared/errors.js';
import { evaluateSyncCheckpoint } from '../core/ops/desktopSync.js';
import { UtcInstantSchema } from '../shared/temporal.js';
import {
  CalendarPreviewRequestSchema,
  ImportPreviewRequestSchema,
  SandboxTokenRequestSchema,
  type SandboxTokenResponse,
} from '../shared/spine.js';
import {
  ChartImportRequestSchema,
  ChartImportResultSchema,
  ChartOfAccountsReportSchema,
} from '../shared/chart.js';
import {
  BudgetImportRequestSchema,
  BudgetImportResultSchema,
  BudgetReportSchema,
} from '../shared/budget.js';
import {
  CompanySetupRequestSchema,
  SessionWorkspaceResponseSchema,
  type SessionWorkspaceResponse,
} from '../shared/setup.js';
import {
  checkDesktopLoopbackChannel,
  createDesktopTokenMiddleware,
  createSessionMiddleware,
  type VerifiedIdentity,
  issueSandboxToken,
  requireSession,
  type TokenVerifier,
} from './auth/session.js';
import type { DatabaseHandle } from './db/client.js';
import type { SqlExecutor } from './db/migrate.js';
import { APP_VERSION, SCHEMA_REVISION_ID, findMissingSchemaObjects } from './db/schemaRevision.js';
import {
  ImportCommitRequestSchema,
  ImportCommitResultSchema,
  ImportPreviewReportSchema,
  CompanyImportPreviewRequestSchema,
} from '../shared/import.js';
import {
  AccountDrilldownSchema,
  FinancialStatementsSchema,
  PagedTrialBalanceReportSchema,
  TrialBalanceReportSchema,
} from '../shared/reports.js';
import { commitImport, previewImport } from './db/repositories/import.js';
import { computeEnvelopeSha256, evaluateThreeLayerSync } from '../core/ops/workspaceSync.js';
import {
  getLatestWorkspaceEnvelope,
  upsertWorkspaceEnvelope,
  listWorkspaceBackupSnapshots,
  recordWorkspaceBackupSnapshot,
  listCustomKpiDefinitions,
  upsertCustomKpiDefinitions,
} from './db/repositories/wave11Sync.js';
import { WorkspaceEnvelopeSchema, ConflictResolutionChoiceSchema } from '../shared/wave11Sync.js';
import { importChart, listChartAccounts } from './db/repositories/chart.js';
import { commitCoaMappings, getCoaMappingReport } from './db/repositories/coaMapping.js';
import { getBudget, importBudget } from './db/repositories/budget.js';
import { getBvaReport } from './db/repositories/bva.js';
import { getSsoConfig, upsertSsoConfig } from './db/repositories/sso.js';
import { listSoxRules, createSoxRule, listControlAttestations, createControlAttestation } from './db/repositories/sox.js';
import { appendAuditLog, verifyCompanyAuditLog } from './audit/index.js';
import { UpsertSsoConfigRequestSchema, VerifySsoAssertionRequestSchema } from '../shared/sso.js';
import { ApprovalMatrixRuleSchema, CreateApprovalMatrixRuleSchema, ControlAttestationSchema, CreateControlAttestationSchema } from '../shared/sox.js';
import { validateSsoConfigInput, verifySyntheticSsoAssertion } from '../core/auth/sso.js';
import { evaluateSoxApproval } from '../core/compliance/sox.js';
import { evaluateFinOpsBudget } from '../core/ops/observability.js';
import { getSubscriptionState, upsertSubscriptionState, assertCompanyEntitled, applyStripeWebhookEvent } from './db/repositories/billing.js';
import { UpsertSubscriptionRequestSchema, SubscriptionStateSchema } from '../shared/billing.js';
import { verifyStripeWebhookSignature } from './billing/stripe.js';
import { listDsrRequests, createDsrRequest, executeDsrRequest, downloadDsrExport } from './db/repositories/dsr.js';
import { getCompanyDataRegion, listResidencyEvents, logResidencyPolicyEvent } from './db/repositories/residency.js';
import { DataRegionSchema, CheckResidencyEgressRequestSchema, ResidencyPolicyEventSchema } from '../shared/residency.js';
import { evaluateRegionEgress } from '../core/compliance/residency.js';
import { listBenchmarkSeries, publishBenchmarkCohort } from './db/repositories/benchmarks.js';
import { BenchmarkCohortRequestSchema, BenchmarkCohortResultSchema } from '../shared/benchmarks.js';
import { computeBenchmarkCohort, computeManifestDigest, verifyListingManifest, validateGrantedScopes } from '../core/index.js';
import { listMarketplaceListings, createMarketplaceListing, listMarketplaceInstalls, installMarketplaceListing, uninstallMarketplaceInstall } from './db/repositories/marketplace.js';
import { CreateListingRequestSchema, InstallListingRequestSchema } from '../shared/marketplace.js';
import { listPartnerBenchmarkFeeds, ingestPartnerBenchmarkFeed } from './db/repositories/benchmarks.js';
import {
  DesktopBackupResponseSchema,
  DesktopRestoreRequestSchema,
  DesktopRestoreResponseSchema,
} from '../shared/desktop.js';
import {
  DesktopSyncPullRequestSchema,
  DesktopSyncMutationResponseSchema,
  DesktopSyncPushRequestSchema,
  DesktopSyncStatusResponseSchema,
} from '../shared/desktopSync.js';
import {
  getLatestCheckpoint,
  planSync,
  recordSyncCheckpoint,
} from './db/repositories/desktopSync.js';
import { sha256Hex } from '../core/audit/sha256.js';
import {
  IngestPartnerBenchmarkFeedRequestSchema,
  PartnerBenchmarkFeedRecordSchema,
} from '../shared/benchmarks.js';
import {
  listPublishers,
  createPublisher,
  revokePublisher,
  listMarketplacePayouts,
  createMarketplacePayout,
} from './db/repositories/payouts.js';
import {
  CreatePublisherRequestSchema,
  CreateMarketplacePayoutRequestSchema,
  MarketplacePayoutCreateResponseSchema,
  MarketplacePayoutSchema,
  PublisherAccountSchema,
} from '../shared/marketplace.js';
import { listPluginRuns, evaluatePluginListing } from './db/repositories/plugins.js';
import { EvaluatePluginRequestSchema, PluginRunRecordSchema } from '../shared/plugins.js';
import { listCopilotSessions, proposeCopilotStress, applyCopilotSession } from './db/repositories/copilot.js';
import {
  CopilotProposeResponseSchema,
  CopilotSessionRecordSchema,
  CopilotStressProposalRequestSchema,
} from '../shared/ai.js';
import { DsrRequestSchema, CreateDsrRequestSchema, ExecuteDsrRequestSchema } from '../shared/privacy.js';
import { CreateApiKeySchema, CreateWebhookSubscriptionSchema, SetFeatureFlagSchema } from '../shared/publicApi.js';
import { BiDatasetNameSchema } from '../shared/biServing.js';
import { exportBiDataset, listBiManifests } from './db/repositories/biServing.js';
import {
  createApiKey,
  listApiKeys,
  revokeApiKey,
  verifyApiKey,
  createWebhookSubscription,
  listWebhookSubscriptions,
  pingWebhook,
  getFeatureFlags,
  setFeatureFlag,
} from './db/repositories/publicApi.js';
import { BvaReportSchema } from '../shared/bva.js';
import {
  CoaMappingCommitRequestSchema,
  CoaMappingCommitResultSchema,
  CoaMappingReportSchema,
} from '../shared/coaMapping.js';
import { BoardPackExportFormatSchema, BoardPackReportSchema } from '../shared/boardPack.js';
import {
  SpreadsheetPullResponseSchema,
  SpreadsheetPushRequestSchema,
  SpreadsheetPushResponseSchema,
} from '../shared/spreadsheets.js';
import { pullSpreadsheetRange, pushSpreadsheetEdits } from './db/repositories/spreadsheets.js';
import {
  MonteCarloRunRequestSchema,
  PersistedSimulationRunSchema,
  SimulationListResponseSchema,
} from '../shared/montecarlo.js';
import {
  getCompanySimulation,
  listCompanySimulations,
  runAndPersistSimulation,
} from './db/repositories/simulations.js';
import {
  DriverPlanCommitRequestSchema,
  DriverPlanCommitResponseSchema,
  DriverPlanPreviewRequestSchema,
  DriverPlanPreviewResponseSchema,
  RollingForecastResponseSchema,
  ScenarioComparisonResponseSchema,
  ScenarioListResponseSchema,
} from '../shared/planning.js';
import { buildBoardPackReport, renderBoardPack } from './export/boardPack.js';
import {
  commitDriverPlan,
  getRollingForecast,
  getScenarioComparison,
  listScenarios,
  previewDriverPlan,
} from './db/repositories/planning.js';
import {
  CreditFacilitySchema,
  SaveWeeklyCashLinesRequestSchema,
  SaveWeeklyCashLinesResponseSchema,
  TreasuryForecastPayloadSchema,
} from '../shared/treasury.js';
import {
  getTreasuryForecast,
  upsertCreditFacility,
  upsertWeeklyCashLines,
} from './db/repositories/treasury.js';
import {
  getAccountDrilldown,
  getFinancialStatements,
  getPagedTrialBalance,
  getTrialBalance,
} from './db/repositories/reports.js';
import {
  ArchiveFiscalYearRequestSchema,
  ArchivingMutationResponseSchema,
  ArchivingOverviewResponseSchema,
  RetentionPolicyInputSchema,
  RetentionPolicyRecordSchema,
  RestoreFiscalYearRequestSchema,
} from '../shared/archiving.js';
import {
  archiveFiscalYear,
  getArchivingOverview,
  restoreFiscalYear,
  upsertRetentionPolicy,
} from './db/repositories/archiving.js';
import {
  CreateReportScheduleRequestSchema,
  ReportScheduleRecordSchema,
  CreateAlertRuleRequestSchema,
  AlertRuleRecordSchema,
  EvaluateAlertsRequestSchema,
} from '../shared/distributions.js';
import {
  DimensionAccessPolicySchema,
  CreateDimensionPolicyRequestSchema,
} from '../shared/dimRbac.js';
import {
  listReportSchedules,
  createReportSchedule,
  updateScheduleStatus,
  dispatchSchedule,
  listAlertRules,
  createAlertRule,
  updateAlertRuleStatus,
  evaluateCompanyAlerts,
} from './db/repositories/distributions.js';
import {
  listDimensionPolicies,
  listDimensionPoliciesForUser,
  createDimensionPolicy,
  deleteDimensionPolicy,
} from './db/repositories/dimRbac.js';
import {
  AddCompanyMemberRequestSchema,
  ApprovalTaskSummarySchema,
  CompanyMemberSchema,
  CreateApprovalTaskRequestSchema,
  CreateWorkflowCommentRequestSchema,
  TransitionApprovalTaskRequestSchema,
  WorkflowCommentSummarySchema,
  WorkflowNotificationSummarySchema,
  WorkflowOverviewResponseSchema,
} from '../shared/workflow.js';
import {
  addCompanyMember,
  createApprovalTask,
  createWorkflowComment,
  listWorkflowOverview,
  markWorkflowNotificationRead,
  transitionApprovalTaskRecord,
} from './db/repositories/workflow.js';
import {
  WorkforceCommitRequestSchema,
  WorkforceCommitResponseSchema,
  WorkforcePreviewRequestSchema,
  WorkforcePreviewResponseSchema,
  WorkforceSavePositionsRequestSchema,
  WorkforceWorkspaceResponseSchema,
} from '../shared/workforce.js';
import {
  FluxAnalysisResponseSchema,
  PvmBridgeRequestSchema,
  PvmBridgeResponseSchema,
} from '../shared/variance.js';
import {
  commitWorkforcePlan,
  getWorkforceWorkspace,
  previewWorkforcePlan,
  saveWorkforcePositions,
} from './db/repositories/workforce.js';
import { computeCompanyPvmBridge, getFluxAnalysis } from './db/repositories/variance.js';
import {
  CapexAssetSchema,
  CapexScheduleRequestSchema,
  CapexCommitRequestSchema,
  CapexCommitResponseSchema,
  CapexAssetScheduleSummarySchema,
} from '../shared/capex.js';
import { listCapexAssets, createCapexAsset, commitCapexScheduleToPlan } from './db/repositories/capex.js';
import { computeAssetDepreciationSchedule } from '../core/modules/capex.js';
import {
  CommissionTierInputSchema,
  SalesCommitRequestSchema,
  SalesCommitResponseSchema,
  SalesQuotaInputSchema,
  SalesWorkspaceResponseSchema,
  SaveCommissionTiersRequestSchema,
  SaveSalesQuotasRequestSchema,
} from '../shared/sales.js';
import {
  commitSalesPlan,
  getSalesWorkspace,
  upsertCommissionTiers,
  upsertSalesQuotas,
} from './db/repositories/sales.js';
import {
  CustomKpiEvaluateRequestSchema,
  CustomKpiEvaluateResponseSchema,
  CustomKpiListResponseSchema,
  CustomKpiSaveRequestSchema,
  DashboardReportTemplateIdSchema,
  DashboardSummaryResponseSchema,
} from '../shared/dashboards.js';
import { evaluateCustomKpiFormula, type CurrencyScale } from '../core/metrics/index.js';
import { getDashboardSummary } from './db/repositories/dashboards.js';
import {
  SaasCohortFactInputSchema,
  SaasWorkspaceResponseSchema,
  SaveSaasCohortsRequestSchema,
} from '../shared/saas.js';
import { getSaasWorkspace, upsertSaasCohorts } from './db/repositories/saas.js';
import {
  DimensionAllocationRuleInputSchema,
  EvaluateProfitabilityRequestSchema,
  ProfitabilityReportSchema,
  ProfitabilityWorkspaceResponseSchema,
  SaveProfitabilityRulesRequestSchema,
} from '../shared/profitability.js';
import {
  evaluateCompanyProfitability,
  getProfitabilityWorkspace,
  upsertAllocationRules,
} from './db/repositories/profitability.js';
import {
  ApproveLrpRequestSchema,
  LrpStoredPlanSummarySchema,
  LrpWorkspaceResponseSchema,
  SaveLrpRequestSchema,
} from '../shared/lrp.js';
import {
  getLongRangePlanWorkspace,
  updateLongRangePlanStatus,
  upsertLongRangePlan,
} from './db/repositories/lrp.js';
import {
  ApplyIndustryPackResponseSchema,
  IndustryPackCatalogResponseSchema,
  IndustryPackKeySchema,
} from '../shared/packs.js';
import { applyIndustryPackToCompany, listIndustryPacks } from './db/repositories/packs.js';
import {
  ConnectorConfigSummarySchema,
  ConnectorFeedMappingSchema,
  ConnectorRunsResponseSchema,
  ConnectorsOverviewResponseSchema,
  CreateConnectorRequestSchema,
  ErpCompanyCodeMapSchema,
  ErpCompanyCodeProviderSchema,
  type ErpCompanyCodeProvider,
  SyncConnectorRequestSchema,
  SyncConnectorResponseSchema,
  UpsertErpCompanyCodeMapRequestSchema,
  UpsertFeedMappingRequestSchema,
} from '../shared/integrations.js';
import {
  createConnectorConfig,
  listConnectorRuns,
  listConnectorsOverview,
  listErpCompanyCodeMaps,
  listFeedMappings,
  syncConnector,
  upsertErpCompanyCodeMap,
  upsertFeedMapping,
} from './db/repositories/connectors.js';
import {
  CreateEquityRoundRequestSchema,
  CreateMaTransactionRequestSchema,
  EquityRoundCreateResponseSchema,
  EquityRoundRecordSchema,
  MaTransactionCreateResponseSchema,
  MaTransactionRecordSchema,
} from '../shared/ma.js';
import { createEquityRound, createMaTransaction, listEquityRounds, listMaTransactions } from './db/repositories/ma.js';
import { StatementLineLineageGraphSchema } from '../shared/lineage.js';
import { evaluateAndAuditPreCommitDq, getStatementLineLineageGraph } from './db/repositories/lineage.js';
import { getMemberRole } from './db/repositories/workflow.js';
import {
  OnboardingApproveMappingsRequestSchema,
  OnboardingApproveMappingsResponseSchema,
  OnboardingChecklistResponseSchema,
  OnboardingRehearseRequestSchema,
  OnboardingRehearseResponseSchema,
  OnboardingValidateRequestSchema,
  OnboardingValidationReportSchema,
} from '../shared/onboarding.js';
import {
  approveOnboardingMappings,
  getCompanyOnboardingChecklist,
  rehearseCompanyOnboarding,
  signOffCompanyOnboardingChecklist,
  validateCompanyOnboarding,
} from './db/repositories/onboarding.js';
import {
  CloseWorkspaceResponseSchema,
  InitializeCloseCycleRequestSchema,
  TransitionCloseTaskRequestSchema,
  TransitionPeriodLockRequestSchema,
  UpsertCloseTemplatesRequestSchema,
  UpsertCloseTemplatesResponseSchema,
} from '../shared/close.js';
import {
  getCloseWorkspace,
  initializeCloseCycle,
  transitionCloseTaskRecord,
  transitionPeriodLockRecord,
  upsertCloseTemplates,
} from './db/repositories/close.js';
import {
  ConsolidationEntitySummarySchema,
  ConsolidationRunSummarySchema,
  ConsolidationWorkspaceResponseSchema,
  CreateEntityRequestSchema,
  CreateIntercompanyRuleRequestSchema,
  EntityOwnershipSummarySchema,
  FxRateSummarySchema,
  IntercompanyRuleSummarySchema,
  MonetaryRevaluationRequestSchema,
  MonetaryRevaluationResponseSchema,
  RunConsolidationRequestSchema,
  UpsertEntityOwnershipRequestSchema,
  UpsertFxRateRequestSchema,
} from '../shared/consolidation.js';
import {
  createCompanyEntity,
  createIntercompanyRule,
  executeConsolidationRun,
  getConsolidationWorkspace,
  previewFxRevaluation,
  upsertEntityOwnership,
  upsertFxRate,
} from './db/repositories/consolidation.js';
import {
  ExceptionScanRequestSchema,
  ExceptionTransitionRequestSchema,
  ExceptionWorkspaceResponseSchema,
  RectifyExceptionRequestSchema,
} from '../shared/exceptions.js';
import {
  getExceptionsWorkspace,
  rectifyExceptionFinding,
  scanCompanyExceptions,
  transitionExceptionFinding,
} from './db/repositories/exceptions.js';
import {
  createCompanyWorkspace,
  claimPendingAppUser,
  findAppUserByFirebaseUid,
  getCompanyWorkspace,
  isActorMember,
  listActorCompanies,
} from './db/repositories/setup.js';
import {
  AiPolicyConfigSchema,
  GenerateCommentaryRequestSchema,
  GenerateCommentaryResponseSchema,
  NlqRequestSchema,
  NlqResponseSchema,
  FormulaEvalRequestSchema,
  FormulaEvalResponseSchema,
  NarrativeTransitionRequestSchema,
  NarrativeCommentarySchema,
} from '../shared/ai.js';
import {
  buildAllStatementFormulaFacts,
  countAiEgressLastHour,
  createNarrativeCommentary,
  getAiPolicyConfig,
  reserveAiEgressSlot,
  resolveStatementFact,
  transitionNarrativeStatus,
  updateAiPolicyConfig,
} from './db/repositories/ai.js';
import { executeAiChokepoint } from './ai/chokepoint.js';
import {
  buildFactsOnlyPrompt,
  evaluateGuardedFormula,
  redactSensitiveText,
  type EngineFact,
} from '../core/ai/index.js';

import { registerAiSuiteRoutes } from './api/aiSuite.js';

/** Hard byte ceiling for an import upload (§4.4). Checked before any parsing or database work. */
const MAX_IMPORT_BYTES = 5_000_000;

export interface SpineContext {
  readonly db: DatabaseHandle;
  readonly verifier: TokenVerifier;
  /**
   * Desktop edition mode (`WI-0095A`, `DESK1`): when set, every `/api/*` request must arrive over the
   * loopback interface. Off by default so the web spine is unchanged.
   */
  readonly desktopMode?: boolean;
  /**
   * Loopback shared secret for the desktop build (`WI-0095A`/`WI-0097A`). When set and
   * `desktopMode` is true, `X-OneFPA-Desktop-Token` resolves to a local desktop session.
   */
  readonly desktopToken?: string | null;
  /**
   * Present only for the non-production sandbox verifier: enables the sandbox token endpoint.
   * Null in production, which removes the endpoint entirely rather than disabling it (§13.3).
   */
  readonly sandboxSecret: string | null;
  /**
   * Signing secrets for inbound integration webhooks (`F-08`). Each value overrides the matching
   * environment variable. There is no built-in fallback secret: when a secret is missing the
   * endpoint fails closed with `503 INTEGRATION_NOT_CONFIGURED` in every environment.
   */
  readonly integrationSecrets?: {
    readonly slack?: string | null;
    readonly teams?: string | null;
    readonly stripe?: string | null;
  };
}

function parseBody<S extends z.ZodTypeAny>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new AppError('VALIDATION_FAILED', {
      details: {
        issues: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
      },
    });
  }
  return parsed.data;
}

function readUuidParam(rawValue: string | string[] | undefined): string {
  const value = Array.isArray(rawValue) ? (rawValue[0] ?? '') : (rawValue ?? '');
  if (!z.string().uuid().safeParse(value).success) {
    throw new AppError('TENANT_FORBIDDEN');
  }
  return value;
}

function readEntityUuidParam(rawValue: string | string[] | undefined, field: string): string {
  const value = Array.isArray(rawValue) ? (rawValue[0] ?? '') : (rawValue ?? '');
  if (!z.string().uuid().safeParse(value).success) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: `Invalid ${field} identifier.`,
      details: { issues: [`${field}: expected a UUID`] },
    });
  }
  return value;
}

function readPeriodQuery(rawValue: unknown): string | null {
  if (rawValue === undefined) return null;
  const parsed = z.string().trim().min(1).max(16).safeParse(rawValue);
  if (!parsed.success) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'The period query must be a single period code such as P01.',
      details: { issues: ['period: expected a non-empty period code'] },
    });
  }
  return parsed.data;
}

function readAsOfDateQuery(rawValue: unknown): string {
  if (rawValue === undefined) return new Date().toISOString().slice(0, 10);
  const parsed = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).safeParse(rawValue);
  if (!parsed.success) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'asOfDate must be an ISO date such as 2026-11-25.',
      details: { issues: ['asOfDate: expected YYYY-MM-DD'] },
    });
  }
  return parsed.data;
}

function readFiscalYearQuery(rawValue: unknown): number | null {
  if (rawValue === undefined) return null;
  const parsed = z.coerce.number().int().min(1900).max(2200).safeParse(rawValue);
  if (!parsed.success) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'The year query must be a four-digit fiscal year.',
      details: { issues: ['year: expected an integer between 1900 and 2200'] },
    });
  }
  return parsed.data;
}

function readBooleanQuery(rawValue: unknown, field: string): boolean {
  if (rawValue === undefined) return false;
  if (rawValue === true || rawValue === 'true') return true;
  if (rawValue === false || rawValue === 'false') return false;
  throw new AppError('VALIDATION_FAILED', {
    userMessage: `${field} must be true or false.`,
    details: { issues: [`${field}: expected true or false`] },
  });
}

function readIntQuery(
  rawValue: unknown,
  field: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (rawValue === undefined) return fallback;
  if (typeof rawValue === 'string' && rawValue.trim().length === 0) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: `${field} must be an integer between ${String(min)} and ${String(max)}.`,
      details: { issues: [`${field}: expected integer between ${String(min)} and ${String(max)}`] },
    });
  }
  const parsed = z.coerce.number().int().min(min).max(max).safeParse(rawValue);
  if (!parsed.success) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: `${field} must be an integer between ${String(min)} and ${String(max)}.`,
      details: { issues: [`${field}: expected integer between ${String(min)} and ${String(max)}`] },
    });
  }
  return parsed.data;
}

export function createSpineApp(context: SpineContext) {
  const { db, verifier, sandboxSecret } = context;
  const desktopMode = context.desktopMode ?? process.env['ONEFPA_DESKTOP_MODE'] === '1';
  const app = express();

  /**
   * Resolves an inbound-webhook signing secret from the app context first, then the environment.
   * A missing secret is a configuration error, never a reason to accept a known default (`F-08`).
   */
  function requireIntegrationSecret(
    kind: 'slack' | 'teams' | 'stripe',
    envNames: readonly string[],
  ): string {
    const fromContext = context.integrationSecrets?.[kind]?.trim();
    if (fromContext) return fromContext;
    for (const name of envNames) {
      const value = process.env[name]?.trim();
      if (value) return value;
    }
    throw new AppError('INTEGRATION_NOT_CONFIGURED', {
      userMessage: `The ${kind} webhook signing secret is not configured on this server.`,
      details: { integration: kind },
    });
  }
  app.disable('x-powered-by');

  app.use((req: Request, res: Response, next: NextFunction) => {
    const headerVal = req.headers['x-request-id'];
    const requestId = typeof headerVal === 'string' && headerVal.trim() ? headerVal.trim() : randomUUID();
    req.headers['x-request-id'] = requestId;
    res.setHeader('X-Request-Id', requestId);
    next();
  });

  // Desktop channel gate (`WI-0095A`): a packaged build is loopback-only, always.
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const rejection = checkDesktopLoopbackChannel({
      desktopMode,
      hostHeader: req.headers.host ?? null,
      remoteAddress: req.socket?.remoteAddress ?? null,
    });
    if (rejection !== null) {
      res.status(rejection.status).json({ error: { code: rejection.code } });
      return;
    }
    next();
  });

  // Desktop token exchange (`WI-0097A`): the WebView2 host's shared secret resolves to a session
  // before Firebase bearer auth runs, so a packaged offline install needs no Firebase credentials.
  // Outside desktop mode the exchange is inert and the web path is byte-identical.
  const desktopToken = createDesktopTokenMiddleware({
    desktopMode,
    expectedToken: context.desktopToken ?? process.env['ONEFPA_DESKTOP_TOKEN'] ?? null,
  });
  const bearerAuth = createSessionMiddleware(verifier);
  const requireAuth: RequestHandler = (req, res, next) => {
    desktopToken(req, res, (desktopError?: unknown) => {
      if (desktopError !== undefined && desktopError !== null) {
        next(desktopError);
        return;
      }
      // A verified desktop session short-circuits the bearer check; otherwise defer to Firebase.
      if ((req as Request & { session?: VerifiedIdentity }).session !== undefined) {
        next();
        return;
      }
      bearerAuth(req, res, next);
    });
  };
  // The import route is the only endpoint that may receive a large body, so it owns its parser and
  // is registered BEFORE the standard parser; every other route keeps the tight 2 MB limit (§4.4).
  type RawBodyRequest = Request & { rawBody?: Buffer };
  const rawBodyVerify = (req: Request, _res: Response, buf: Buffer): void => {
    (req as RawBodyRequest).rawBody = buf;
  };
  const importBody = express.json({ limit: '6mb', verify: rawBodyVerify });
  const standardJson = express.json({ limit: '2mb', verify: rawBodyVerify });
  const largeAiJson = express.json({ limit: '20mb', verify: rawBodyVerify });

  /**
   * Session identity AND membership of the named company, in that order: a foreign tenant gets the
   * same TENANT_FORBIDDEN it would get for a company that does not exist (§3.2, no enumeration).
   */
  async function requireCompanyActor(
    req: Request,
  ): Promise<{ readonly companyId: string; readonly userId: string }> {
    const identity = requireSession(req);
    const companyId = readUuidParam(req.params['companyId']);
    const user = await resolveActorUser(identity);
    if (user === null || !(await isActorMember(db, companyId, user.id))) {
      throw new AppError('TENANT_FORBIDDEN');
    }
    return { companyId, userId: user.id };
  }

  /**
   * Maps a verified identity to its `app_user` row (`F-07`): an exact uid match wins; otherwise
   * an invited row whose email matches a *verified* identity is claimed once. An unverified
   * email never claims an invitation.
   */
  async function resolveActorUser(
    identity: VerifiedIdentity,
  ): Promise<{ readonly id: string; readonly email: string; readonly displayName: string } | null> {
    const byUid = await findAppUserByFirebaseUid(db, identity.firebaseUid);
    if (byUid !== null) return byUid;
    if (identity.emailVerified !== true) return null;
    return claimPendingAppUser(db, {
      firebaseUid: identity.firebaseUid,
      email: identity.email,
      occurredAt: new Date().toISOString(),
    });
  }

  type CompanyMemberRole = 'owner' | 'editor' | 'reviewer' | 'viewer';

  async function getActorCompanyRole(
    executor: SqlExecutor,
    companyId: string,
    userId: string,
  ): Promise<CompanyMemberRole> {
    const res = await executor.query<{ role: CompanyMemberRole }>(
      `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
      [companyId, userId],
    );
    const role = res.rows[0]?.role;
    if (role === undefined) {
      throw new AppError('TENANT_FORBIDDEN');
    }
    return role;
  }

  async function requireCompanyRole(
    executor: SqlExecutor,
    companyId: string,
    userId: string,
    allowedRoles: readonly CompanyMemberRole[],
    userMessage?: string,
  ): Promise<CompanyMemberRole> {
    const role = await getActorCompanyRole(executor, companyId, userId);
    if (!allowedRoles.includes(role)) {
      throw new AppError('TENANT_FORBIDDEN', userMessage === undefined ? undefined : { userMessage });
    }
    return role;
  }

  app.post(
    '/api/companies/:companyId/import/commit',
    requireAuth,
    importBody,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may commit GL imports.',
        );
        const body = parseBody(ImportCommitRequestSchema, req.body);
        const bytes = Buffer.byteLength(body.csvText, 'utf8');
        if (bytes > MAX_IMPORT_BYTES) {
          throw new AppError('IMPORT_FILE_TOO_LARGE', {
            details: { bytes, maxBytes: MAX_IMPORT_BYTES },
          });
        }
        const nowIso = new Date().toISOString();
        let dqFindingsCount = 0;
        if (body.kind === 'actuals') {
          const dqCheck = await evaluateAndAuditPreCommitDq(db, {
            companyId,
            actorId: userId,
            sourceFilename: body.sourceFilename,
            csvText: body.csvText,
            occurredAt: nowIso,
            ...(body.dqPolicy !== undefined ? { policy: body.dqPolicy } : {}),
          });
          dqFindingsCount = dqCheck.persistedFindingIds.length;
          if (!dqCheck.evaluation.passed) {
            throw new AppError('VALIDATION_FAILED', {
              userMessage:
                'Pre-commit data quality checks blocked this import batch and recorded exception findings.',
              details: {
                issues: [...dqCheck.evaluation.blockedReasons],
                findingsCount: dqCheck.evaluation.findings.length,
                dqFindingsCount,
                findingRules: dqCheck.evaluation.findings.map((f) => `${f.dqRuleId}:${f.ruleId}`),
              },
            });
          }
        }
        const result = await db.transaction((tx) =>
          commitImport(tx, {
            companyId,
            actorId: userId,
            kind: body.kind,
            sourceFilename: body.sourceFilename,
            csvText: body.csvText,
            occurredAt: nowIso,
          }),
        );
        res.status(201).json(
          ImportCommitResultSchema.parse({
            ...result,
            ...(dqFindingsCount > 0 ? { dqFindingsCount } : {}),
          }),
        );
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * Company-scoped preview: the server classifies the rows against ITS OWN chart and applies the
   * journal-balance gate, so the browser never supplies (or invents) the set of mapped accounts.
   * Read-only — a preview can never write a batch.
   */
  app.post(
    '/api/companies/:companyId/import/preview',
    requireAuth,
    importBody,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const body = parseBody(CompanyImportPreviewRequestSchema, req.body);
        const bytes = Buffer.byteLength(body.csvText, 'utf8');
        if (bytes > MAX_IMPORT_BYTES) {
          throw new AppError('IMPORT_FILE_TOO_LARGE', {
            details: { bytes, maxBytes: MAX_IMPORT_BYTES },
          });
        }
        const report = await previewImport(db, {
          companyId,
          csvText: body.csvText,
          ...(body.asOfDate === undefined ? {} : { asOfDate: body.asOfDate }),
        });
        res.status(200).json(ImportPreviewReportSchema.parse(report));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M2 Customer Onboarding & Data Migration Pipeline (MASTER_PROMPT §11.12, ONB1–ONB3):
   * deterministic assisted CoA matching, exact row-accounting validation, period-gap/anomaly
   * inspection, explicit human CoA approval, and repeatable dry-run / stage-commit rehearsal.
   */
  app.post(
    '/api/companies/:companyId/onboarding/validate',
    requireAuth,
    importBody,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const body = parseBody(OnboardingValidateRequestSchema, req.body);
        const bytes = Buffer.byteLength(body.csvText, 'utf8');
        if (bytes > MAX_IMPORT_BYTES) {
          throw new AppError('IMPORT_FILE_TOO_LARGE', {
            details: { bytes, maxBytes: MAX_IMPORT_BYTES },
          });
        }
        const report = await validateCompanyOnboarding(db, {
          companyId,
          actorId: userId,
          request: body,
          defaultAsOfDate: new Date().toISOString().slice(0, 10),
        });
        res.status(200).json(OnboardingValidationReportSchema.parse(report));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/onboarding/mappings/approve',
    requireAuth,
    importBody,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may approve onboarding mappings.',
        );
        const body = parseBody(OnboardingApproveMappingsRequestSchema, req.body);
        const bytes = Buffer.byteLength(body.csvText, 'utf8');
        if (bytes > MAX_IMPORT_BYTES) {
          throw new AppError('IMPORT_FILE_TOO_LARGE', {
            details: { bytes, maxBytes: MAX_IMPORT_BYTES },
          });
        }
        const result = await db.transaction((tx) =>
          approveOnboardingMappings(tx, {
            companyId,
            actorId: userId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(OnboardingApproveMappingsResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/onboarding/rehearse',
    requireAuth,
    importBody,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const body = parseBody(OnboardingRehearseRequestSchema, req.body);
        if (body.mode !== 'dry_run') {
          await requireCompanyRole(
            db,
            companyId,
            userId,
            ['owner', 'editor'],
            'Only workspace owners and editors may commit onboarding rehearsals.',
          );
        }
        const bytes = Buffer.byteLength(body.csvText, 'utf8');
        if (bytes > MAX_IMPORT_BYTES) {
          throw new AppError('IMPORT_FILE_TOO_LARGE', {
            details: { bytes, maxBytes: MAX_IMPORT_BYTES },
          });
        }
        const result =
          body.mode === 'dry_run'
            ? await rehearseCompanyOnboarding(db, {
                companyId,
                actorId: userId,
                request: body,
                occurredAt: new Date().toISOString(),
              })
            : await db.transaction((tx) =>
                rehearseCompanyOnboarding(tx, {
                  companyId,
                  actorId: userId,
                  request: body,
                  occurredAt: new Date().toISOString(),
                }),
              );
        res.status(body.mode === 'dry_run' ? 200 : 201).json(OnboardingRehearseResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  registerAiSuiteRoutes(app, {
    requireAuth,
    requireCompanyActor: async (req, _res, next) => {
      try {
        const actor = await requireCompanyActor(req);
        (req as unknown as { actorUserId?: string }).actorUserId = actor.userId;
        next();
      } catch (err) {
        next(err);
      }
    },
    db,
    standardJson,
    largeAiJson,
  });

  app.use(standardJson);

  app.get('/healthz', (_req: Request, res: Response) => {
    res.status(200).json({
      ok: true,
      service: 'onefpa-api',
      version: APP_VERSION,
      schemaRevision: SCHEMA_REVISION_ID,
    });
  });

  app.get('/readyz', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      await db.query('SELECT 1 AS ready');
    } catch {
      next(
        new AppError('INTERNAL_ERROR', {
          userMessage: 'The database is not accepting queries.',
          details: { dependency: 'database' },
        }),
      );
      return;
    }
    try {
      // "Ready" means this build can actually serve: a database behind the revision is refused
      // instead of answering with empty or partial data.
      const missing = await findMissingSchemaObjects(db);
      if (missing.length > 0) {
        next(
          new AppError('SCHEMA_NOT_READY', {
            details: { dependency: 'schema', schemaRevision: SCHEMA_REVISION_ID, missing: [...missing] },
          }),
        );
        return;
      }
      res.status(200).json({ ok: true, database: db.driver, schemaRevision: SCHEMA_REVISION_ID });
    } catch {
      next(
        new AppError('INTERNAL_ERROR', {
          userMessage: 'The database schema could not be verified.',
          details: { dependency: 'schema' },
        }),
      );
    }
  });

  const allowSandboxAuth =
    process.env['NODE_ENV'] !== 'production' && process.env['ALLOW_SANDBOX_AUTH'] !== 'false';
  if (allowSandboxAuth && sandboxSecret !== null && verifier.kind === 'sandbox-hmac') {
    app.post('/api/session/sandbox-token', (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = parseBody(SandboxTokenRequestSchema, req.body);
        const token = issueSandboxToken({
          identity: {
            firebaseUid: `sandbox:${body.email.toLowerCase()}`,
            email: body.email.toLowerCase(),
            displayName: body.displayName,
          },
          secret: sandboxSecret,
          ttlMs: body.ttlSeconds * 1000,
        });
        const payload: SandboxTokenResponse = {
          token,
          tokenType: 'sandbox-hmac',
          expiresInSeconds: body.ttlSeconds,
        };
        res.status(201).json(payload);
      } catch (error) {
        next(error);
      }
    });
  }

  app.get('/api/session/workspace', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const identity = requireSession(req);
      const user = await resolveActorUser(identity);
      if (user === null) {
        const empty: SessionWorkspaceResponse = SessionWorkspaceResponseSchema.parse({
          authenticated: true,
          userId: null,
          userRole: null,
          identity: { email: identity.email, displayName: identity.displayName },
          companies: [],
          workspace: null,
        });
        res.status(200).json(empty);
        return;
      }

      const companies = await listActorCompanies(db, user.id);
      const selected = companies[0];
      const workspace = selected === undefined ? null : await getCompanyWorkspace(db, selected.id);
      const userRole = selected === undefined ? null : await getActorCompanyRole(db, selected.id, user.id);
      const payload: SessionWorkspaceResponse = SessionWorkspaceResponseSchema.parse({
        authenticated: true,
        userId: user.id,
        userRole,
        identity: { email: identity.email, displayName: identity.displayName },
        companies,
        workspace,
      });
      res.status(200).json(payload);
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/setup/company', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const identity = requireSession(req);
      const request = parseBody(CompanySetupRequestSchema, req.body);
      const workspace = await db.transaction((tx) =>
        createCompanyWorkspace(tx, {
          actor: {
            firebaseUid: identity.firebaseUid,
            email: identity.email,
            displayName: identity.displayName,
          },
          request,
          occurredAt: new Date().toISOString(),
        }),
      );
      res.status(201).json(workspace);
    } catch (error) {
      next(error);
    }
  });

  app.get(
    '/api/companies/:companyId/workspace',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const workspace = await getCompanyWorkspace(db, companyId);
        if (workspace === null) {
          throw new AppError('NOT_FOUND', {
            userMessage: 'That company workspace is not configured yet.',
          });
        }
        res.status(200).json(workspace);
      } catch (error) {
        next(error);
      }
    },
  );

  app.post('/api/calendar/preview', (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = parseBody(CalendarPreviewRequestSchema, req.body);
      const opts: CalendarGenerateOptions = {
        kind: body.kind,
        startYear: body.startYear,
        ...(body.yearCount !== undefined ? { yearCount: body.yearCount } : {}),
        ...(body.startMonth !== undefined ? { startMonth: body.startMonth } : {}),
        ...(body.week53Rule !== undefined ? { week53Rule: body.week53Rule } : {}),
        ...(body.includeAdjustmentPeriod !== undefined
          ? { includeAdjustmentPeriod: body.includeAdjustmentPeriod }
          : {}),
      };
      const years = generateFiscalYears(opts);
      res.status(200).json({ years });
    } catch (error) {
      if (error instanceof AppError) {
        next(error);
        return;
      }
      next(
        new AppError('CALENDAR_CONFLICT', {
          userMessage: error instanceof Error ? error.message : 'Invalid fiscal calendar configuration.',
        }),
      );
    }
  });

  app.post('/api/import/preview', (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = parseBody(ImportPreviewRequestSchema, req.body);
      const result = evaluateMessyGlCsv({
        csvText: body.csvText,
        knownAccountCodes: new Set(body.knownAccountCodes),
        ...(body.locale !== undefined ? { locale: body.locale } : {}),
      });

      res.status(200).json({
        rowsIn: result.rowsIn,
        importedCount: result.imported.length,
        quarantinedCount: result.quarantined.length,
        duplicatesDetected: result.duplicatesDetected,
        totalDebits: serialize(result.totalDebits, 2),
        totalCredits: serialize(result.totalCredits, 2),
        imported: result.imported.map((row) => ({
          rowNo: row.rowNo,
          entryRef: row.entryRef,
          postingDate: row.postingDate,
          accountCode: row.accountCode,
          description: row.description,
          debit: serialize(row.debit, 2),
          credit: serialize(row.credit, 2),
        })),
        quarantined: result.quarantined,
      });
    } catch (error) {
      next(error);
    }
  });

  app.get(
    '/api/companies/:companyId/accounts',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const accounts = await listChartAccounts(db, companyId);
        res.status(200).json(ChartOfAccountsReportSchema.parse({ companyId, accounts }));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * Chart-of-accounts import. All-or-nothing: the pure /core parser validates every row first, and
   * the accounts + their audit row commit in ONE transaction (G1/G10).
   */
  app.post(
    '/api/companies/:companyId/chart/import',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may import a chart of accounts.',
        );
        const body = parseBody(ChartImportRequestSchema, req.body);
        const result = await db.transaction((tx) =>
          importChart(tx, {
            companyId,
            actorId: userId,
            csvText: body.csvText,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(ChartImportResultSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * Versioned source→account mapping report (§9.3.4, SPEC §3.6f). Source codes come only from
   * retained import rows; the target list is the live chart. Read-only, tenant scoped.
   */
  app.get(
    '/api/companies/:companyId/coa-mapping',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const asOfDate = readAsOfDateQuery(req.query['asOfDate']);
        const report = await getCoaMappingReport(db, companyId, asOfDate);
        res.status(200).json(CoaMappingReportSchema.parse(report));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * Versioned mapping commit. Every real edit writes a NEW row and its audit payload in ONE
   * transaction; an identical re-submit writes zero new versions (G1/G10, idempotency).
   */
  app.post(
    '/api/companies/:companyId/coa-mapping/commit',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may commit CoA mappings.',
        );
        const body = parseBody(CoaMappingCommitRequestSchema, req.body);
        const asOfDate = new Date().toISOString().slice(0, 10);
        const result = await db.transaction((tx) =>
          commitCoaMappings(tx, {
            companyId,
            actorId: userId,
            entries: body.entries,
            effectiveFrom: asOfDate,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(CoaMappingCommitResultSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * Budget (plan) read model for one fiscal year. An absent budget reports nulls and zero lines —
   * the screen shows an honest empty state instead of an invented all-zero plan.
   */
  app.get(
    '/api/companies/:companyId/budget',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const fiscalYear = readFiscalYearQuery(req.query['year']);
        if (fiscalYear === null) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: 'The budget endpoint requires ?year= (the fiscal year being planned).',
            details: { issues: ['year: required'] },
          });
        }
        const report = await getBudget(db, { companyId, fiscalYear });
        res.status(200).json(BudgetReportSchema.parse(report));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * Budget import. The pure /core parser validates every row first, account/period codes are
   * resolved against this company's own chart and calendar, and the scenario + plan version + plan
   * lines + audit row commit in ONE transaction (G4/G10). Nothing here can reach `gl_entry`.
   */
  app.post(
    '/api/companies/:companyId/budget/import',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may import budgets.',
        );
        const body = parseBody(BudgetImportRequestSchema, req.body);
        const result = await db.transaction((tx) =>
          importBudget(tx, {
            companyId,
            actorId: userId,
            csvText: body.csvText,
            fiscalYear: body.fiscalYear,
            sourceFilename: body.sourceFilename ?? null,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(BudgetImportResultSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/trial-balance',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const period = readPeriodQuery(req.query['period']);
        const fiscalYear = readFiscalYearQuery(req.query['year']);
        const includeArchived = readBooleanQuery(req.query['includeArchived'], 'includeArchived');
        const report = await getTrialBalance(db, {
          companyId,
          actorId: userId,
          ...(period === null ? {} : { throughPeriodCode: period }),
          ...(fiscalYear === null ? {} : { fiscalYear }),
          ...(includeArchived ? { includeArchived: true } : {}),
        });
        res.status(200).json(TrialBalanceReportSchema.parse(report));
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/trial-balance/paged',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const period = readPeriodQuery(req.query['period']);
        const fiscalYear = readFiscalYearQuery(req.query['year']);
        const offset = readIntQuery(req.query['offset'], 'offset', 0, 10_000_000, 0);
        const limit = readIntQuery(req.query['limit'], 'limit', 1, 500, 50);
        const includeArchived = readBooleanQuery(req.query['includeArchived'], 'includeArchived');
        const rawSearch = req.query['search'];
        if (rawSearch !== undefined && typeof rawSearch !== 'string') {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: 'search must be a single string.',
            details: { issues: ['search: expected string'] },
          });
        }
        const search = typeof rawSearch === 'string' ? rawSearch.trim().slice(0, 120) : '';
        const report = await getPagedTrialBalance(db, {
          companyId,
          actorId: userId,
          offset,
          limit,
          search,
          ...(period === null ? {} : { throughPeriodCode: period }),
          ...(fiscalYear === null ? {} : { fiscalYear }),
          includeArchived,
        });
        res.status(200).json(PagedTrialBalanceReportSchema.parse(report));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * Budget-vs-Actual for the year to date through ?period=. Plan comes from the current plan
   * version, actual from the trial-balance read model, and the join is done in /core/variance so
   * the screen can never compute a variance the engine did not (§3.5, G5).
   */
  app.get(
    '/api/companies/:companyId/bva',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const period = readPeriodQuery(req.query['period']);
        if (period === null) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: 'The BvA endpoint requires ?period= (year-to-date through that period).',
            details: { issues: ['period: required'] },
          });
        }
        const fiscalYear = readFiscalYearQuery(req.query['year']);
        const report = await getBvaReport(db, {
          companyId,
          actorId: userId,
          throughPeriodCode: period,
          fiscalYear,
        });
        res.status(200).json(BvaReportSchema.parse(report));
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/accounts/:accountCode/drill',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const rawCode = req.params['accountCode'];
        const accountCode = Array.isArray(rawCode) ? (rawCode[0] ?? '') : (rawCode ?? '');
        const period = readPeriodQuery(req.query['period']);
        const fiscalYear = readFiscalYearQuery(req.query['year']);
        const includeArchived = readBooleanQuery(req.query['includeArchived'], 'includeArchived');
        const drill = await getAccountDrilldown(db, {
          companyId,
          accountCode,
          ...(period === null ? {} : { throughPeriodCode: period }),
          ...(fiscalYear === null ? {} : { fiscalYear }),
          ...(includeArchived ? { includeArchived: true } : {}),
        });
        res.status(200).json(AccountDrilldownSchema.parse(drill));
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/lineage/:statementLineKey',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const rawLineKey = req.params['statementLineKey'];
        const statementLineKey = Array.isArray(rawLineKey)
          ? (rawLineKey[0] ?? '')
          : (rawLineKey ?? '');
        const period = readPeriodQuery(req.query['period']);
        const fiscalYear = readFiscalYearQuery(req.query['year']);
        const graph = await getStatementLineLineageGraph(db, {
          companyId,
          statementLineKey,
          ...(period === null ? {} : { throughPeriodCode: period }),
          ...(fiscalYear === null ? {} : { fiscalYear }),
        });
        res.status(200).json(StatementLineLineageGraphSchema.parse(graph));
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/statements',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const period = readPeriodQuery(req.query['period']);
        if (period === null) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: 'The statements endpoint requires ?period= (year-to-date through that period).',
            details: { issues: ['period: required'] },
          });
        }
        const fiscalYear = readFiscalYearQuery(req.query['year']);
        const includeArchived = readBooleanQuery(req.query['includeArchived'], 'includeArchived');
        const statements = await getFinancialStatements(db, {
          companyId,
          actorId: userId,
          throughPeriodCode: period,
          ...(fiscalYear === null ? {} : { fiscalYear }),
          ...(includeArchived ? { includeArchived: true } : {}),
        });
        res.status(200).json(FinancialStatementsSchema.parse(statements));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * Board pack: ONE canonical report from the statements + BvA read models. The JSON preview and
   * both exports are built from this same object, so UI/XLSX/PDF cannot drift (A6, U5, G7).
   */
  app.get(
    '/api/companies/:companyId/board-pack',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const period = readPeriodQuery(req.query['period']);
        if (period === null) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: 'The board-pack endpoint requires ?period= (year-to-date through that period).',
            details: { issues: ['period: required'] },
          });
        }
        const fiscalYear = readFiscalYearQuery(req.query['year']);
        const report = await buildBoardPackReport(db, {
          companyId,
          actorId: userId,
          throughPeriodCode: period,
          ...(fiscalYear === null ? {} : { fiscalYear }),
        });
        res.status(200).json(BoardPackReportSchema.parse(report));
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/board-pack/export',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const period = readPeriodQuery(req.query['period']);
        if (period === null) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: 'The board-pack export requires ?period= (year-to-date through that period).',
            details: { issues: ['period: required'] },
          });
        }
        const format = BoardPackExportFormatSchema.safeParse(req.query['format']);
        if (!format.success) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: 'The board-pack export requires ?format=xlsx, ?format=pdf, or ?format=pptx.',
            details: { issues: ['format: expected xlsx, pdf, or pptx'] },
          });
        }
        const fiscalYear = readFiscalYearQuery(req.query['year']);
        const report = await buildBoardPackReport(db, {
          companyId,
          actorId: userId,
          throughPeriodCode: period,
          ...(fiscalYear === null ? {} : { fiscalYear }),
        });
        const bytes = await renderBoardPack(report, format.data);
        res.status(200);
        res.setHeader(
          'content-type',
          format.data === 'pdf'
            ? 'application/pdf'
            : format.data === 'pptx'
              ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
              : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader('content-disposition', `attachment; filename="board-pack-${period}.${format.data}"`);
        res.send(bytes);
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M2 Planning Suite endpoints (SPEC §3.7, DEC-014): scenarios, driver-based plan preview/commit,
   * rolling forecast (active GL actuals + forecast scenario), and scenario comparison.
   */
  app.get(
    '/api/companies/:companyId/planning/scenarios',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const list = await listScenarios(db, companyId);
        res.status(200).json(ScenarioListResponseSchema.parse(list));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/planning/drivers/preview',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const body = parseBody(DriverPlanPreviewRequestSchema, req.body);
        const preview = await previewDriverPlan(db, companyId, body);
        res.status(200).json(DriverPlanPreviewResponseSchema.parse(preview));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/planning/drivers/commit',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may commit driver plans.',
        );
        const body = parseBody(DriverPlanCommitRequestSchema, req.body);
        const result = await db.transaction((tx) =>
          commitDriverPlan(tx, {
            companyId,
            actorId: userId,
            input: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(DriverPlanCommitResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/planning/rolling-forecast',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const fiscalYear = readFiscalYearQuery(req.query['year']);
        if (fiscalYear === null) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: 'The rolling-forecast endpoint requires ?year=.',
            details: { issues: ['year: required'] },
          });
        }
        const scenario = typeof req.query['scenario'] === 'string' ? req.query['scenario'].trim() : '';
        if (!scenario) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: 'The rolling-forecast endpoint requires ?scenario=.',
            details: { issues: ['scenario: required'] },
          });
        }
        const cutoffRaw = req.query['cutoffPeriod'];
        const cutoffPeriod =
          typeof cutoffRaw === 'string' && cutoffRaw.trim().length > 0 ? cutoffRaw.trim() : null;
        const report = await getRollingForecast(db, {
          companyId,
          fiscalYear,
          cutoffPeriod,
          scenarioName: scenario,
        });
        res.status(200).json(RollingForecastResponseSchema.parse(report));
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/planning/compare',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const fiscalYear = readFiscalYearQuery(req.query['year']);
        if (fiscalYear === null) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: 'The scenario compare endpoint requires ?year=.',
            details: { issues: ['year: required'] },
          });
        }
        const base = typeof req.query['base'] === 'string' ? req.query['base'].trim() : '';
        const target = typeof req.query['target'] === 'string' ? req.query['target'].trim() : '';
        if (!base || !target) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: 'The scenario compare endpoint requires ?base= and ?target=.',
            details: { issues: ['base/target: required'] },
          });
        }
        const report = await getScenarioComparison(db, {
          companyId,
          fiscalYear,
          baseScenarioName: base,
          targetScenarioName: target,
        });
        res.status(200).json(ScenarioComparisonResponseSchema.parse(report));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M2 Collaboration & Workflow Engine endpoints (SPEC §3.8, WI-0034):
   * role-guarded member invitations, approval task state machine, anchored comments with @mentions,
   * and job-backed inbox notifications.
   */
  app.get(
    '/api/companies/:companyId/workflow',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const scenarioName =
          typeof req.query['scenario'] === 'string' && req.query['scenario'].trim().length > 0
            ? req.query['scenario'].trim()
            : undefined;
        const overview = await listWorkflowOverview(db, {
          companyId,
          actorId: userId,
          ...(scenarioName === undefined ? {} : { scenarioName }),
        });
        res.status(200).json(WorkflowOverviewResponseSchema.parse(overview));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/members',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const body = parseBody(AddCompanyMemberRequestSchema, req.body);
        const member = await db.transaction((tx) =>
          addCompanyMember(tx, {
            companyId,
            actorId: userId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(CompanyMemberSchema.parse(member));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/workflow/approvals',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const body = parseBody(CreateApprovalTaskRequestSchema, req.body);
        const task = await db.transaction((tx) =>
          createApprovalTask(tx, {
            companyId,
            actorId: userId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(ApprovalTaskSummarySchema.parse(task));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/workflow/approvals/:taskId/transition',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const taskId = readEntityUuidParam(req.params['taskId'], 'taskId');
        const body = parseBody(TransitionApprovalTaskRequestSchema, req.body);
        const task = await db.transaction((tx) =>
          transitionApprovalTaskRecord(tx, {
            companyId,
            actorId: userId,
            taskId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(200).json(ApprovalTaskSummarySchema.parse(task));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/workflow/comments',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const body = parseBody(CreateWorkflowCommentRequestSchema, req.body);
        const comment = await db.transaction((tx) =>
          createWorkflowComment(tx, {
            companyId,
            actorId: userId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(WorkflowCommentSummarySchema.parse(comment));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/workflow/notifications/:notificationId/read',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const notificationId = readEntityUuidParam(req.params['notificationId'], 'notificationId');
        const notification = await db.transaction((tx) =>
          markWorkflowNotificationRead(tx, {
            companyId,
            actorId: userId,
            notificationId,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(200).json(WorkflowNotificationSummarySchema.parse(notification));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M2 Workforce Module endpoints (§2.4 One-Engine Framework Proof, WI-0035):
   * persistent position roster + pure /core/workforce driver compilation + commit through planning engine.
   */
  app.get(
    '/api/companies/:companyId/workforce',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const fiscalYear = readFiscalYearQuery(req.query['year']);
        const workspace = await getWorkforceWorkspace(db, {
          companyId,
          actorId: userId,
          fiscalYear,
        });
        res.status(200).json(WorkforceWorkspaceResponseSchema.parse(workspace));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/workforce/positions',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may modify workforce positions.',
        );
        const body = parseBody(WorkforceSavePositionsRequestSchema, req.body);
        const workspace = await db.transaction((tx) =>
          saveWorkforcePositions(tx, {
            companyId,
            actorId: userId,
            positions: body.positions,
            fiscalYear: body.fiscalYear ?? null,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(200).json(WorkforceWorkspaceResponseSchema.parse(workspace));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/workforce/preview',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const body = parseBody(WorkforcePreviewRequestSchema, req.body);
        const preview = await previewWorkforcePlan(db, {
          companyId,
          request: body,
        });
        res.status(200).json(WorkforcePreviewResponseSchema.parse(preview));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/workforce/commit',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may commit workforce plans.',
        );
        const body = parseBody(WorkforceCommitRequestSchema, req.body);
        const result = await db.transaction((tx) =>
          commitWorkforcePlan(tx, {
            companyId,
            actorId: userId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(WorkforceCommitResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M3 CapEx & Depreciation Operating Module endpoints (SPEC §7.5, WI-0049):
   * Asset roster, depreciation schedule projection, and driver commit through planning engine.
   */
  app.get(
    '/api/companies/:companyId/capex/assets',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const assets = await listCapexAssets(db, companyId);
        res.status(200).json({ assets: assets.map((a) => CapexAssetSchema.parse(a)) });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/capex/assets',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: 'owner' | 'editor' | 'reviewer' | 'viewer' }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role ?? 'viewer';
        if (role !== 'owner' && role !== 'editor') {
          throw new AppError('TENANT_FORBIDDEN', {
            userMessage: 'Only workspace owners and editors can create or modify CapEx assets.',
          });
        }
        const body = parseBody(CapexAssetSchema.omit({ companyId: true }), req.body);
        const saved = await db.transaction((tx) => createCapexAsset(tx, companyId, body));
        res.status(200).json(CapexAssetSchema.parse(saved));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/capex/schedule',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const body = parseBody(CapexScheduleRequestSchema, req.body);
        const assets = await listCapexAssets(db, companyId);
        const summaries = assets.map((asset) =>
          computeAssetDepreciationSchedule(asset, body.periods, body.currencyDecimals),
        );
        res.status(200).json({ summaries: summaries.map((s) => CapexAssetScheduleSummarySchema.parse(s)) });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/capex/commit',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: 'owner' | 'editor' | 'reviewer' | 'viewer' }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role ?? 'viewer';
        if (role !== 'owner' && role !== 'editor') {
          throw new AppError('TENANT_FORBIDDEN', {
            userMessage: 'Only workspace owners and editors can commit CapEx schedules.',
          });
        }
        const body = parseBody(CapexCommitRequestSchema, req.body);
        const result = await db.transaction((tx) =>
          commitCapexScheduleToPlan(tx, {
            companyId,
            scenarioId: body.scenarioId,
            planVersionId: body.planVersionId ?? null,
            fiscalYear: body.fiscalYear ?? null,
            actorId: userId,
            currencyDecimals: body.currencyDecimals,
          }),
        );
        res.status(201).json(CapexCommitResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M2 Variance Analysis endpoints (SPEC §3.10, WI-0036):
   * Flux waterfall bridge over committed BvA + exact Price-Volume-Mix (PVM) bridge.
   */
  app.get(
    '/api/companies/:companyId/variance/flux',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const period = readPeriodQuery(req.query['period']);
        if (period === null) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: 'The flux analysis endpoint requires ?period= (year-to-date through that period).',
            details: { issues: ['period: required'] },
          });
        }
        const fiscalYear = readFiscalYearQuery(req.query['year']);
        const minAbsRaw = req.query['minAbs'];
        const minAbsVariance =
          typeof minAbsRaw === 'string' && minAbsRaw.trim().length > 0 ? minAbsRaw.trim() : undefined;
        const topNRaw = req.query['topN'];
        let topN: number | undefined;
        if (topNRaw !== undefined) {
          const parsedTopN = z.coerce.number().int().min(1).max(100).safeParse(topNRaw);
          if (!parsedTopN.success) {
            throw new AppError('VALIDATION_FAILED', {
              userMessage: 'The topN filter must be an integer between 1 and 100.',
              details: { issues: ['topN: expected integer between 1 and 100'] },
            });
          }
          topN = parsedTopN.data;
        }
        const report = await getFluxAnalysis(db, {
          companyId,
          throughPeriodCode: period,
          ...(fiscalYear === null ? {} : { fiscalYear }),
          ...(minAbsVariance === undefined ? {} : { minAbsVariance }),
          ...(topN === undefined ? {} : { topN }),
        });
        res.status(200).json(FluxAnalysisResponseSchema.parse(report));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/variance/pvm',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const body = parseBody(PvmBridgeRequestSchema, req.body);
        const result = await computeCompanyPvmBridge(db, {
          companyId,
          request: body,
        });
        res.status(200).json(PvmBridgeResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M2 Dashboards v1 & KPI Library (SPEC §3.11, WI-0038):
   * Canonical KPI evaluation + multi-period trend + Report Builder with 100% citation coverage,
   * backed by a fingerprint-invalidated aggregate cache (`RPT2`).
   */
  app.get(
    '/api/companies/:companyId/dashboards',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const period = readPeriodQuery(req.query['period']);
        if (period === null) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: 'The dashboards endpoint requires ?period= (year-to-date through that period).',
            details: { issues: ['period: required'] },
          });
        }
        const fiscalYear = readFiscalYearQuery(req.query['year']);
        const rawTemplate = req.query['template'];
        const parsedTemplate = DashboardReportTemplateIdSchema.safeParse(
          rawTemplate === undefined ? 'executive_summary' : rawTemplate,
        );
        if (!parsedTemplate.success) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: 'The template filter must be executive_summary, cash_and_runway, or plan_performance.',
            details: { issues: ['template: expected executive_summary, cash_and_runway, or plan_performance'] },
          });
        }
        const report = await getDashboardSummary(db, {
          companyId,
          throughPeriodCode: period,
          ...(fiscalYear === null ? {} : { fiscalYear }),
          templateId: parsedTemplate.data,
        });
        res.status(200).json(DashboardSummaryResponseSchema.parse(report));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M4 Analyst Custom KPI Formula Builder (SPEC §13.3 WI-0107C):
   * Evaluates strictly via /core/metrics recursive-descent Decimal AST (zero eval/Function)
   * and persists workspace custom KPIs in #86 ai_chat_thread under `__sys:custom_kpis`.
   */
  const resolveCompanyKpiVariables = async (companyId: string): Promise<Record<string, string>> => {
    const vars: Record<string, string> = {};
    const latestPeriod = await db.query<{ code: string; fiscal_year: number }>(
      `SELECT fp.code, fp.fiscal_year
         FROM gl_entry ge
         JOIN fiscal_period fp ON fp.id = ge.period_id
        WHERE ge.company_id = $1 AND fp.is_adjustment = false
        ORDER BY fp.fiscal_year DESC, fp.period_no DESC
        LIMIT 1`,
      [companyId],
    );
    const periodRow = latestPeriod.rows[0];
    if (periodRow !== undefined) {
      const summary = await getDashboardSummary(db, {
        companyId,
        throughPeriodCode: periodRow.code,
        fiscalYear: periodRow.fiscal_year,
        templateId: 'executive_summary',
      });
      for (const kpi of summary.kpis) {
        if (kpi.value !== null) {
          vars[kpi.key] = kpi.value;
          if (kpi.key.startsWith('pnl.')) {
            vars[`pl.${kpi.key.slice(4)}`] = kpi.value;
          }
        }
      }
    }
    return vars;
  };

  app.post(
    '/api/companies/:companyId/kpis/custom/evaluate',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const body = parseBody(CustomKpiEvaluateRequestSchema, req.body);
        const companyVars = await resolveCompanyKpiVariables(companyId);
        const mergedVariables: Record<string, string> = {
          ...companyVars,
          ...body.variables,
        };
        const outcome = evaluateCustomKpiFormula({
          formula: body.formula,
          variables: mergedVariables,
          scale: body.scale as CurrencyScale,
        });
        if (!outcome.ok) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: outcome.message,
            details: {
              errorCode: outcome.errorCode,
              issues: [`${outcome.errorCode}: ${outcome.message}`],
            },
          });
        }
        res.status(200).json(
          CustomKpiEvaluateResponseSchema.parse({
            ok: true,
            value: outcome.value,
            note: outcome.note,
            formula: body.formula,
            scale: body.scale,
          }),
        );
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/kpis/custom',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const kpis = await listCustomKpiDefinitions(db, companyId);
        res.status(200).json(CustomKpiListResponseSchema.parse({ companyId, kpis }));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/kpis/custom',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may save custom KPI formulas.',
        );
        const body = parseBody(CustomKpiSaveRequestSchema, req.body);
        const companyVars = await resolveCompanyKpiVariables(companyId);
        const mergedVariables: Record<string, string> = {
          ...companyVars,
          ...body.variables,
        };
        const outcome = evaluateCustomKpiFormula({
          formula: body.formula,
          variables: mergedVariables,
          scale: body.scale as CurrencyScale,
        });
        if (!outcome.ok) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: outcome.message,
            details: {
              errorCode: outcome.errorCode,
              issues: [`${outcome.errorCode}: ${outcome.message}`],
            },
          });
        }
        const existing = await listCustomKpiDefinitions(db, companyId);
        const targetId = body.id ?? randomUUID();
        const nowIso = new Date().toISOString();
        const nextDef = {
          id: targetId,
          key: body.key.trim(),
          label: body.label.trim(),
          formula: body.formula.trim(),
          unit: body.unit,
          scale: body.scale,
          lastValue: outcome.value,
          note: outcome.note,
          updatedAt: nowIso,
        };
        const updated = [
          ...existing.filter((item) => item.id !== targetId && item.key !== nextDef.key),
          nextDef,
        ];
        const saved = await upsertCustomKpiDefinitions(db, {
          companyId,
          actorId: userId,
          kpis: updated,
        });
        res.status(201).json(CustomKpiListResponseSchema.parse({ companyId, kpis: saved }));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M2 Data-Only Industry Packs (§2.6, §6.6, WI-0039):
   * Read verified Class A pack catalog and atomically apply a pack's CoA baseline to the company.
   */
  app.get(
    '/api/companies/:companyId/packs',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const packs = listIndustryPacks();
        res.status(200).json(IndustryPackCatalogResponseSchema.parse({ companyId, packs }));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/packs/:packKey/apply',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may apply industry packs.',
        );
        const rawKey = req.params['packKey'];
        const keyStr = Array.isArray(rawKey) ? (rawKey[0] ?? '') : (rawKey ?? '');
        const parsedKey = IndustryPackKeySchema.safeParse(keyStr);
        if (!parsedKey.success) {
          throw new AppError('NOT_FOUND', {
            userMessage: `Industry pack "${keyStr}" does not exist or is deferred past M2.`,
          });
        }
        const result = await db.transaction((tx) =>
          applyIndustryPackToCompany(tx, {
            companyId,
            actorId: userId,
            packKey: parsedKey.data,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(ApplyIndustryPackResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M2 Connectors Framework + Google Sheets, QBO, and Xero Adapters (§11.1, CON1–CON5, WI-0040):
   * Credentials stay write-only server-side; matched normalized entries feed ONE commitImport path.
   */
  app.get(
    '/api/companies/:companyId/connectors',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const overview = await listConnectorsOverview(db, companyId);
        res.status(200).json(ConnectorsOverviewResponseSchema.parse(overview));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/connectors',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may create connectors.',
        );
        const body = parseBody(CreateConnectorRequestSchema, req.body);
        const created = await db.transaction((tx) =>
          createConnectorConfig(tx, {
            companyId,
            actorId: userId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(ConnectorConfigSummarySchema.parse(created));
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/connectors/:connectorId/runs',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const connectorId = readEntityUuidParam(req.params['connectorId'], 'connectorId');
        const runs = await listConnectorRuns(db, { companyId, connectorId });
        res.status(200).json(ConnectorRunsResponseSchema.parse(runs));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/connectors/:connectorId/sync',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may run connector syncs.',
        );
        const connectorId = readEntityUuidParam(req.params['connectorId'], 'connectorId');
        const body = parseBody(SyncConnectorRequestSchema, req.body);
        const result = await db.transaction((tx) =>
          syncConnector(tx, {
            companyId,
            connectorId,
            actorId: userId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(SyncConnectorResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/connectors/:connectorId/feed-mappings',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const connectorId = readEntityUuidParam(req.params['connectorId'], 'connectorId');
        const mappings = await listFeedMappings(db, { companyId, connectorId });
        res.status(200).json(z.array(ConnectorFeedMappingSchema).parse(mappings));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/connectors/:connectorId/feed-mappings',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may configure connector feed mappings.',
        );
        const connectorId = readEntityUuidParam(req.params['connectorId'], 'connectorId');
        const body = parseBody(UpsertFeedMappingRequestSchema, req.body);
        const created = await db.transaction((tx) =>
          upsertFeedMapping(tx, {
            companyId,
            connectorId,
            actorId: userId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(ConnectorFeedMappingSchema.parse(created));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * ERP company-code bridge (`#68 erp_company_code_map`, `WI-0080B`, `M5-A01`):
   * maps SAP S/4HANA & Oracle Fusion external company codes onto tenant-owned entities.
   */
  app.get(
    '/api/companies/:companyId/connectors/erp-company-codes',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const rawProvider = req.query['provider'];
        let provider: ErpCompanyCodeProvider | undefined;
        if (typeof rawProvider === 'string' && rawProvider.length > 0) {
          const parsedProvider = ErpCompanyCodeProviderSchema.safeParse(rawProvider);
          if (!parsedProvider.success) {
            throw new AppError('VALIDATION_FAILED', {
              userMessage: `Unsupported ERP company-code provider filter: ${rawProvider}`,
              details: { provider: rawProvider },
            });
          }
          provider = parsedProvider.data;
        }
        const maps = await listErpCompanyCodeMaps(
          db,
          provider === undefined ? { companyId } : { companyId, provider },
        );
        res.status(200).json(z.array(ErpCompanyCodeMapSchema).parse(maps));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/connectors/erp-company-codes',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may configure ERP company-code mappings.',
        );
        const body = parseBody(UpsertErpCompanyCodeMapRequestSchema, req.body);
        const saved = await db.transaction((tx) =>
          upsertErpCompanyCodeMap(tx, {
            companyId,
            actorId: userId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(ErpCompanyCodeMapSchema.parse(saved));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M2 Completable First-Company Onboarding Checklist (§11.16, DOC3, WI-0043):
   * Tracks real persisted prerequisites and records an audited owner/editor sign-off.
   */
  app.get(
    '/api/companies/:companyId/onboarding/checklist',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const checklist = await getCompanyOnboardingChecklist(db, {
          companyId,
          actorId: userId,
        });
        res.status(200).json(OnboardingChecklistResponseSchema.parse(checklist));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/onboarding/checklist/signoff',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const checklist = await db.transaction((tx) =>
          signOffCompanyOnboardingChecklist(tx, {
            companyId,
            actorId: userId,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(OnboardingChecklistResponseSchema.parse(checklist));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M3 Close Management & Period Locks (§12.6, CLS1–CLS4, WI-0045):
   * Close task DAG templates, per-period close cycles, prerequisite-enforced sign-offs,
   * derived close status, and audited soft/hard-close period lock transitions.
   */
  app.get(
    '/api/companies/:companyId/close',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const year = readFiscalYearQuery(req.query['year']);
        const period = readPeriodQuery(req.query['period']);
        const workspace = await getCloseWorkspace(db, {
          companyId,
          actorId: userId,
          ...(year !== null ? { fiscalYear: year } : {}),
          ...(period !== null ? { periodCode: period } : {}),
        });
        res.status(200).json(CloseWorkspaceResponseSchema.parse(workspace));
      } catch (error) {
        next(error);
      }
    },
  );

  app.put(
    '/api/companies/:companyId/close/templates',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const body = parseBody(UpsertCloseTemplatesRequestSchema, req.body);
        const result = await db.transaction((tx) =>
          upsertCloseTemplates(tx, {
            companyId,
            actorId: userId,
            templates: body.templates,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(200).json(UpsertCloseTemplatesResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/close/cycles',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const body = parseBody(InitializeCloseCycleRequestSchema, req.body);
        const result = await db.transaction((tx) =>
          initializeCloseCycle(tx, {
            companyId,
            actorId: userId,
            fiscalYear: body.fiscalYear,
            periodCode: body.periodCode,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(CloseWorkspaceResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/close/cycles/:cycleId/tasks/:taskId/transition',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const cycleId = readEntityUuidParam(req.params['cycleId'], 'cycleId');
        const taskId = readEntityUuidParam(req.params['taskId'], 'taskId');
        const body = parseBody(TransitionCloseTaskRequestSchema, req.body);
        const result = await db.transaction((tx) =>
          transitionCloseTaskRecord(tx, {
            companyId,
            actorId: userId,
            cycleId,
            taskId,
            action: body.action,
            expectedVersion: body.expectedVersion,
            note: body.note ?? null,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(200).json(CloseWorkspaceResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/close/periods/:periodId/lock',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const periodId = readEntityUuidParam(req.params['periodId'], 'periodId');
        const body = parseBody(TransitionPeriodLockRequestSchema, req.body);
        const result = await db.transaction((tx) =>
          transitionPeriodLockRecord(tx, {
            companyId,
            actorId: userId,
            periodId,
            action: body.action,
            reason: body.reason,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(200).json(CloseWorkspaceResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M3 Exception-Rule Catalog, Owner Exception Inbox & Reversal-Only Rectification Journal
   * (§2.6, §6.6, §7.4, §12.6, WI-0046).
   */
  app.get(
    '/api/companies/:companyId/exceptions',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const year = readFiscalYearQuery(req.query['year']);
        const period = readPeriodQuery(req.query['period']);
        const workspace = await getExceptionsWorkspace(db, {
          companyId,
          actorId: userId,
          ...(year !== null ? { fiscalYear: year } : {}),
          ...(period !== null ? { periodCode: period } : {}),
        });
        res.status(200).json(ExceptionWorkspaceResponseSchema.parse(workspace));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/exceptions/scan',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const body = parseBody(ExceptionScanRequestSchema, req.body ?? {});
        const workspace = await scanCompanyExceptions(db, {
          companyId,
          actorId: userId,
          occurredAt: new Date().toISOString(),
          input: body,
        });
        res.status(200).json(ExceptionWorkspaceResponseSchema.parse(workspace));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/exceptions/:findingId/transition',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const findingId = readEntityUuidParam(req.params['findingId'], 'findingId');
        const body = parseBody(ExceptionTransitionRequestSchema, req.body);
        const workspace = await transitionExceptionFinding(db, {
          companyId,
          actorId: userId,
          findingId,
          occurredAt: new Date().toISOString(),
          input: body,
        });
        res.status(200).json(ExceptionWorkspaceResponseSchema.parse(workspace));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/exceptions/:findingId/rectify',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const findingId = readEntityUuidParam(req.params['findingId'], 'findingId');
        const body = parseBody(RectifyExceptionRequestSchema, req.body);
        const workspace = await rectifyExceptionFinding(db, {
          companyId,
          actorId: userId,
          findingId,
          occurredAt: new Date().toISOString(),
          input: body,
        });
        res.status(200).json(ExceptionWorkspaceResponseSchema.parse(workspace));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M3 Multi-Entity, Multi-Currency & Consolidation/Eliminations with Tie-Out Proof
   * (§2.5, §2.6, §6.6, §7.8, §11.6 FX1–FX5, WI-0047).
   */
  app.get(
    '/api/companies/:companyId/consolidation',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const workspace = await getConsolidationWorkspace(db, companyId);
        res.status(200).json(ConsolidationWorkspaceResponseSchema.parse(workspace));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/consolidation/entities',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may create consolidation entities.',
        );
        const body = parseBody(CreateEntityRequestSchema, req.body);
        const created = await createCompanyEntity(db, {
          companyId,
          actorId: userId,
          request: body,
          occurredAt: UtcInstantSchema.parse(new Date().toISOString()),
        });
        res.status(201).json(ConsolidationEntitySummarySchema.parse(created));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/consolidation/ownerships',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may update entity ownership.',
        );
        const body = parseBody(UpsertEntityOwnershipRequestSchema, req.body);
        const saved = await upsertEntityOwnership(db, {
          companyId,
          actorId: userId,
          request: body,
          occurredAt: UtcInstantSchema.parse(new Date().toISOString()),
        });
        res.status(201).json(EntityOwnershipSummarySchema.parse(saved));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/consolidation/fx-rates',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may upsert FX rates.',
        );
        const body = parseBody(UpsertFxRateRequestSchema, req.body);
        const saved = await upsertFxRate(db, {
          companyId,
          actorId: userId,
          request: body,
          occurredAt: UtcInstantSchema.parse(new Date().toISOString()),
        });
        res.status(201).json(FxRateSummarySchema.parse(saved));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/consolidation/ic-rules',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may create intercompany rules.',
        );
        const body = parseBody(CreateIntercompanyRuleRequestSchema, req.body);
        const saved = await createIntercompanyRule(db, {
          companyId,
          actorId: userId,
          request: body,
          occurredAt: UtcInstantSchema.parse(new Date().toISOString()),
        });
        res.status(201).json(IntercompanyRuleSummarySchema.parse(saved));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/consolidation/fx-revaluation',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const body = parseBody(MonetaryRevaluationRequestSchema, req.body);
        const preview = await previewFxRevaluation(db, {
          companyId,
          request: body,
        });
        res.status(200).json(MonetaryRevaluationResponseSchema.parse(preview));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/consolidation/runs',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may execute consolidation runs.',
        );
        const body = parseBody(RunConsolidationRequestSchema, req.body);
        const run = await executeConsolidationRun(db, {
          companyId,
          actorId: userId,
          request: body,
          occurredAt: UtcInstantSchema.parse(new Date().toISOString()),
        });
        res.status(201).json(ConsolidationRunSummarySchema.parse(run));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M3 13-Week Cash & Treasury Module (§2.6, SPEC.md §7.6, DEC-029):
   * Forecast get (tied to live GL bs.asset.cash), credit facility update, weekly cash lines update.
   */
  app.get(
    '/api/companies/:companyId/treasury/forecast',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const rawScenarioId = typeof req.query['scenarioId'] === 'string' && req.query['scenarioId'].length > 0
          ? readEntityUuidParam(req.query['scenarioId'], 'scenarioId')
          : null;
        const rawPlanVersionId = typeof req.query['planVersionId'] === 'string' && req.query['planVersionId'].length > 0
          ? readEntityUuidParam(req.query['planVersionId'], 'planVersionId')
          : null;
        const forecast = await getTreasuryForecast(db, companyId, rawScenarioId, rawPlanVersionId);
        res.status(200).json(TreasuryForecastPayloadSchema.parse(forecast));
      } catch (error) {
        next(error);
      }
    },
  );

  app.put(
    '/api/companies/:companyId/treasury/facility',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: 'owner' | 'editor' | 'reviewer' | 'viewer' }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role ?? 'viewer';
        if (role !== 'owner' && role !== 'editor') {
          throw new AppError('TENANT_FORBIDDEN', {
            userMessage: 'Only workspace owners and editors can update credit facilities.',
          });
        }
        const body = parseBody(CreditFacilitySchema, req.body);
        const updated = await db.transaction((tx) => upsertCreditFacility(tx, companyId, userId, body));
        res.status(200).json(CreditFacilitySchema.parse(updated));
      } catch (error) {
        next(error);
      }
    },
  );

  app.put(
    '/api/companies/:companyId/treasury/weeks',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: 'owner' | 'editor' | 'reviewer' | 'viewer' }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role ?? 'viewer';
        if (role !== 'owner' && role !== 'editor') {
          throw new AppError('TENANT_FORBIDDEN', {
            userMessage: 'Only workspace owners and editors can update treasury forecast weeks.',
          });
        }
        const body = parseBody(SaveWeeklyCashLinesRequestSchema, req.body);
        const result = await db.transaction((tx) =>
          upsertWeeklyCashLines(tx, {
            companyId,
            actorId: userId,
            scenarioId: body.scenarioId ?? null,
            planVersionId: body.planVersionId ?? null,
            lines: body.lines,
          }),
        );
        res.status(200).json(SaveWeeklyCashLinesResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M3 Sales Quotas & Commission Accrual endpoints (SPEC §7.7, WI-0051B, DEC-030):
   * Rep quota ramp, progressive accelerator tiers, and One-Engine plan commit.
   */
  app.get(
    '/api/companies/:companyId/sales/workspace',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const rawYear = typeof req.query['fiscalYear'] === 'string' ? req.query['fiscalYear'].trim() : '';
        const fiscalYear =
          rawYear.length > 0 && /^\d{4}$/.test(rawYear) ? Number.parseInt(rawYear, 10) : null;
        const workspace = await getSalesWorkspace(db, {
          companyId,
          actorId: userId,
          fiscalYear,
        });
        res.status(200).json(SalesWorkspaceResponseSchema.parse(workspace));
      } catch (error) {
        next(error);
      }
    },
  );

  app.put(
    '/api/companies/:companyId/sales/quotas',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may update sales quotas.',
        );
        const body = parseBody(SaveSalesQuotasRequestSchema, req.body);
        const saved = await db.transaction((tx) =>
          upsertSalesQuotas(tx, {
            companyId,
            actorId: userId,
            quotas: body.quotas,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(200).json({ quotas: saved.map((q) => SalesQuotaInputSchema.parse(q)) });
      } catch (error) {
        next(error);
      }
    },
  );

  app.put(
    '/api/companies/:companyId/sales/tiers',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may update commission tiers.',
        );
        const body = parseBody(SaveCommissionTiersRequestSchema, req.body);
        const saved = await db.transaction((tx) =>
          upsertCommissionTiers(tx, {
            companyId,
            actorId: userId,
            tiers: body.tiers,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(200).json({ tiers: saved.map((t) => CommissionTierInputSchema.parse(t)) });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/sales/commit',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may commit sales plans.',
        );
        const body = parseBody(SalesCommitRequestSchema, req.body);
        const result = await db.transaction((tx) =>
          commitSalesPlan(tx, {
            companyId,
            actorId: userId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(SalesCommitResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M3 SaaS Metrics & Cohort Unit Economics endpoints (SPEC §7.8, WI-0052B, DEC-031):
   * Cohort ARR bridge, retention percentages, and GL-tied unit economics.
   */
  app.get(
    '/api/companies/:companyId/saas/cohorts',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const rawYear = typeof req.query['fiscalYear'] === 'string' ? req.query['fiscalYear'].trim() : '';
        const fiscalYear =
          rawYear.length > 0 && /^\d{4}$/.test(rawYear) ? Number.parseInt(rawYear, 10) : null;
        const rawPeriod =
          typeof req.query['throughPeriodCode'] === 'string' ? req.query['throughPeriodCode'].trim() : null;
        const workspace = await getSaasWorkspace(db, {
          companyId,
          actorId: userId,
          fiscalYear,
          throughPeriodCode: rawPeriod && rawPeriod.length > 0 ? rawPeriod : null,
        });
        res.status(200).json(SaasWorkspaceResponseSchema.parse(workspace));
      } catch (error) {
        next(error);
      }
    },
  );

  app.put(
    '/api/companies/:companyId/saas/cohorts',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may update SaaS cohorts.',
        );
        const body = parseBody(SaveSaasCohortsRequestSchema, req.body);
        const saved = await db.transaction((tx) =>
          upsertSaasCohorts(tx, {
            companyId,
            actorId: userId,
            cohorts: body.cohorts,
            occurredAt: new Date().toISOString(),
          }),
        );
        res
          .status(200)
          .json({ cohorts: saved.map((c) => SaasCohortFactInputSchema.extend({ endingArr: z.string() }).parse(c)) });
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M3 Dimensional Profitability Analytics endpoints (SPEC §7.9, WI-0053B, DEC-032):
   * Rule persistence + GL-tied zero-drift overhead allocation across project/customer/product.
   */
  app.get(
    '/api/companies/:companyId/profitability/rules',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const rawYear = typeof req.query['fiscalYear'] === 'string' ? req.query['fiscalYear'].trim() : '';
        const fiscalYear =
          rawYear.length > 0 && /^\d{4}$/.test(rawYear) ? Number.parseInt(rawYear, 10) : null;
        const rawPeriod =
          typeof req.query['throughPeriodCode'] === 'string'
            ? req.query['throughPeriodCode'].trim()
            : null;
        const workspace = await getProfitabilityWorkspace(db, {
          companyId,
          actorId: userId,
          fiscalYear,
          throughPeriodCode: rawPeriod && rawPeriod.length > 0 ? rawPeriod : null,
        });
        res.status(200).json(ProfitabilityWorkspaceResponseSchema.parse(workspace));
      } catch (error) {
        next(error);
      }
    },
  );

  app.put(
    '/api/companies/:companyId/profitability/rules',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may update profitability allocation rules.',
        );
        const body = parseBody(SaveProfitabilityRulesRequestSchema, req.body);
        const saved = await db.transaction((tx) =>
          upsertAllocationRules(tx, {
            companyId,
            actorId: userId,
            rules: body.rules,
            occurredAt: new Date().toISOString(),
          }),
        );
        res
          .status(200)
          .json({ rules: saved.map((r) => DimensionAllocationRuleInputSchema.parse(r)) });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/profitability/evaluate',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const body = parseBody(EvaluateProfitabilityRequestSchema, req.body);
        const report = await evaluateCompanyProfitability(db, {
          companyId,
          actorId: userId,
          request: body,
        });
        res.status(200).json(ProfitabilityReportSchema.parse(report));
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * M3 Long-Range 3-5Yr Plan & Cited MD&A Bridge endpoints (SPEC §7.10, WI-0054B, DEC-033):
   * Multi-year articulating forecast workspace, save (owner/editor), and approve/lock (owner/reviewer).
   */
  app.get(
    '/api/companies/:companyId/planning/lrp',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const planIdRaw = typeof req.query['planId'] === 'string' ? req.query['planId'].trim() : '';
        const workspace = await getLongRangePlanWorkspace(db, {
          companyId,
          actorId: userId,
          planId: planIdRaw.length > 0 ? planIdRaw : null,
        });
        res.status(200).json(LrpWorkspaceResponseSchema.parse(workspace));
      } catch (error) {
        next(error);
      }
    },
  );

  app.put(
    '/api/companies/:companyId/planning/lrp',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may modify long-range plans.',
        );
        const body = parseBody(SaveLrpRequestSchema, req.body);
        const saved = await db.transaction((tx) =>
          upsertLongRangePlan(tx, {
            companyId,
            actorId: userId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(200).json(LrpStoredPlanSummarySchema.parse(saved));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/planning/lrp/:planId/approve',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'reviewer'],
          'Only workspace owners and reviewers may approve or lock long-range plans.',
        );
        const planIdParam = req.params['planId'];
        const planId = typeof planIdParam === 'string' ? planIdParam.trim() : '';
        if (!planId) {
          throw new AppError('VALIDATION_FAILED', { userMessage: 'Long-range plan id is required.' });
        }
        const body = parseBody(ApproveLrpRequestSchema, req.body);
        const updated = await db.transaction((tx) =>
          updateLongRangePlanStatus(tx, {
            companyId,
            actorId: userId,
            planId,
            targetStatus: body.targetStatus,
            note: body.note,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(200).json(LrpStoredPlanSummarySchema.parse(updated));
      } catch (error) {
        next(error);
      }
    },
  );

  function toIso(val: unknown): string | null {
    if (val === null || val === undefined) return null;
    if (val instanceof Date) return val.toISOString();
    return String(val);
  }

  /**
   * M3 AI Intelligence & Cited Commentary (§10.3, WI-0048B, DEC-026):
   * Policy config, commentary generation & transition, NLQ, and guarded formula evaluation.
   */
  app.get(
    '/api/companies/:companyId/ai/policy',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const policy = await getAiPolicyConfig(db, companyId);
        res.status(200).json(
          AiPolicyConfigSchema.parse({
            id: policy.id,
            companyId: policy.company_id,
            aiEnabled: policy.ai_enabled,
            consentNoticeVersion: policy.consent_notice_version,
            consentRecordedAt: toIso(policy.consent_recorded_at),
            consentRecordedBy: policy.consent_recorded_by,
            maxRequestsPerHour: policy.max_requests_per_hour,
            updatedAt: toIso(policy.updated_at) ?? new Date().toISOString(),
          })
        );
      } catch (error) {
        next(error);
      }
    },
  );

  app.put(
    '/api/companies/:companyId/ai/policy',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: 'owner' | 'editor' | 'reviewer' | 'viewer' }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId]
        );
        const role = memRes.rows[0]?.role || 'viewer';
        if (role !== 'owner') {
          throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only company owners can update AI policy configuration' });
        }
        const schema = z.object({ aiEnabled: z.boolean() });
        const body = parseBody(schema, req.body);
        const policy = await db.transaction((tx) =>
          updateAiPolicyConfig(tx, companyId, userId, body.aiEnabled)
        );
        res.status(200).json(
          AiPolicyConfigSchema.parse({
            id: policy.id,
            companyId: policy.company_id,
            aiEnabled: policy.ai_enabled,
            consentNoticeVersion: policy.consent_notice_version,
            consentRecordedAt: toIso(policy.consent_recorded_at),
            consentRecordedBy: policy.consent_recorded_by,
            maxRequestsPerHour: policy.max_requests_per_hour,
            updatedAt: toIso(policy.updated_at) ?? new Date().toISOString(),
          })
        );
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/ai/commentary/generate',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: 'owner' | 'editor' | 'reviewer' | 'viewer' }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId]
        );
        const role = memRes.rows[0]?.role || 'viewer';
        if (role === 'viewer') {
          throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Viewers cannot generate AI commentary' });
        }
        const body = parseBody(GenerateCommentaryRequestSchema, req.body);
        const preRedacted = redactSensitiveText(body.basis ?? '');
        const slot = await db.transaction((tx) =>
          reserveAiEgressSlot(tx, companyId, userId || null, {
            feature: 'variance_commentary',
            endpoint: req.originalUrl,
            modelUsed: 'gemini-2.5-flash',
            plannedMode: 'deterministic_fallback',
            promptBytes: Buffer.byteLength(preRedacted.redactedText, 'utf8'),
            redactionCount: preRedacted.redactionCount,
            promptHash: sha256Hex(`variance_commentary:${body.periodCode}:${body.statementLineKey}:${preRedacted.redactedText}`),
          }),
        );
        if (!slot.reserved) {
          throw new AppError('RATE_LIMITED', {
            retryAfterMs: 60_000,
            details: {
              currentRequestCount: slot.currentRequestCount,
              maxRequestsPerHour: slot.policy.max_requests_per_hour,
            },
          });
        }

        const periodRes = await db.query<{ id: string }>(
          `SELECT id FROM fiscal_period WHERE company_id = $1 AND code = $2`,
          [companyId, body.periodCode],
        );
        if (periodRes.rows.length === 0) {
          throw new AppError('PERIOD_NOT_FOUND', { userMessage: `Period ${body.periodCode} not found` });
        }
        const periodId = periodRes.rows[0]!.id;

        const statements = await getFinancialStatements(db, {
          companyId,
          actorId: userId,
          throughPeriodCode: body.periodCode,
        });
        const primaryFact = resolveStatementFact(
          statements,
          body.statementLineKey,
          body.periodCode,
          body.basis || 'YTD',
        );
        const facts: EngineFact[] = [primaryFact];

        const chokepointResult = await executeAiChokepoint({
          companyId,
          actorId: userId,
          feature: 'variance_commentary',
          aiEnabled: slot.policy.ai_enabled,
          maxRequestsPerHour: slot.policy.max_requests_per_hour,
          currentRequestCount: slot.currentRequestCount,
          untrustedUserText: body.basis ?? '',
          facts,
        });

        const sentences =
          chokepointResult.sentences.length > 0
            ? [...chokepointResult.sentences]
            : [{ text: chokepointResult.responseText, citationKeys: [primaryFact.citationKey] }];
        const commentary = await db.transaction((tx) =>
          createNarrativeCommentary(tx, companyId, userId || null, {
            periodId,
            statementLineKey: body.statementLineKey,
            status: 'ai_draft',
            provenance: chokepointResult.mode === 'llm' ? 'ai_draft' : 'deterministic_fallback',
            disclosure: chokepointResult.disclosure,
            sentencesJson: sentences,
            citationCoveragePct: chokepointResult.validation?.citationCoveragePct || '100.00%',
          }),
        );

        res.status(201).json(
          GenerateCommentaryResponseSchema.parse({
            commentary: {
              id: commentary.id,
              companyId: commentary.company_id,
              periodId: commentary.period_id,
              statementLineKey: commentary.statement_line_key,
              versionNo: commentary.version_no,
              status: commentary.status,
              provenance: commentary.provenance,
              disclosure: commentary.disclosure,
              sentences,
              citationCoveragePct: commentary.citation_coverage_pct,
              createdAt: toIso(commentary.created_at) ?? new Date().toISOString(),
              approvedAt: toIso(commentary.approved_at),
            },
            mode: chokepointResult.mode,
            redactionCount: chokepointResult.redactionCount,
          }),
        );
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/ai/commentary/:commentaryId/transition',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: 'owner' | 'editor' | 'reviewer' | 'viewer' }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId]
        );
        const role = memRes.rows[0]?.role || 'viewer';
        if (role === 'viewer') {
          throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Viewers cannot transition narrative commentary' });
        }
        const commentaryId = readEntityUuidParam(req.params['commentaryId'], 'commentaryId');
        const body = parseBody(NarrativeTransitionRequestSchema, req.body);
        const updated = await db.transaction((tx) =>
          transitionNarrativeStatus(tx, companyId, userId, commentaryId, body.targetStatus, role, body.editedText)
        );
        res.status(200).json(
          NarrativeCommentarySchema.parse({
            id: updated.id,
            companyId: updated.company_id,
            periodId: updated.period_id,
            statementLineKey: updated.statement_line_key,
            versionNo: updated.version_no,
            status: updated.status,
            provenance: updated.provenance,
            disclosure: updated.disclosure,
            sentences: updated.sentences_json,
            citationCoveragePct: updated.citation_coverage_pct,
            createdAt: toIso(updated.created_at) ?? new Date().toISOString(),
            approvedAt: toIso(updated.approved_at),
          })
        );
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/ai/nlq',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const body = parseBody(NlqRequestSchema, req.body);
        const preRedacted = redactSensitiveText(body.question);
        const slot = await db.transaction((tx) =>
          reserveAiEgressSlot(tx, companyId, userId || null, {
            feature: 'nlq_query',
            endpoint: req.originalUrl,
            modelUsed: 'gemini-2.5-flash',
            plannedMode: 'deterministic_fallback',
            promptBytes: Buffer.byteLength(preRedacted.redactedText, 'utf8'),
            redactionCount: preRedacted.redactionCount,
            promptHash: sha256Hex(`nlq_query:${preRedacted.redactedText}`),
          }),
        );
        if (!slot.reserved) {
          throw new AppError('RATE_LIMITED', {
            retryAfterMs: 60_000,
            details: {
              currentRequestCount: slot.currentRequestCount,
              maxRequestsPerHour: slot.policy.max_requests_per_hour,
            },
          });
        }

        const periodsRes = await db.query<{ code: string }>(
          `SELECT code FROM fiscal_period WHERE company_id = $1 ORDER BY period_no`,
          [companyId],
        );
        const availablePeriods = periodsRes.rows.map((r) => r.code);

        const chokepointResult = await executeAiChokepoint({
          companyId,
          actorId: userId,
          feature: 'nlq_query',
          aiEnabled: slot.policy.ai_enabled,
          maxRequestsPerHour: slot.policy.max_requests_per_hour,
          currentRequestCount: slot.currentRequestCount,
          untrustedUserText: body.question,
          facts: [],
          ...(availablePeriods.length > 0 ? { availablePeriods } : {}),
        });

        const plan = chokepointResult.parsedNlq;
        let resolvedFacts: EngineFact[] = [];
        const effectivePeriod =
          body.periodCode ??
          plan?.periodCode ??
          (availablePeriods.length > 0 ? availablePeriods[availablePeriods.length - 1] ?? null : null);

        if (plan && plan.rejectedReason === null && plan.targetKeys.length > 0 && effectivePeriod) {
          const periodCheck = availablePeriods.includes(effectivePeriod);
          if (periodCheck) {
            const statements = await getFinancialStatements(db, {
              companyId,
              throughPeriodCode: effectivePeriod,
              ...(plan.fiscalYear !== null ? { fiscalYear: plan.fiscalYear } : {}),
            });
            resolvedFacts = plan.targetKeys.map((key) =>
              resolveStatementFact(statements, key, effectivePeriod, 'YTD'),
            );
          }
        }

        const nlqRes = plan
          ? {
              intent: plan.intent,
              targetKeys: plan.targetKeys,
              periodCode: effectivePeriod,
              fiscalYear: plan.fiscalYear,
              answerText: plan.rejectedReason
                ? `Query rejected: ${plan.rejectedReason}`
                : resolvedFacts.length > 0
                  ? resolvedFacts
                      .map((f) => `${f.label} (${f.periodCode}): ${f.value} [cite:${f.citationKey}]`)
                      .join('; ')
                  : `Query intent resolved: ${plan.intent} for target keys [${plan.targetKeys.join(', ')}]`,
              facts: resolvedFacts,
              rejectedReason: plan.rejectedReason,
            }
          : {
              intent: 'unsupported' as const,
              targetKeys: [],
              periodCode: null,
              fiscalYear: null,
              answerText: 'Could not resolve question.',
              facts: [],
              rejectedReason: 'UNSUPPORTED_INTENT',
            };

        res.status(200).json(NlqResponseSchema.parse(nlqRes));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/ai/formula/evaluate',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: 'owner' | 'editor' | 'reviewer' | 'viewer' }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role || 'viewer';
        if (role === 'viewer') {
          throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Viewers cannot evaluate guarded formulas' });
        }
        const body = parseBody(FormulaEvalRequestSchema, req.body);
        const redaction = redactSensitiveText(body.expression);
        const preReservedPromptHash = sha256Hex(`formula_builder:${body.periodCode}:${redaction.redactedText}`);
        const slot = await db.transaction((tx) =>
          reserveAiEgressSlot(tx, companyId, userId || null, {
            feature: 'formula_builder',
            endpoint: req.originalUrl,
            modelUsed: 'gemini-2.5-flash',
            plannedMode: 'deterministic_fallback',
            promptBytes: Buffer.byteLength(redaction.redactedText, 'utf8'),
            redactionCount: redaction.redactionCount,
            promptHash: preReservedPromptHash,
          }),
        );
        if (!slot.reserved) {
          throw new AppError('RATE_LIMITED', {
            retryAfterMs: 60_000,
            details: {
              currentRequestCount: slot.currentRequestCount,
              maxRequestsPerHour: slot.policy.max_requests_per_hour,
            },
          });
        }

        const statements = await getFinancialStatements(db, { companyId, throughPeriodCode: body.periodCode });
        const facts: EngineFact[] = [
          resolveStatementFact(statements, 'pl.revenue', body.periodCode, 'YTD'),
          resolveStatementFact(statements, 'pl.cogs', body.periodCode, 'YTD'),
          resolveStatementFact(statements, 'pl.gross_profit', body.periodCode, 'YTD'),
          resolveStatementFact(statements, 'pl.net_income', body.periodCode, 'YTD'),
          resolveStatementFact(statements, 'bs.totalAssets', body.periodCode, 'YTD'),
        ];
        const factRecord = buildAllStatementFormulaFacts(statements, body.periodCode);
        buildFactsOnlyPrompt({
          feature: 'formula_builder',
          facts,
          untrustedUserText: redaction.redactedText,
        });

        const evaluated = evaluateGuardedFormula(body.expression, factRecord, body.currencyScale);

        res.status(200).json(
          FormulaEvalResponseSchema.parse({
            valid: evaluated.valid,
            normalizedFormula: evaluated.normalizedFormula,
            referencedKeys: evaluated.referencedKeys,
            value: evaluated.value,
            errorCode: evaluated.errorCode,
          }),
        );
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/spreadsheets/:source/pull',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const rawSource = req.params['source'];
        if (rawSource !== 'excel' && rawSource !== 'sheets') {
          throw new AppError('NOT_FOUND');
        }
        const fiscalYear = readFiscalYearQuery(req.query['year']);
        let scenarioName: string | null = null;
        if (req.query['scenario'] !== undefined) {
          const parsedScenario = z.string().trim().min(1).max(120).safeParse(req.query['scenario']);
          if (!parsedScenario.success) {
            throw new AppError('VALIDATION_FAILED', {
              userMessage: 'The scenario query must be a single non-empty scenario name.',
              details: { issues: ['scenario: expected a single non-empty string'] },
            });
          }
          scenarioName = parsedScenario.data;
        }
        const result = await pullSpreadsheetRange(db, {
          companyId,
          source: rawSource,
          fiscalYear,
          scenarioName,
        });
        res.status(200).json(SpreadsheetPullResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  // Local desktop Excel sideloader (`WI-0097B`): the sidecar hands the packaged shell a loopback-only
  // Office manifest. Read for every company member (it is inert XML, and a viewer may still open a
  // workbook read-only); the manifest can never point anywhere but `http://127.0.0.1:<port>`.
  app.get(
    '/api/companies/:companyId/spreadsheets/excel/desktop-manifest',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const rawOrigin = req.query['origin'];
        if (typeof rawOrigin !== 'string' || rawOrigin.trim().length === 0) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: 'The loopback origin of the desktop sidecar is required.',
            details: { issues: ['origin: expected http://127.0.0.1:<port>'] },
          });
        }
        let manifestXml: string;
        try {
          manifestXml = buildDesktopLoopbackExcelManifest({
            loopbackOrigin: rawOrigin,
            companyId,
          });
        } catch (error) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage:
              'The desktop Excel add-in may only be served from the local loopback sidecar.',
            details: {
              issues: [error instanceof Error ? error.message : 'SPREADSHEET_LOOPBACK_ORIGIN_INVALID'],
            },
          });
        }
        res.status(200).json(
          DesktopExcelManifestResponseSchema.parse({
            manifestXml,
            loopbackOrigin: rawOrigin.trim().replace(/\/+$/, ''),
            instructions: [
              'Run the OneFP&A desktop installer, or use the bundled sideload script (no administrator rights).',
              'Open Excel → File → Options → Trust Center → Trusted Add-in Catalogs and point it at the local catalog.',
              'The manifest only ever references http://127.0.0.1, so the workbook stays on this machine.',
            ],
          }),
        );
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/spreadsheets/:source/push',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may push spreadsheet edits.',
        );
        const rawSource = req.params['source'];
        if (rawSource !== 'excel' && rawSource !== 'sheets') {
          throw new AppError('NOT_FOUND');
        }
        const body = parseBody(SpreadsheetPushRequestSchema, req.body);
        const idempotencyKey = req.header('Idempotency-Key') ?? req.header('idempotency-key') ?? '';
        const result = await db.transaction(async (tx) =>
          pushSpreadsheetEdits(tx, {
            companyId,
            actorId: userId,
            source: rawSource,
            idempotencyKey,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(200).json(SpreadsheetPushResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/simulations/run',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may run Monte Carlo simulations.',
        );
        const body = parseBody(MonteCarloRunRequestSchema, req.body);
        const idempotencyKey = req.header('Idempotency-Key') ?? req.header('idempotency-key') ?? '';
        const result = await db.transaction(async (tx) =>
          runAndPersistSimulation(tx, {
            companyId,
            actorId: userId,
            idempotencyKey,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(result.replayed === true ? 200 : 201).json(PersistedSimulationRunSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/simulations',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        let limit = 25;
        if (req.query['limit'] !== undefined) {
          const parsedLimit = z.coerce.number().int().min(1).max(100).safeParse(req.query['limit']);
          if (!parsedLimit.success) {
            throw new AppError('VALIDATION_FAILED', {
              userMessage: 'limit must be an integer between 1 and 100.',
              details: { issues: ['limit: expected integer between 1 and 100'] },
            });
          }
          limit = parsedLimit.data;
        }
        const result = await listCompanySimulations(db, companyId, { limit });
        res.status(200).json(SimulationListResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/simulations/:runId',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const runId = readEntityUuidParam(req.params['runId'], 'runId');
        const result = await getCompanySimulation(db, companyId, runId);
        res.status(200).json(PersistedSimulationRunSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/archiving',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const overview = await getArchivingOverview(db, companyId);
        res.status(200).json(ArchivingOverviewResponseSchema.parse(overview));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/archiving/policies',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const body = parseBody(RetentionPolicyInputSchema, req.body);
        const saved = await db.transaction((tx) =>
          upsertRetentionPolicy(tx, {
            companyId,
            actorId: userId,
            input: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(200).json(RetentionPolicyRecordSchema.parse(saved));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/archiving/archive',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const body = parseBody(ArchiveFiscalYearRequestSchema, req.body);
        const result = await db.transaction((tx) =>
          archiveFiscalYear(tx, {
            companyId,
            actorId: userId,
            fiscalYear: body.fiscalYear,
            reason: body.reason,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(ArchivingMutationResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/archiving/restore',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const body = parseBody(RestoreFiscalYearRequestSchema, req.body);
        const result = await db.transaction((tx) =>
          restoreFiscalYear(tx, {
            companyId,
            actorId: userId,
            fiscalYear: body.fiscalYear,
            reason: body.reason,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(200).json(ArchivingMutationResponseSchema.parse(result));
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/distributions/schedules',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const schedules = await listReportSchedules(db, companyId);
        res.status(200).json(z.array(ReportScheduleRecordSchema).parse(schedules));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/distributions/schedules',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const body = parseBody(CreateReportScheduleRequestSchema, req.body);
        const created = await db.transaction((tx) =>
          createReportSchedule(tx, companyId, userId, body, new Date().toISOString()),
        );
        res.status(201).json(ReportScheduleRecordSchema.parse(created));
      } catch (error) {
        next(error);
      }
    },
  );

  app.patch(
    '/api/companies/:companyId/distributions/schedules/:scheduleId/status',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const scheduleId = readEntityUuidParam(req.params['scheduleId'], 'scheduleId');
        const statusSchema = z.object({ status: z.enum(['active', 'paused']) });
        const body = parseBody(statusSchema, req.body);
        const updated = await db.transaction((tx) =>
          updateScheduleStatus(tx, companyId, userId, scheduleId, body.status, new Date().toISOString()),
        );
        res.status(200).json(ReportScheduleRecordSchema.parse(updated));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/distributions/schedules/:scheduleId/dispatch',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const scheduleId = readEntityUuidParam(req.params['scheduleId'], 'scheduleId');
        const idempotencyKey = req.header('Idempotency-Key') ?? '';
        const periodCode =
          req.body && typeof (req.body as { periodCode?: unknown }).periodCode === 'string'
            ? (req.body as { periodCode: string }).periodCode
            : undefined;
        const result = await db.transaction((tx) =>
          dispatchSchedule(
            tx,
            companyId,
            userId,
            scheduleId,
            idempotencyKey,
            new Date().toISOString(),
            periodCode,
          ),
        );
        res.status(200).json({
          schedule: ReportScheduleRecordSchema.parse(result.schedule),
          dispatched: result.dispatched,
          deliveryStatus: result.deliveryStatus,
          periodCode: result.periodCode,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/distributions/alerts',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const rules = await listAlertRules(db, companyId);
        res.status(200).json(z.array(AlertRuleRecordSchema).parse(rules));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/distributions/alerts',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const body = parseBody(CreateAlertRuleRequestSchema, req.body);
        const created = await db.transaction((tx) =>
          createAlertRule(tx, companyId, userId, body, new Date().toISOString()),
        );
        res.status(201).json(AlertRuleRecordSchema.parse(created));
      } catch (error) {
        next(error);
      }
    },
  );

  app.patch(
    '/api/companies/:companyId/distributions/alerts/:ruleId/status',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const ruleId = readEntityUuidParam(req.params['ruleId'], 'ruleId');
        const statusSchema = z.object({ status: z.enum(['active', 'paused']) });
        const body = parseBody(statusSchema, req.body);
        const updated = await db.transaction((tx) =>
          updateAlertRuleStatus(tx, companyId, userId, ruleId, body.status, new Date().toISOString()),
        );
        res.status(200).json(AlertRuleRecordSchema.parse(updated));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/distributions/alerts/evaluate',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const body = parseBody(EvaluateAlertsRequestSchema, req.body);
        const result = await db.transaction((tx) =>
          evaluateCompanyAlerts(tx, companyId, userId, body, new Date().toISOString()),
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/dimension-policies',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: 'owner' | 'editor' | 'reviewer' | 'viewer' }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role || 'viewer';
        const policies =
          role === 'owner'
            ? await listDimensionPolicies(db, companyId)
            : await listDimensionPoliciesForUser(db, companyId, userId);
        res.status(200).json(z.array(DimensionAccessPolicySchema).parse(policies));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/dimension-policies',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: 'owner' | 'editor' | 'reviewer' | 'viewer' }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role || 'viewer';
        if (role !== 'owner') {
          throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only company owners can manage dimension access policies.' });
        }
        const body = parseBody(CreateDimensionPolicyRequestSchema, req.body);
        const created = await db.transaction(async (tx) => {
          return createDimensionPolicy(tx, {
            companyId,
            userId: body.userId,
            dimensionKind: body.dimensionKind,
            dimensionCode: body.dimensionCode,
            effect: body.effect,
            createdBy: userId,
            occurredAt: new Date().toISOString(),
          });
        });
        res.status(201).json(DimensionAccessPolicySchema.parse(created));
      } catch (error) {
        next(error);
      }
    },
  );

  app.delete(
    '/api/companies/:companyId/dimension-policies/:policyId',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: 'owner' | 'editor' | 'reviewer' | 'viewer' }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role || 'viewer';
        if (role !== 'owner') {
          throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only company owners can manage dimension access policies.' });
        }
        const policyId = readEntityUuidParam(req.params['policyId'], 'policyId');
        const success = await db.transaction(async (tx) => {
          return deleteDimensionPolicy(tx, companyId, policyId, userId, new Date().toISOString());
        });
        if (!success) {
          throw new AppError('NOT_FOUND', { userMessage: 'Dimension access policy not found.' });
        }
        res.status(200).json({ success: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // Get SSO configuration for company
  app.get(
    '/api/companies/:companyId/sso',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const companyId = readEntityUuidParam(req.params['companyId'], 'companyId');
        const { userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: string }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        if (memRes.rows.length === 0) {
          throw new AppError('TENANT_FORBIDDEN', { userMessage: 'You are not a member of this company.' });
        }
        const config = await getSsoConfig(db, companyId);
        if (!config) {
          res.status(200).json(null);
          return;
        }
        res.status(200).json(config);
      } catch (error) {
        next(error);
      }
    },
  );

  // Upsert SSO configuration (owner only)
  app.put(
    '/api/companies/:companyId/sso',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const companyId = readEntityUuidParam(req.params['companyId'], 'companyId');
        const { userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: string }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role || 'viewer';
        if (role !== 'owner') {
          throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only company owners can configure Enterprise SSO.' });
        }

        const parsed = parseBody(UpsertSsoConfigRequestSchema, req.body);
        const validation = validateSsoConfigInput(parsed);
        if (!validation.valid) {
          throw new AppError('VALIDATION_FAILED', { userMessage: validation.error ?? 'Invalid SSO configuration.' });
        }

        const updated = await db.transaction(async (tx) => {
          const resConfig = await upsertSsoConfig(tx, companyId, userId, parsed);
          await appendAuditLog(tx, {
            companyId,
            actorId: userId,
            action: 'sso.config_upsert',
            targetTable: 'sso_provider_config',
            targetId: resConfig.id,
            oldPayload: null,
            newPayload: resConfig,
            occurredAt: new Date().toISOString(),
          });
          return resConfig;
        });

        res.status(200).json(updated);
      } catch (error) {
        next(error);
      }
    },
  );

  // Verify SSO assertion (global and company-scoped)
  app.post(
    ['/api/auth/sso/verify', '/api/companies/:companyId/auth/sso/verify'],
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = parseBody(VerifySsoAssertionRequestSchema, req.body);
        const routeCompanyId = req.params['companyId'];
        const resolvedRouteCompanyId = Array.isArray(routeCompanyId) ? routeCompanyId[0] : routeCompanyId;
        const companyId = resolvedRouteCompanyId ? resolvedRouteCompanyId : parsed.companyId;
        const { userId } = await requireCompanyActor(req);

        const config = await getSsoConfig(db, companyId);
        if (!config) {
          throw new AppError('NOT_FOUND', { userMessage: 'Enterprise SSO is not configured for this company.' });
        }

        const verification = verifySyntheticSsoAssertion(config, parsed.assertion);
        if (!verification.success) {
          const errorCode = verification.errorCode === 'SSO_SIGNATURE_INVALID' ? 'TOKEN_INVALID' : 'TENANT_FORBIDDEN';
          throw new AppError(errorCode, {
            userMessage: verification.message ?? 'SSO authentication failed.',
          });
        }

        await db.transaction(async (tx) => {
          await appendAuditLog(tx, {
            companyId,
            actorId: userId,
            action: 'sso.login_verified',
            targetTable: 'sso_provider_config',
            targetId: config.id,
            oldPayload: null,
            newPayload: { email: parsed.assertion.email, issuer: parsed.assertion.issuer },
            occurredAt: new Date().toISOString(),
          });
        });

        res.status(200).json({ success: true, verifiedEmail: parsed.assertion.email });
      } catch (error) {
        next(error);
      }
    },
  );

  // SOX Rules & Attestations
  app.get(
    '/api/companies/:companyId/sox/rules',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const rules = await listSoxRules(db, companyId);
        res.status(200).json(z.array(ApprovalMatrixRuleSchema).parse(rules));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/sox/rules',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: string }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role || 'viewer';
        if (role !== 'owner') {
          throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only company owners can manage SOX approval matrix rules.' });
        }
        const body = parseBody(CreateApprovalMatrixRuleSchema, req.body);
        const rule = await db.transaction(async (tx) => {
          return createSoxRule(tx, companyId, userId, body, new Date().toISOString());
        });
        res.status(201).json(ApprovalMatrixRuleSchema.parse(rule));
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/sox/attestations',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const attestations = await listControlAttestations(db, companyId);
        res.status(200).json(z.array(ControlAttestationSchema).parse(attestations));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/sox/attestations',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'reviewer'],
          'Only company owners and reviewers may attest SOX controls.',
        );
        const body = parseBody(CreateControlAttestationSchema, req.body);
        const attestation = await db.transaction(async (tx) => {
          return createControlAttestation(tx, companyId, userId, body, new Date().toISOString());
        });
        res.status(201).json(ControlAttestationSchema.parse(attestation));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/sox/evaluate',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const actorRole = await getActorCompanyRole(db, companyId, userId);
        const body = z.object({
          actionKind: z.string(),
          amount: z.string(),
          preparerId: z.string(),
          approverId: z.string().optional(),
          approverRole: z.enum(['viewer', 'editor', 'reviewer', 'approver', 'owner']).optional(),
        }).parse(req.body);

        const rules = await listSoxRules(db, companyId);
        const evaluation = evaluateSoxApproval({
          preparerId: body.preparerId,
          approverId: userId,
          approverRole: actorRole,
          actionKind: body.actionKind,
          amount: body.amount,
          rules,
        });

        if (!evaluation.allowed) {
          throw new AppError('TENANT_FORBIDDEN', {
            userMessage: `SOX approval denied: ${evaluation.code}`,
            details: { code: evaluation.code ?? 'SOX_SOD_VIOLATION', requiredRole: evaluation.requiredRole ?? 'reviewer' },
          });
        }

        res.status(200).json({ allowed: true, requiredRole: evaluation.requiredRole });
      } catch (error) {
        next(error);
      }
    },
  );

  // DSR & Privacy Routes (WI-0067B)
  app.get(
    '/api/companies/:companyId/dsr',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: string }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role || 'viewer';
        if (role !== 'owner') {
          throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only company owners can manage Data Subject Rights (DSR) requests.' });
        }
        const requests = await listDsrRequests(db, companyId);
        res.status(200).json(z.array(DsrRequestSchema).parse(requests));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/dsr',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: string }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role || 'viewer';
        if (role !== 'owner') {
          throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only company owners can create Data Subject Rights (DSR) requests.' });
        }
        const body = parseBody(CreateDsrRequestSchema, req.body);
        const request = await db.transaction(async (tx) => {
          return createDsrRequest(tx, companyId, userId, body, new Date().toISOString());
        });
        res.status(201).json(DsrRequestSchema.parse(request));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/dsr/:id/execute',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner'],
          'Only company owners can execute Data Subject Rights (DSR) requests.',
        );
        const rawId = req.params['id'];
        const requestId = typeof rawId === 'string' ? rawId : Array.isArray(rawId) ? rawId[0] : undefined;
        if (!requestId) throw new AppError('VALIDATION_FAILED', { userMessage: 'Missing DSR request ID.' });

        const execPayload =
          req.body === undefined || req.body === null
            ? undefined
            : parseBody(ExecuteDsrRequestSchema, req.body);

        const executed = await db.transaction(async (tx) => {
          return executeDsrRequest(tx, companyId, userId, requestId, new Date().toISOString(), execPayload);
        });
        res.status(200).json(DsrRequestSchema.parse(executed));
      } catch (error) {
        next(error);
      }
    },
  );

  // The access/portability bundle is generated on demand and never persisted (`WI-0067B`, F-02).
  app.get(
    '/api/companies/:companyId/dsr/:id/export',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner'],
          'Only company owners can download Data Subject Rights (DSR) exports.',
        );
        const rawId = req.params['id'];
        const requestId = typeof rawId === 'string' ? rawId : Array.isArray(rawId) ? rawId[0] : undefined;
        if (!requestId) throw new AppError('VALIDATION_FAILED', { userMessage: 'Missing DSR request ID.' });

        const download = await db.transaction(async (tx) => {
          return downloadDsrExport(tx, companyId, userId, requestId, new Date().toISOString());
        });
        res.setHeader('Content-Disposition', `attachment; filename="onefpa-dsr-export-${requestId}.json"`);
        res.status(200).json({
          requestId,
          requestKind: download.request.requestKind,
          subjectEmailHash: download.request.subjectEmailHash,
          generatedAt: download.generatedAt,
          recordsExported: download.recordsExported,
          exportBundleSha256: download.exportBundleSha256,
          exportBundle: download.exportBundle,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  // FinOps & Observability Route (WI-0068A)
  app.get(
    '/api/companies/:companyId/ops/finops',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const aiCalls = await countAiEgressLastHour(db, companyId);
        const spendUsd = money(aiCalls.toString()).mul('0.02').toFixed(2);
        const budgetUsd = '1000.00';
        const evaluation = evaluateFinOpsBudget({
          monthlySpendUsd: spendUsd,
          monthlyBudgetUsd: budgetUsd,
        });

        res.status(200).json({
          companyId,
          aiCallsLastHour: aiCalls,
          estimatedMonthlySpendUsd: spendUsd,
          monthlyBudgetUsd: budgetUsd,
          evaluation,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  // Billing & Entitlements Routes (WI-0069A, WI-0069B)
  app.get(
    '/api/companies/:companyId/billing',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const sub = await getSubscriptionState(db, companyId);
        const aiCalls = await countAiEgressLastHour(db, companyId);
        res.status(200).json({
          subscription: sub ? SubscriptionStateSchema.parse(sub) : null,
          usage: {
            aiCallsLastHour: aiCalls,
          },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  app.put(
    '/api/companies/:companyId/billing/subscription',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: string }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role || 'viewer';
        if (role !== 'owner') {
          throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only company owners can manage subscriptions.' });
        }
        const body = parseBody(UpsertSubscriptionRequestSchema, req.body);
        const updated = await db.transaction(async (tx) => {
          return upsertSubscriptionState(tx, companyId, userId, body, new Date().toISOString());
        });
        res.status(200).json(SubscriptionStateSchema.parse(updated));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/billing/check',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const feature = typeof req.body?.feature === 'string' ? req.body.feature : 'core_spine';
        await assertCompanyEntitled(db, companyId, feature);
        res.status(200).json({ allowed: true, feature });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/billing/webhooks/stripe',
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const signatureHeader = req.headers['stripe-signature'] as string | undefined;
        const secret = requireIntegrationSecret('stripe', ['STRIPE_WEBHOOK_SECRET']);
        const rawBody =
          (req as RawBodyRequest).rawBody?.toString('utf8') ??
          (typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}));

        const verification = verifyStripeWebhookSignature({
          rawBody,
          signatureHeader,
          secret,
        });

        if (!verification.ok) {
          throw new AppError('TOKEN_INVALID', { userMessage: 'Invalid Stripe webhook signature.' });
        }

        const event = (typeof req.body === 'string' ? JSON.parse(req.body) : req.body) as {
          id?: unknown;
          created?: unknown;
          type?: unknown;
          data?: { object?: Record<string, unknown> };
        };
        const eventType = typeof event?.type === 'string' ? event.type : '';
        const dataObj = event?.data?.object;
        const eventId = typeof event?.id === 'string' && event.id.length > 0 ? event.id : null;
        const eventCreated =
          typeof event?.created === 'number' && Number.isFinite(event.created)
            ? event.created
            : Math.floor(Date.now() / 1000);

        let result: Record<string, unknown> = { received: true };
        if (
          (eventType === 'customer.subscription.updated' || eventType === 'customer.subscription.deleted') &&
          dataObj &&
          eventId
        ) {
          result = await db.transaction((tx) =>
            applyStripeWebhookEvent(tx, {
              eventId,
              eventCreated,
              eventType,
              dataObj,
              occurredAt: new Date().toISOString(),
            }),
          );
        }

        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/billing/portal',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: string }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role || 'viewer';
        if (role !== 'owner') {
          throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only company owners can access the billing portal.' });
        }
        res.status(200).json({
          url: `/setup?companyId=${companyId}&portal=sandbox`,
          returnUrl: `/setup`,
          mode: 'sandbox_portal',
        });
      } catch (error) {
        next(error);
      }
    },
  );

  // Developer & Public API routes (WI-0070A)
  async function assertCompanyOwner(companyId: string, userId: string, message: string): Promise<void> {
    const memRes = await db.query<{ role: string }>(
      `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
      [companyId, userId],
    );
    const role = memRes.rows[0]?.role || 'viewer';
    if (role !== 'owner') {
      throw new AppError('TENANT_FORBIDDEN', { userMessage: message });
    }
  }

  app.get(
    '/api/companies/:companyId/developer/keys',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const keys = await listApiKeys(db, companyId);
        res.status(200).json({ keys });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/developer/keys',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await assertCompanyOwner(companyId, userId, 'Only company owners can mint API keys.');
        const body = parseBody(CreateApiKeySchema, req.body);
        const nowIso = new Date().toISOString();
        const result = await db.transaction((tx) =>
          createApiKey(tx, companyId, userId, body.name, body.scopes, nowIso),
        );
        res.status(201).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  app.delete(
    '/api/companies/:companyId/developer/keys/:keyId',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await assertCompanyOwner(companyId, userId, 'Only company owners can revoke API keys.');
        const keyId = readUuidParam(req.params['keyId']);
        const nowIso = new Date().toISOString();
        await db.transaction((tx) =>
          revokeApiKey(tx, companyId, keyId, userId, nowIso),
        );
        res.status(200).json({ revoked: true });
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/developer/webhooks',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const subscriptions = await listWebhookSubscriptions(db, companyId);
        res.status(200).json({ subscriptions });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/developer/webhooks',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await assertCompanyOwner(companyId, userId, 'Only company owners can register webhook subscriptions.');
        const body = parseBody(CreateWebhookSubscriptionSchema, req.body);
        const nowIso = new Date().toISOString();
        const sub = await db.transaction((tx) =>
          createWebhookSubscription(tx, companyId, userId, body.url, body.events, body.secret, nowIso),
        );
        res.status(201).json(sub);
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/developer/webhooks/:webhookId/ping',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await assertCompanyOwner(companyId, userId, 'Only company owners can trigger webhook test pings.');
        const webhookId = readUuidParam(req.params['webhookId']);
        const nowIso = new Date().toISOString();
        const resResult = await db.transaction((tx) =>
          pingWebhook(tx, companyId, webhookId, userId, nowIso),
        );
        res.status(200).json(resResult);
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/developer/flags',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const flags = await getFeatureFlags(db, companyId);
        res.status(200).json({ flags });
      } catch (error) {
        next(error);
      }
    },
  );

  app.put(
    '/api/companies/:companyId/developer/flags',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await assertCompanyOwner(companyId, userId, 'Only company owners can toggle tenant feature flags.');
        const body = parseBody(SetFeatureFlagSchema, req.body);
        const nowIso = new Date().toISOString();
        await db.transaction((tx) =>
          setFeatureFlag(tx, companyId, userId, body.flagKey, body.enabled, nowIso),
        );
        res.status(200).json({ updated: true });
      } catch (error) {
        next(error);
      }
    },
  );

  async function requireApiKeyActor(
    req: Request,
    requiredScope?: string,
  ): Promise<{ readonly companyId: string; readonly scopes: readonly string[] }> {
    const apiKeyHeader = req.headers['x-api-key'];
    const token = typeof apiKeyHeader === 'string' ? apiKeyHeader.trim() : '';
    const auth = await verifyApiKey(db, token);
    if (!auth) {
      throw new AppError('TOKEN_INVALID', { userMessage: 'Invalid or revoked X-API-Key.' });
    }
    if (requiredScope !== undefined && !auth.scopes.includes(requiredScope)) {
      throw new AppError('TENANT_FORBIDDEN', {
        userMessage: `This API key is missing the required scope (${requiredScope}).`,
        details: { requiredScope },
      });
    }
    return auth;
  }

  app.get('/v1/trial-balance', standardJson, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { companyId } = await requireApiKeyActor(req, 'read:trial_balance');
      const period = readPeriodQuery(req.query['period']);
      const report = await getTrialBalance(db, {
        companyId,
        ...(period === null ? {} : { throughPeriodCode: period }),
      });
      res.status(200).json(report);
    } catch (error) {
      next(error);
    }
  });

  app.get('/v1/statements', standardJson, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { companyId } = await requireApiKeyActor(req, 'read:statements');
      const period = readPeriodQuery(req.query['period']) ?? 'P01';
      const statements = await getFinancialStatements(db, {
        companyId,
        throughPeriodCode: period,
      });
      res.status(200).json(statements);
    } catch (error) {
      next(error);
    }
  });

  app.get('/v1/webhooks', standardJson, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { companyId } = await requireApiKeyActor(req, 'read:webhooks');
      const subscriptions = await listWebhookSubscriptions(db, companyId);
      res.status(200).json({ subscriptions });
    } catch (error) {
      next(error);
    }
  });

  app.get('/v1/flags', standardJson, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { companyId } = await requireApiKeyActor(req, 'read:flags');
      const flags = await getFeatureFlags(db, companyId);
      res.status(200).json({ flags });
    } catch (error) {
      next(error);
    }
  });

  async function resolveCompanyActorId(companyId: string): Promise<string> {
    const res = await db.query<{ user_id: string }>(
      `SELECT user_id FROM membership WHERE company_id = $1 ORDER BY CASE role WHEN 'owner' THEN 1 WHEN 'editor' THEN 2 ELSE 3 END LIMIT 1`,
      [companyId],
    );
    return res.rows[0]?.user_id ?? '00000000-0000-0000-0000-000000000000';
  }

  app.get('/v1/bi/exports/:dataset', standardJson, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { companyId } = await requireApiKeyActor(req, 'read:bi-exports');
      const dataset = String(req.params['dataset'] ?? '');
      const parsedDataset = BiDatasetNameSchema.safeParse(dataset);
      if (!parsedDataset.success) {
        throw new AppError('VALIDATION_FAILED', { userMessage: `Invalid BI dataset: ${dataset}` });
      }
      const actorId = await resolveCompanyActorId(companyId);
      const result = await db.transaction((tx) =>
        exportBiDataset(tx, {
          companyId,
          actorId,
          datasetName: parsedDataset.data,
        }),
      );
      res.status(200).json({
        dataset: parsedDataset.data,
        rowCount: result.manifest.rowCount,
        payloadSha256: result.manifest.payloadSha256,
        totalDebit: result.manifest.totalDebit,
        totalCredit: result.manifest.totalCredit,
        rows: result.rows,
      });
    } catch (error) {
      next(error);
    }
  });

  app.use('/v1/bi', (req: Request, _res: Response, next: NextFunction) => {
    const method = req.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      next(
        new AppError('BI_READONLY_VIOLATION', {
          userMessage: 'BI export endpoints are read-only; mutations are prohibited.',
          details: { method },
        }),
      );
      return;
    }
    next();
  });

  // Unknown public-API paths answer with the typed JSON envelope, never with the SPA shell or the
  // Express default HTML page (`WI-0104A`).
  app.use('/v1', (_req: Request, _res: Response, next: NextFunction) => {
    next(new AppError('NOT_FOUND'));
  });

  // M&A Purchase Accounting & Fundraising Routes (WI-0089B)
  app.get(
    '/api/companies/:companyId/ma/transactions',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const transactions = await listMaTransactions(db, companyId);
        res.status(200).json(z.array(MaTransactionRecordSchema).parse(transactions));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/ma/transactions',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may record M&A transactions.',
        );
        const body = parseBody(CreateMaTransactionRequestSchema, req.body);
        const created = await db.transaction((tx) =>
          createMaTransaction(tx, {
            companyId,
            actorId: userId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(MaTransactionCreateResponseSchema.parse(created));
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/ma/rounds',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const rounds = await listEquityRounds(db, companyId);
        res.status(200).json(z.array(EquityRoundRecordSchema).parse(rounds));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/ma/rounds',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may record equity rounds.',
        );
        const body = parseBody(CreateEquityRoundRequestSchema, req.body);
        const created = await db.transaction((tx) =>
          createEquityRound(tx, {
            companyId,
            actorId: userId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(EquityRoundCreateResponseSchema.parse(created));
      } catch (error) {
        next(error);
      }
    },
  );

  app.get('/api/companies/:companyId/bi/manifests', requireAuth, standardJson, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { companyId } = await requireCompanyActor(req);
      const manifests = await listBiManifests(db, companyId);
      res.status(200).json({ manifests });
    } catch (error) {
      next(error);
    }
  });

  /**
   * Omni-channel approval guard (`WI-0083`, `M5-A03`): an interactive Slack/Teams decision is only
   * honored for a tenant member holding the `owner` or `reviewer` role. Membership alone is not
   * enough — plain `viewer`/`editor` members must never approve their own organisation's tasks.
   */
  async function requireChannelApprover(companyId: string, actorId: string): Promise<'owner' | 'reviewer'> {
    if (!(await isActorMember(db, companyId, actorId))) {
      throw new AppError('TENANT_FORBIDDEN', {
        userMessage: 'The acting user is not a member of this company.',
      });
    }
    const role = await getMemberRole(db, companyId, actorId);
    if (role !== 'owner' && role !== 'reviewer') {
      throw new AppError('TENANT_FORBIDDEN', {
        userMessage: 'Only workspace owners or reviewers may act on approval requests.',
        details: { role },
      });
    }
    return role;
  }

  app.post(
    '/api/integrations/slack/actions',
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const timestamp = req.headers['x-slack-request-timestamp'] as string | undefined;
        const signature = req.headers['x-slack-signature'] as string | undefined;
        if (!timestamp || !signature || !isSlackTimestampFresh(timestamp)) {
          throw new AppError('OMNI_SIGNATURE_INVALID', {
            userMessage: 'Slack request signature or timestamp (+/- 300s) is invalid.',
          });
        }
        const secret = requireIntegrationSecret('slack', [
          'ONEFPA_SLACK_SIGNING_SECRET',
          'SLACK_SIGNING_SECRET',
        ]);
        const rawBody =
          (req as RawBodyRequest).rawBody?.toString('utf8') ??
          (typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}));
        const baseString = buildSlackSignatureBaseString(timestamp, rawBody);
        const expectedSig = 'v0=' + createHmac('sha256', secret).update(baseString).digest('hex');
        let expectedBuf: Buffer;
        let providedBuf: Buffer;
        try {
          expectedBuf = Buffer.from(expectedSig);
          providedBuf = Buffer.from(signature);
        } catch {
          throw new AppError('OMNI_SIGNATURE_INVALID');
        }
        if (expectedBuf.length !== providedBuf.length || !timingSafeEqual(expectedBuf, providedBuf)) {
          throw new AppError('OMNI_SIGNATURE_INVALID');
        }

        const action = parseOmniApprovalAction(typeof req.body === 'string' ? JSON.parse(req.body) : req.body);
        const actorRole = await requireChannelApprover(action.companyId, action.actorId);

        const task = await db.transaction((tx) =>
          transitionApprovalTaskRecord(tx, {
            companyId: action.companyId,
            actorId: action.actorId,
            taskId: action.taskId,
            request: {
              targetStatus: action.decision === 'approve' ? 'approved' : 'rejected',
              reason: action.comment,
            },
            occurredAt: new Date().toISOString(),
          }),
        );

        res.status(200).json({
          success: true,
          actorRole,
          status: task.status,
          notification: buildOmniNotificationPayload({
            channel: '#finance-approvals',
            taskId: task.id,
            status: task.status === 'approved' ? 'approved' : task.status === 'rejected' ? 'rejected' : 'pending',
            deepLinkPath: `/board-pack`,
            summary: `Task ${task.title} was ${task.status} via Slack interactive action`,
          }),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/integrations/teams/actions',
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const signature = req.headers['x-teams-signature'] as string | undefined;
        if (!signature) {
          throw new AppError('OMNI_SIGNATURE_INVALID');
        }
        const secret = requireIntegrationSecret('teams', [
          'ONEFPA_TEAMS_SIGNING_SECRET',
          'TEAMS_WEBHOOK_SECRET',
        ]);
        const rawBody =
          (req as RawBodyRequest).rawBody?.toString('utf8') ??
          (typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}));
        const expectedSig = createHmac('sha256', secret).update(rawBody).digest('hex');
        let expectedBuf: Buffer;
        let providedBuf: Buffer;
        try {
          expectedBuf = Buffer.from(expectedSig, 'hex');
          providedBuf = Buffer.from(signature, 'hex');
        } catch {
          throw new AppError('OMNI_SIGNATURE_INVALID');
        }
        if (expectedBuf.length !== providedBuf.length || !timingSafeEqual(expectedBuf, providedBuf)) {
          throw new AppError('OMNI_SIGNATURE_INVALID');
        }

        const action = parseOmniApprovalAction(typeof req.body === 'string' ? JSON.parse(req.body) : req.body);
        const actorRole = await requireChannelApprover(action.companyId, action.actorId);

        const task = await db.transaction((tx) =>
          transitionApprovalTaskRecord(tx, {
            companyId: action.companyId,
            actorId: action.actorId,
            taskId: action.taskId,
            request: {
              targetStatus: action.decision === 'approve' ? 'approved' : 'rejected',
              reason: action.comment,
            },
            occurredAt: new Date().toISOString(),
          }),
        );

        res.status(200).json({
          success: true,
          actorRole,
          status: task.status,
          notification: buildOmniNotificationPayload({
            channel: 'Teams Finance Channel',
            taskId: task.id,
            status: task.status === 'approved' ? 'approved' : task.status === 'rejected' ? 'rejected' : 'pending',
            deepLinkPath: `/board-pack`,
            summary: `Task ${task.title} was ${task.status} via Microsoft Teams interactive action`,
          }),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  // Data Residency Routes (WI-0084B)
  app.get(
    '/api/companies/:companyId/residency',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const dataRegion = await getCompanyDataRegion(db, companyId);
        const events = await listResidencyEvents(db, companyId);
        res.status(200).json({
          dataRegion,
          events: z.array(ResidencyPolicyEventSchema).parse(events),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  app.patch(
    '/api/companies/:companyId/residency',
    requireAuth,
    standardJson,
    async (req: Request, _res: Response, next: NextFunction) => {
      try {
        // Authentication (401) and tenant membership (403) are resolved BEFORE the immutability
        // verdict, so an unauthenticated or foreign-tenant caller can never probe the region (M5-A04).
        await requireCompanyActor(req);
        throw new AppError('REGION_IMMUTABLE', {
          userMessage: 'Company data residency region cannot be changed post-creation.',
        });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/residency/check',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: string }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role || 'viewer';
        if (role !== 'owner') {
          throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only company owners can perform residency egress checks.' });
        }

        const body = parseBody(CheckResidencyEgressRequestSchema, req.body);
        const companyRegion = DataRegionSchema.parse(await getCompanyDataRegion(db, companyId));
        const evaluation = evaluateRegionEgress({
          companyRegion,
          targetRegion: body.targetRegion,
          explicitOverrideReason: body.explicitOverrideReason ?? null,
        });

        const eventKind = body.explicitOverrideReason ? 'override_approved' : 'egress_check';
        const event = await db.transaction(async (tx) => {
          return logResidencyPolicyEvent(
            tx,
            companyId,
            userId,
            eventKind,
            companyRegion,
            body.targetRegion,
            evaluation.allowed,
            body.explicitOverrideReason ?? (evaluation.allowed ? 'Normal regional egress' : 'Region mismatch without override'),
            new Date().toISOString(),
          );
        });

        if (!evaluation.allowed) {
          throw new AppError('RESIDENCY_EGRESS_BLOCKED', {
            userMessage: 'Data egress to target region is blocked by data residency policy.',
            details: { companyRegion, targetRegion: body.targetRegion },
          });
        }

        res.status(200).json({
          evaluation,
          event: ResidencyPolicyEventSchema.parse(event),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  // Public Benchmarks Routes (WI-0085B)
  app.get(
    '/api/companies/:companyId/benchmarks',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const series = await listBenchmarkSeries(db, companyId);
        res.status(200).json({ series });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/benchmarks/publish',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: string }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role || 'viewer';
        if (role !== 'owner') {
          throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only company owners can publish benchmark cohorts.' });
        }

        const body = parseBody(BenchmarkCohortRequestSchema, req.body);
        const result = computeBenchmarkCohort({
          metricKey: body.metricKey,
          vertical: body.vertical,
          samples: body.samples,
          minCohortSize: body.minCohortSize,
        });

        const vintage = new Date().toISOString().slice(0, 7);
        const now = new Date().toISOString();
        const record = await db.transaction(async (tx) => {
          return publishBenchmarkCohort(
            tx,
            companyId,
            userId,
            body.vertical,
            body.metricKey,
            result,
            vintage,
            now,
          );
        });

        res.status(200).json({
          result: BenchmarkCohortResultSchema.parse(result),
          record,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  // Marketplace Routes (WI-0086B)
  app.get(
    '/api/companies/:companyId/marketplace/listings',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const listings = await listMarketplaceListings(db, companyId);
        res.status(200).json({ listings });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/marketplace/listings',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: string }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role || 'viewer';
        if (role !== 'owner') {
          throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only company owners can publish marketplace listings.' });
        }

        const body = parseBody(CreateListingRequestSchema, req.body);
        // `manifestSha256` is caller-supplied and re-derived inside `verifyListingManifest`, so a
        // tampered manifest digest is a reachable 422 instead of an always-passing no-op (M5-A06).
        const manifestSha256 = body.manifestSha256;

        const verify = verifyListingManifest({
          slug: body.slug,
          version: body.version,
          publisherKey: body.publisherKey,
          requestedScopes: body.requestedScopes,
          manifestSha256,
          signatureHex: body.signatureHex,
        });

        if (!verify.valid) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: `Marketplace listing verification failed: ${verify.code}`,
            details: { code: verify.code },
          });
        }

        const now = new Date().toISOString();
        const listing = await db.transaction(async (tx) => {
          return createMarketplaceListing(
            tx,
            companyId,
            userId,
            {
              slug: body.slug,
              name: body.name,
              publisherKey: body.publisherKey,
              version: body.version,
              requestedScopes: body.requestedScopes,
              manifestSha256,
              signatureHex: body.signatureHex,
            },
            now,
          );
        });

        res.status(201).json({ listing });
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/marketplace/installs',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const installs = await listMarketplaceInstalls(db, companyId);
        res.status(200).json({ installs });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/marketplace/installs',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: string }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role || 'viewer';
        if (role !== 'owner') {
          throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only company owners can install marketplace listings.' });
        }

        const body = parseBody(InstallListingRequestSchema, req.body);
        if (!body.consentConfirmed) {
          throw new AppError('VALIDATION_FAILED', { userMessage: 'Explicit scope consent confirmation is required.' });
        }

        const listings = await listMarketplaceListings(db, companyId);
        const listing = listings.find((l) => l.id === body.listingId);
        if (!listing) {
          throw new AppError('NOT_FOUND', { userMessage: 'Marketplace listing not found.' });
        }

        const scopeCheck = validateGrantedScopes(listing.requestedScopes, body.grantedScopes);
        if (!scopeCheck.valid) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: `Granted scopes exceed requested scopes: ${scopeCheck.code}`,
            details: { code: scopeCheck.code },
          });
        }

        const now = new Date().toISOString();
        const install = await db.transaction(async (tx) => {
          return installMarketplaceListing(
            tx,
            companyId,
            userId,
            body.listingId,
            body.grantedScopes,
            now,
          );
        });

        res.status(201).json({ install });
      } catch (error) {
        next(error);
      }
    },
  );

  app.delete(
    '/api/companies/:companyId/marketplace/installs/:installId',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const memRes = await db.query<{ role: string }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        const role = memRes.rows[0]?.role || 'viewer';
        if (role !== 'owner') {
          throw new AppError('TENANT_FORBIDDEN', { userMessage: 'Only company owners can uninstall marketplace listings.' });
        }

        const rawId = req.params['installId'];
        const installId = Array.isArray(rawId) ? rawId[0] : rawId;
        if (!installId) {
          throw new AppError('VALIDATION_FAILED', { userMessage: 'Install ID is required.' });
        }

        const now = new Date().toISOString();
        const install = await db.transaction(async (tx) => {
          return uninstallMarketplaceInstall(tx, companyId, userId, installId, now);
        });

        res.status(200).json({ install });
      } catch (error) {
        next(error);
      }
    },
  );

  // Plugin Runtime Routes (WI-0090B, 0034)
  app.get(
    '/api/companies/:companyId/plugins/runs',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const runs = await listPluginRuns(db, companyId);
        res.status(200).json(z.array(PluginRunRecordSchema).parse(runs));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/plugins/:listingId/evaluate',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may evaluate plugins.',
        );
        const rawId = req.params['listingId'];
        const listingId = Array.isArray(rawId) ? rawId[0] : rawId;
        if (!listingId) {
          throw new AppError('VALIDATION_FAILED', { userMessage: 'Listing ID is required.' });
        }
        const body = parseBody(EvaluatePluginRequestSchema, req.body);
        const outcome = await db.transaction((tx) =>
          evaluatePluginListing(tx, {
            companyId,
            actorId: userId,
            listingId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json({
          run: PluginRunRecordSchema.parse(outcome.run),
          evaluation: outcome.evaluation,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  // AI Copilot Routes (WI-0091B, 0035) — propose is inert, apply is explicit.
  app.get(
    '/api/companies/:companyId/ai/copilot/sessions',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const sessions = await listCopilotSessions(db, companyId);
        res.status(200).json(z.array(CopilotSessionRecordSchema).parse(sessions));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/ai/copilot/propose',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may create AI copilot proposals.',
        );
        const body = parseBody(CopilotStressProposalRequestSchema, req.body);
        const outcome = await db.transaction((tx) =>
          proposeCopilotStress(tx, {
            companyId,
            actorId: userId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(CopilotProposeResponseSchema.parse(outcome));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/ai/copilot/:sessionId/apply',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner', 'editor'],
          'Only workspace owners and editors may apply AI copilot proposals.',
        );
        const rawId = req.params['sessionId'];
        const sessionId = Array.isArray(rawId) ? rawId[0] : rawId;
        if (!sessionId) {
          throw new AppError('VALIDATION_FAILED', { userMessage: 'Session ID is required.' });
        }
        const session = await db.transaction((tx) =>
          applyCopilotSession(tx, {
            companyId,
            actorId: userId,
            sessionId,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(200).json(CopilotSessionRecordSchema.parse(session));
      } catch (error) {
        next(error);
      }
    },
  );

  // Ecosystem Publisher & Payout Routes (WI-0092A, 0036)
  app.get(
    '/api/companies/:companyId/marketplace/publishers',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const publishers = await listPublishers(db, companyId);
        res.status(200).json(z.array(PublisherAccountSchema).parse(publishers));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/marketplace/publishers',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner'],
          'Only company owners may register marketplace publishers.',
        );
        const body = parseBody(CreatePublisherRequestSchema, req.body);
        const publisher = await db.transaction((tx) =>
          createPublisher(tx, {
            companyId,
            actorId: userId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(PublisherAccountSchema.parse(publisher));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/marketplace/publishers/:publisherId/revoke',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner'],
          'Only company owners may revoke marketplace publishers.',
        );
        const rawId = req.params['publisherId'];
        const publisherId = Array.isArray(rawId) ? rawId[0] : rawId;
        if (!publisherId) {
          throw new AppError('VALIDATION_FAILED', { userMessage: 'Publisher ID is required.' });
        }
        const outcome = await db.transaction((tx) =>
          revokePublisher(tx, {
            companyId,
            actorId: userId,
            publisherId,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(200).json({
          publisher: PublisherAccountSchema.parse(outcome.publisher),
          revokedInstalls: outcome.revokedInstalls,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/marketplace/payouts',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const payouts = await listMarketplacePayouts(db, companyId);
        res.status(200).json(z.array(MarketplacePayoutSchema).parse(payouts));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/marketplace/payouts',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner'],
          'Only company owners may disburse marketplace payouts.',
        );
        const body = parseBody(CreateMarketplacePayoutRequestSchema, req.body);
        const created = await db.transaction((tx) =>
          createMarketplacePayout(tx, {
            companyId,
            actorId: userId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(MarketplacePayoutCreateResponseSchema.parse(created));
      } catch (error) {
        next(error);
      }
    },
  );

  // Licensed Partner Benchmark Routes (WI-0093A, 0037)
  app.get(
    '/api/companies/:companyId/benchmarks/partner-feeds',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const feeds = await listPartnerBenchmarkFeeds(db, companyId);
        res.status(200).json(z.array(PartnerBenchmarkFeedRecordSchema).parse(feeds));
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/benchmarks/partner-feeds',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireCompanyRole(
          db,
          companyId,
          userId,
          ['owner'],
          'Only company owners may ingest licensed partner benchmark feeds.',
        );
        const body = parseBody(IngestPartnerBenchmarkFeedRequestSchema, req.body);
        const feed = await db.transaction((tx) =>
          ingestPartnerBenchmarkFeed(tx, {
            companyId,
            actorId: userId,
            request: body,
            occurredAt: new Date().toISOString(),
          }),
        );
        res.status(201).json(PartnerBenchmarkFeedRecordSchema.parse(feed));
      } catch (error) {
        next(error);
      }
    },
  );

  // Desktop local backup & restore (WI-0095A, DESK1/SEC4). Metadata + audit tip only — never secrets.
  app.post(
    '/api/companies/:companyId/desktop/backup',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const ownerRes = await db.query<{ role: string }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        if (ownerRes.rows[0]?.role !== 'owner') {
          throw new AppError('TENANT_FORBIDDEN', {
            userMessage: 'Only company owners may export a local desktop backup.',
          });
        }
        const companyRes = await db.query<{ name: string; base_currency: string }>(
          `SELECT name, base_currency FROM company WHERE id = $1`,
          [companyId],
        );
        const company = companyRes.rows[0];
        if (company === undefined) {
          throw new AppError('NOT_FOUND', { userMessage: 'That company workspace does not exist.' });
        }
        const countRes = await db.query<{ count: string | number }>(
          `SELECT COUNT(*)::int AS count FROM audit_log WHERE company_id = $1`,
          [companyId],
        );
        const tipRes = await db.query<{ entry_hash: string }>(
          `SELECT entry_hash
             FROM audit_log
            WHERE company_id = $1
            ORDER BY occurred_at DESC, created_at DESC, id DESC
            LIMIT 1`,
          [companyId],
        );
        const auditTipHash = tipRes.rows[0]?.entry_hash ?? null;
        const auditEntryCount = Number(countRes.rows[0]?.count ?? '0');
        const exportedAt = new Date().toISOString();
        const snapshotSha256 = sha256Hex(
          JSON.stringify({
            formatVersion: 'onefpa.desktop.backup.v1',
            companyId,
            companyName: company.name,
            baseCurrency: company.base_currency,
            exportedAt,
            auditTipHash,
            auditEntryCount,
          }),
        );
        const envelope = {
          formatVersion: 'onefpa.desktop.backup.v1' as const,
          companyId,
          companyName: company.name,
          baseCurrency: company.base_currency,
          exportedAt,
          auditTipHash,
          auditEntryCount,
          snapshotSha256,
        };
        await db.transaction((tx) =>
          appendAuditLog(tx, {
            companyId,
            actorId: userId,
            action: 'desktop.backup_exported',
            targetTable: 'company',
            targetId: companyId,
            oldPayload: null,
            newPayload: { snapshotSha256, auditEntryCount },
            occurredAt: exportedAt,
          }),
        );
        res.status(200).json(
          DesktopBackupResponseSchema.parse({
            envelope,
            fileSuggestedName: `onefpa-${companyId}-${exportedAt.slice(0, 10)}.backup.json`,
          }),
        );
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/desktop/restore',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        const ownerRes = await db.query<{ role: string }>(
          `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
          [companyId, userId],
        );
        if (ownerRes.rows[0]?.role !== 'owner') {
          throw new AppError('TENANT_FORBIDDEN', {
            userMessage: 'Only company owners may restore a local desktop backup.',
          });
        }
        const body = parseBody(DesktopRestoreRequestSchema, req.body);
        const envelope = body.envelope;
        if (envelope.companyId !== companyId) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: 'The backup envelope belongs to a different workspace.',
            details: { code: 'SNAPSHOT_COMPANY_MISMATCH' },
          });
        }
        const recomputed = sha256Hex(
          JSON.stringify({
            formatVersion: envelope.formatVersion,
            companyId: envelope.companyId,
            companyName: envelope.companyName,
            baseCurrency: envelope.baseCurrency,
            exportedAt: envelope.exportedAt,
            auditTipHash: envelope.auditTipHash,
            auditEntryCount: envelope.auditEntryCount,
          }),
        );
        if (recomputed !== envelope.snapshotSha256) {
          throw new AppError('VALIDATION_FAILED', {
            userMessage: 'The backup checksum does not match its contents.',
            details: { code: 'SNAPSHOT_CHECKSUM_MISMATCH' },
          });
        }
        const occurredAt = new Date().toISOString();
        await db.transaction((tx) =>
          appendAuditLog(tx, {
            companyId,
            actorId: userId,
            action: 'desktop.backup_restored',
            targetTable: 'company',
            targetId: companyId,
            oldPayload: null,
            newPayload: { snapshotSha256: envelope.snapshotSha256, auditTipHash: envelope.auditTipHash },
            occurredAt,
          }),
        );
        res.status(200).json(
          DesktopRestoreResponseSchema.parse({
            restored: true,
            companyId,
            auditTipHash: envelope.auditTipHash,
            snapshotSha256: envelope.snapshotSha256,
          }),
        );
      } catch (error) {
        next(error);
      }
    },
  );

  // Optional local↔cloud desktop sync (`WI-0098A`, `0038 desktop_sync_checkpoint`, `DESK1`, `D7`).
  const syncStatus = async (
    companyId: string,
    params: { readonly localSnapshotSha256?: string; readonly remoteSnapshotSha256?: string },
  ): Promise<ReturnType<typeof DesktopSyncStatusResponseSchema.parse>> => {
    const previous = await getLatestCheckpoint(db, companyId);
    const audit = await verifyCompanyAuditLog(db, companyId);
    const localHash = params.localSnapshotSha256 ?? previous?.localSnapshotSha256 ?? '';
    const remoteHash = params.remoteSnapshotSha256 ?? previous?.remoteSnapshotSha256 ?? '';
    // A workspace with no checkpoint yet has nothing to compare: it is simply "in sync" with itself
    // (`firstSync: true` tells the UI there is no remote agreement recorded). Once a checkpoint and
    // hashes exist, the evaluation is the real three-way comparison from `/core`.
    const evaluation =
      localHash.length === 0 && remoteHash.length === 0
        ? ({ state: 'in_sync', action: 'noop' } as const)
        : evaluateSyncCheckpoint({
            baseHash: previous?.remoteSnapshotSha256 ?? localHash,
            localHash,
            remoteHash,
            auditChainValid: audit.valid,
          });
    return DesktopSyncStatusResponseSchema.parse({
      companyId,
      firstSync: previous === null,
      checkpoint: previous,
      evaluation: { state: evaluation.state, action: evaluation.action },
      conflictNotice:
        evaluation.state === 'conflict'
          ? 'Local and remote snapshots diverged. Both sides are intact; choose which one to keep before syncing.'
          : evaluation.state === 'blocked'
            ? 'The audit chain does not verify. Sync is blocked until the chain is repaired.'
            : null,
    });
  };

  const requireSyncEditor = async (
    companyId: string,
    userId: string,
  ): Promise<void> => {
    const roleRes = await db.query<{ role: string }>(
      `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
      [companyId, userId],
    );
    const role = roleRes.rows[0]?.role;
    if (role !== 'owner' && role !== 'editor') {
      throw new AppError('TENANT_FORBIDDEN', {
        userMessage: 'Only owners and editors may run a desktop sync.',
      });
    }
  };

  app.get(
    '/api/companies/:companyId/desktop/sync/status',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const readHash = (key: string): string | undefined => {
          const raw = req.query[key];
          return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
        };
        const localHash = readHash('localSnapshotSha256');
        const remoteHash = readHash('remoteSnapshotSha256');
        res.status(200).json(
          await syncStatus(companyId, {
            ...(localHash === undefined ? {} : { localSnapshotSha256: localHash }),
            ...(remoteHash === undefined ? {} : { remoteSnapshotSha256: remoteHash }),
          }),
        );
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/desktop/sync/push',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireSyncEditor(companyId, userId);
        const body = parseBody(DesktopSyncPushRequestSchema, req.body);
        const previous = await getLatestCheckpoint(db, companyId, body.remoteLabel);
        const audit = await verifyCompanyAuditLog(db, companyId);
        const plan = planSync({
          previous,
          localSnapshotSha256: body.localSnapshotSha256,
          remoteSnapshotSha256: body.remoteSnapshotSha256,
          auditChainValid: audit.valid,
          direction: 'push',
        });

        // A push that finds nothing to send records the agreement and writes an audit entry.
        const occurredAt = new Date().toISOString();
        const checkpoint = await db.transaction((tx) =>
          recordSyncCheckpoint(tx, {
            companyId,
            actorId: userId,
            remoteLabel: body.remoteLabel,
            direction: 'push',
            localSnapshotSha256: body.localSnapshotSha256,
            remoteSnapshotSha256: body.remoteSnapshotSha256,
            status: plan.state === 'local_ahead' ? 'in_sync' : plan.state,
            conflictPolicy: plan.conflictPolicy,
            lastAuditHash: `audit-checked:${String(audit.checkedCount)}`,
            occurredAt,
            auditAction: 'desktop.sync_pushed',
          }),
        );
        res.status(201).json(
          DesktopSyncMutationResponseSchema.parse({
            checkpoint,
            state: checkpoint.status,
            action: plan.action,
            replayed: false,
          }),
        );
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/desktop/sync/pull',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireSyncEditor(companyId, userId);
        const body = parseBody(DesktopSyncPullRequestSchema, req.body);
        const previous = await getLatestCheckpoint(db, companyId, body.remoteLabel);
        const audit = await verifyCompanyAuditLog(db, companyId);
        const plan = planSync({
          previous,
          localSnapshotSha256: body.localSnapshotSha256,
          remoteSnapshotSha256: body.remoteSnapshotSha256,
          auditChainValid: audit.valid,
          direction: 'pull',
          ...(body.resolution === undefined ? {} : { resolution: body.resolution }),
        });
        const occurredAt = new Date().toISOString();
        const checkpoint = await db.transaction((tx) =>
          recordSyncCheckpoint(tx, {
            companyId,
            actorId: userId,
            remoteLabel: body.remoteLabel,
            direction: 'pull',
            localSnapshotSha256: body.remoteSnapshotSha256,
            remoteSnapshotSha256: body.remoteSnapshotSha256,
            status: plan.state === 'conflict' ? 'in_sync' : plan.state,
            conflictPolicy: plan.conflictPolicy,
            lastAuditHash: `audit-checked:${String(audit.checkedCount)}`,
            occurredAt,
            auditAction: 'desktop.sync_pulled',
          }),
        );
        res.status(201).json(
          DesktopSyncMutationResponseSchema.parse({
            checkpoint,
            state: checkpoint.status,
            action: plan.action,
            replayed: false,
          }),
        );
      } catch (error) {
        next(error);
      }
    },
  );



  const ZERO_SHA256 = '0'.repeat(64);
  const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

  const WorkspaceSyncPushRequestSchema = z.object({
    envelope: WorkspaceEnvelopeSchema,
    baseSha256: z.string().regex(/^[0-9a-f]{64}$/),
    driveSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    resolution: ConflictResolutionChoiceSchema.optional(),
  });

  const WorkspaceBackupRequestSchema = z.object({
    id: z.string().uuid(),
    snapshotSha256: z.string().regex(/^[0-9a-f]{64}$/),
    snapshotJson: z.string().min(1),
    label: z.string().min(1).max(120),
  });

  app.get(
    '/api/companies/:companyId/workspace-sync/status',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        // `baseSha256` is the last cloud digest this client synced with (the common ancestor).
        // Without it the server used to assume base == cloud, which made `conflict` unreachable.
        const readHash = (key: string): string | null => {
          const raw = req.query[key];
          if (raw === undefined) return null;
          if (typeof raw !== 'string' || !SHA256_HEX_RE.test(raw.trim())) {
            throw new AppError('VALIDATION_FAILED', {
              details: { issues: [`${key}: expected 64 lowercase hex characters`] },
            });
          }
          return raw.trim();
        };
        const localSha256 = readHash('localSha256') ?? ZERO_SHA256;
        const cloudEnv = await getLatestWorkspaceEnvelope(db, companyId);
        const cloudSha256 = cloudEnv ? String(cloudEnv.payload_sha256) : ZERO_SHA256;
        const baseSha256 = readHash('baseSha256') ?? cloudSha256;
        const driveSha256 = readHash('driveSha256') ?? baseSha256;
        const audit = await verifyCompanyAuditLog(db, companyId);

        if (!audit.valid) {
          res.status(200).json({
            status: 'blocked',
            action: 'AUDIT_CHAIN_BROKEN',
            requiresManualChoice: false,
            baseSha256,
            localSha256,
            cloudSha256,
            driveSha256,
            schemaVersion: cloudEnv ? Number(cloudEnv.schema_version) : 1,
            updatedAt: cloudEnv ? String(cloudEnv.updated_at) : new Date().toISOString(),
          });
          return;
        }

        const evaluation = evaluateThreeLayerSync({
          baseSha256,
          localSha256,
          cloudSha256,
          driveSha256,
          auditChainValid: audit.valid,
        });

        res.status(200).json({
          status: evaluation.status,
          action: evaluation.action,
          requiresManualChoice: evaluation.requiresManualChoice,
          baseSha256,
          localSha256,
          cloudSha256,
          driveSha256,
          schemaVersion: cloudEnv ? Number(cloudEnv.schema_version) : 1,
          updatedAt: cloudEnv ? String(cloudEnv.updated_at) : new Date().toISOString(),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/workspace-sync/push',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireSyncEditor(companyId, userId);
        const body = parseBody(WorkspaceSyncPushRequestSchema, req.body);
        if (body.envelope.companyId !== companyId) {
          throw new AppError('VALIDATION_FAILED', {
            details: { issues: ['envelope.companyId: must match the route company'] },
          });
        }
        const audit = await verifyCompanyAuditLog(db, companyId);
        if (!audit.valid) {
          throw new AppError('AUDIT_CHAIN_BROKEN');
        }

        const computed = computeEnvelopeSha256(body.envelope);
        const envelopeSha256 = computed.sha256;

        const cloudEnv = await getLatestWorkspaceEnvelope(db, companyId);
        const cloudSha256 = cloudEnv ? String(cloudEnv.payload_sha256) : ZERO_SHA256;
        // The client states the digest it last synced with; a stale base means the cloud (or the
        // Drive mirror) moved on and an unconditional write would destroy the other side's work.
        const baseSha256 = body.baseSha256;
        const driveSha256 = body.driveSha256 ?? baseSha256;
        const evaluation = evaluateThreeLayerSync({
          baseSha256,
          localSha256: envelopeSha256,
          cloudSha256,
          driveSha256,
          auditChainValid: audit.valid,
        });

        if (evaluation.status !== 'in_sync' && evaluation.status !== 'local_ahead') {
          // Only an explicit `keep_local` resolves a divergence. `pull_cloud`/`pull_drive` mean the
          // client intends to pull, and `manual_review` means a human decides, so neither may write.
          if (body.resolution !== 'keep_local') {
            throw new AppError('SYNC_CONFLICT_MANUAL_REVIEW', {
              details: {
                status: evaluation.status,
                action: evaluation.action,
                requiresManualChoice: true,
                baseSha256,
                localSha256: envelopeSha256,
                cloudSha256,
                driveSha256,
                resolution: body.resolution ?? null,
              },
            });
          }
        }

        if (envelopeSha256 === cloudSha256 && cloudEnv) {
          res.status(200).json({
            envelope: cloudEnv,
            status: 'in_sync',
            action: 'noop',
            pushed: false,
            baseSha256: cloudSha256,
            previousCloudSha256: cloudSha256,
            resolution: null,
          });
          return;
        }

        const updated = await upsertWorkspaceEnvelope(db, {
          id: randomUUID(),
          companyId,
          userUid: userId,
          schemaVersion: body.envelope.schemaVersion,
          payloadSha256: envelopeSha256,
          manifestJson: JSON.stringify(body.envelope.accounts),
          encryptedPayload: JSON.stringify(body.envelope),
          syncContext: {
            baseSha256,
            previousCloudSha256: cloudSha256,
            resolution: body.resolution ?? null,
          },
        });

        res.status(200).json({
          envelope: updated,
          status: 'in_sync',
          action: 'noop',
          pushed: true,
          baseSha256: envelopeSha256,
          previousCloudSha256: cloudSha256,
          resolution: body.resolution ?? null,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/workspace-sync/pull',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const audit = await verifyCompanyAuditLog(db, companyId);
        if (!audit.valid) {
          throw new AppError('AUDIT_CHAIN_BROKEN');
        }
        const envelope = await getLatestWorkspaceEnvelope(db, companyId);
        const cloudSha256 = envelope ? String(envelope.payload_sha256) : ZERO_SHA256;
        res.status(200).json({ envelope, baseSha256: cloudSha256 });
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/api/companies/:companyId/workspace-sync/backups',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId } = await requireCompanyActor(req);
        const backups = await listWorkspaceBackupSnapshots(db, companyId);
        res.status(200).json({ backups });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/workspace-sync/backups',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireSyncEditor(companyId, userId);
        const body = parseBody(WorkspaceBackupRequestSchema, req.body);
        const backup = await recordWorkspaceBackupSnapshot(db, {
          id: body.id,
          companyId,
          userUid: userId,
          snapshotSha256: body.snapshotSha256,
          snapshotJson: body.snapshotJson,
          label: body.label,
        });
        res.status(201).json({ backup });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/api/companies/:companyId/workspace-sync/backups/restore',
    requireAuth,
    standardJson,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { companyId, userId } = await requireCompanyActor(req);
        await requireSyncEditor(companyId, userId);
        const body = parseBody(z.object({
          snapshotSha256: z.string().min(64),
          snapshotJson: z.string().min(2),
        }), req.body);

        const parsedEnvelope = JSON.parse(body.snapshotJson);
        const computed = computeEnvelopeSha256(parsedEnvelope);
        if (computed.sha256 !== body.snapshotSha256) {
          throw new AppError('VALIDATION_FAILED', { userMessage: 'Snapshot checksum mismatch.' });
        }

        const saved = await upsertWorkspaceEnvelope(db, {
          id: randomUUID(),
          companyId,
          userUid: userId,
          schemaVersion: parsedEnvelope.schemaVersion ?? 1,
          payloadSha256: body.snapshotSha256,
          manifestJson: JSON.stringify(parsedEnvelope.accounts ?? {}),
          encryptedPayload: body.snapshotJson,
        });

        await appendAuditLog(db, {
          companyId,
          actorId: userId,
          action: 'workspace.backup_restored',
          targetTable: 'workspace_snapshots',
          targetId: companyId,
          oldPayload: null,
          newPayload: { sha256: body.snapshotSha256 },
          occurredAt: new Date().toISOString(),
        });

        res.status(200).json({ success: true, envelope: saved });
      } catch (error) {
        next(error);
      }
    },
  );

  app.use('/api', (_req: Request, _res: Response, next: NextFunction) => {

    next(new AppError('NOT_FOUND'));
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.httpStatus).json({ error: err.toBody() });
      return;
    }
    const bodyParserType = (err as { type?: unknown }).type;
    if (bodyParserType === 'entity.too.large') {
      const tooLarge = new AppError('IMPORT_FILE_TOO_LARGE', {
        details: { maxBytes: MAX_IMPORT_BYTES },
      });
      res.status(tooLarge.httpStatus).json({ error: tooLarge.toBody() });
      return;
    }
    if (bodyParserType === 'entity.parse.failed') {
      const malformed = new AppError('VALIDATION_FAILED', {
        userMessage: 'The request body is not valid JSON.',
      });
      res.status(malformed.httpStatus).json({ error: malformed.toBody() });
      return;
    }
    const fallback = new AppError('INTERNAL_ERROR');
    res.status(fallback.httpStatus).json({ error: fallback.toBody() });
  });

  return app;
}
