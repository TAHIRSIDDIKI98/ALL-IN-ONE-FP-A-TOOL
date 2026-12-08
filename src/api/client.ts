/**
 * Typed browser API client (MASTER_PROMPT §3.2, §5.2, §9.1).
 *
 * - Relative URLs only: the browser talks to its own origin and the dev server proxies `/api` to
 *   the spine API, so nothing in the bundle can reach a hard-coded host.
 * - Money crosses this boundary as canonical decimal STRINGS; the client never parses money into a
 *   JS number (§5.2 E11).
 * - Every non-2xx response becomes an `ApiClientError` carrying the server's typed envelope, so a
 *   screen can render the real error code instead of inventing one.
 */
import { z } from 'zod';
import type {
  DriverPlanCommitRequest,
  DriverPlanCommitResponse,
  DriverPlanPreviewRequest,
  DriverPlanPreviewResponse,
  RollingForecastResponse,
  ScenarioComparisonResponse,
  ScenarioListResponse,
} from '../../shared/planning.js';
import type {
  AddCompanyMemberRequest,
  ApprovalTaskSummary,
  CompanyMember,
  CreateApprovalTaskRequest,
  CreateWorkflowCommentRequest,
  TransitionApprovalTaskRequest,
  WorkflowCommentSummary,
  WorkflowNotificationSummary,
  WorkflowOverviewResponse,
} from '../../shared/workflow.js';
import type {
  WorkforceCommitRequest,
  WorkforceCommitResponse,
  WorkforcePreviewRequest,
  WorkforcePreviewResponse,
  WorkforceSavePositionsRequest,
  WorkforceWorkspaceResponse,
} from '../../shared/workforce.js';
import {
  ReportScheduleRecordSchema,
  AlertRuleRecordSchema,
  EvaluateAlertsResponseSchema,
  type CreateReportScheduleRequest,
  type ReportScheduleRecord,
  type CreateAlertRuleRequest,
  type AlertRuleRecord,
  type EvaluateAlertsRequest,
  type EvaluateAlertsResponse,
} from '../../shared/distributions.js';
import {
  DimensionAccessPolicySchema,
  type DimensionAccessPolicy,
  type CreateDimensionPolicyRequest,
} from '../../shared/dimRbac.js';
import {
  SsoProviderRecordSchema,
  type SsoProviderRecord,
  type UpsertSsoConfigRequest,
  type VerifySsoAssertionRequest,
} from '../../shared/sso.js';
import {
  ApprovalMatrixRuleSchema,
  ControlAttestationSchema,
  type ApprovalMatrixRule,
  type ControlAttestation,
  type CreateApprovalMatrixRuleRequest,
  type CreateControlAttestationRequest,
} from '../../shared/sox.js';
import {
  DsrRequestSchema,
  CreateDsrRequestSchema,
  DsrExportResponseSchema,
  type DsrRequest,
  type CreateDsrRequest,
  type DsrExportResponse,
} from '../../shared/privacy.js';
import type { SubscriptionState, UpsertSubscriptionRequest } from '../../shared/billing.js';
import type { ErpCompanyCodeMap, ErpCompanyCodeProvider, UpsertErpCompanyCodeMapRequest } from '../../shared/integrations.js';
import type { EvaluatePluginRequest, PluginRunRecord } from '../../shared/plugins.js';
import type {
  CopilotProposeResponse,
  CopilotSessionRecord,
  CopilotStressProposalRequest,
} from '../../shared/ai.js';
import type { PluginEvaluationResult } from '../../core/plugins/sandbox.js';
import type {
  AcquisitionProFormaResult,
  CreateEquityRoundRequest,
  CreateMaTransactionRequest,
  EquityRoundDilutionResult,
  EquityRoundRecord,
  MaTransactionRecord,
} from '../../shared/ma.js';
import type { ResidencyPolicyEvent, CheckResidencyEgressRequest } from '../../shared/residency.js';
import type { RegionEgressResult } from '../../core/compliance/residency.js';
import type { BenchmarkCohortRequest, BenchmarkCohortResult, BenchmarkSeriesRecord } from '../../shared/benchmarks.js';
import type {
  IngestPartnerBenchmarkFeedRequest,
  PartnerBenchmarkFeedRecord,
} from '../../shared/benchmarks.js';
import type {
  CreateListingRequest,
  CreateMarketplacePayoutRequest,
  CreatePublisherRequest,
  InstallListingRequest,
  MarketplaceInstallRecord,
  MarketplaceListingRecord,
  MarketplacePayoutRecord,
  PublisherAccountRecord,
} from '../../shared/marketplace.js';
import {
  ApiKeyRecordSchema,
  CreateApiKeyResponseSchema,
  WebhookSubscriptionRecordSchema,
  WebhookPingResponseSchema,
  FeatureFlagsMapSchema,
  type ApiKeyRecordDto,
  type CreateApiKeyInput,
  type CreateApiKeyResponseDto,
  type CreateWebhookSubscriptionInput,
  type WebhookSubscriptionRecordDto,
  type WebhookPingResponseDto,
  type SetFeatureFlagInput,
  type FeatureFlagsMapDto,
} from '../../shared/publicApi.js';
import { BiManifestSchema, type BiManifest } from '../../shared/biServing.js';
export type BiManifestDto = BiManifest;
import {
  CapexAssetSchema,
  CapexAssetScheduleSummarySchema,
  CapexCommitResponseSchema,
  type AssetClass,
  type CapexAssetInput,
  type CapexAssetScheduleSummary,
  type CapexCommitRequest,
  type CapexCommitResponse,
  type CapexMethod,
  type CapexScheduleLine,
  type CapexScheduleRequest,
} from '../../shared/capex.js';
import {
  CreditFacilitySchema,
  SaveWeeklyCashLinesResponseSchema,
  TreasuryForecastPayloadSchema,
  type CreditFacilityInput,
  type RunwaySummary,
  type SaveWeeklyCashLinesRequest,
  type SaveWeeklyCashLinesResponse,
  type TreasuryBreachItem,
  type TreasuryForecastPayload,
  type WeeklyCashLineInput,
  type WeeklyCashProjectionRow,
} from '../../shared/treasury.js';
import {
  CommissionTierInputSchema,
  SalesCommitResponseSchema,
  SalesQuotaInputSchema,
  SalesWorkspaceResponseSchema,
  type CommissionTierInput,
  type RepPeriodProjection,
  type SalesCommitRequest,
  type SalesCommitResponse,
  type SalesPlanComputation,
  type SalesQuotaInput,
  type SalesWorkspaceResponse,
  type SaveCommissionTiersRequest,
  type SaveSalesQuotasRequest,
} from '../../shared/sales.js';
import {
  SaasCohortFactInputSchema,
  SaasWorkspaceResponseSchema,
  type SaasCohortFactInput,
  type SaasFinancialContext,
  type SaasMetricsSummary,
  type SaasWorkspaceResponse,
  type SaveSaasCohortsRequest,
} from '../../shared/saas.js';
import {
  DimensionAllocationRuleInputSchema,
  ProfitabilityReportSchema,
  ProfitabilityWorkspaceResponseSchema,
  type AllocationMethod,
  type DimensionAllocationRuleInput,
  type DimensionProfitabilityRow,
  type DimensionSliceInput,
  type DimensionType,
  type EvaluateProfitabilityRequest,
  type ProfitabilityOverheadAccount,
  type ProfitabilityPoolTieOut,
  type ProfitabilityReport,
  type ProfitabilityWorkspaceResponse,
  type SaveProfitabilityRulesRequest,
} from '../../shared/profitability.js';
import type {
  FluxAnalysisResponse,
  PvmBridgeRequest,
  PvmBridgeResponse,
} from '../../shared/variance.js';
import type {
  CustomKpiDefinitionDto,
  CustomKpiEvaluateRequest,
  CustomKpiEvaluateResponse,
  CustomKpiListResponse,
  CustomKpiSaveRequest,
  DashboardReportTemplateId,
  DashboardSummaryResponse,
} from '../../shared/dashboards.js';
import type {
  BudgetExtractRequest,
  BudgetExtractResponse,
} from '../../shared/wave11Sync.js';
import type {
  ApplyIndustryPackResponse,
  IndustryPackCatalogResponse,
  IndustryPackDetail,
  IndustryPackKey,
} from '../../shared/packs.js';
import type {
  ConnectorConfigSummary,
  ConnectorRunsResponse,
  ConnectorSourceSystem,
  ConnectorsOverviewResponse,
  CreateConnectorRequest,
  NormalizedJournalEntry,
  SyncConnectorRequest,
  SyncConnectorResponse,
  SyncMode,
  SyncRunSummary,
} from '../../shared/integrations.js';
import type {
  OnboardingApproveMappingsRequest,
  OnboardingApproveMappingsResponse,
  OnboardingChecklistResponse,
  OnboardingMappingSuggestionDto,
  OnboardingRehearseMode,
  OnboardingRehearseRequest,
  OnboardingRehearseResponse,
  OnboardingValidateRequest,
  OnboardingValidationReport,
} from '../../shared/onboarding.js';
import type {
  CloseCycleSummary,
  CloseDerivedStatus,
  CloseOwnerRole,
  CloseReconciliationSummary,
  CloseTaskCategory,
  CloseTaskStatus,
  CloseTaskSummary,
  CloseTaskTemplateInput,
  CloseTaskTemplateSummary,
  CloseWorkspaceResponse,
  DerivedCloseStatusSummary,
  InitializeCloseCycleRequest,
  PeriodCloseOverviewItem,
  PeriodLockEventSummary,
  PeriodLockStatus,
  TransitionCloseTaskRequest,
  TransitionPeriodLockRequest,
  UpsertCloseTemplatesRequest,
  UpsertCloseTemplatesResponse,
} from '../../shared/close.js';
import type {
  ExceptionScanRequest,
  ExceptionTransitionRequest,
  ExceptionWorkspaceResponse,
  RectifyExceptionRequest,
} from '../../shared/exceptions.js';
import type { PeriodWriteAdvisory } from '../../shared/import.js';
import type { BoardPackExportFormat, BoardPackSection } from '../../shared/boardPack.js';
import {
  LrpStoredPlanSummarySchema,
  LrpWorkspaceResponseSchema,
  type ApproveLrpRequest,
  type LrpHorizonYears,
  type LrpMdaBridgeStep,
  type LrpOpeningBalanceSheet,
  type LrpPlanEvaluation,
  type LrpProjectedYear,
  type LrpStatus,
  type LrpStoredPlanSummary,
  type LrpWorkspaceResponse,
  type LrpYearAssumptionInput,
  type SaveLrpRequest,
} from '../../shared/lrp.js';
import type {
  ConsolidationEntitySummary,
  ConsolidationRunSummary,
  ConsolidationWorkspaceResponse,
  CreateEntityRequest,
  CreateIntercompanyRuleRequest,
  EntityOwnershipSummary,
  FxRateSummary,
  IntercompanyRuleSummary,
  MonetaryRevaluationRequest,
  MonetaryRevaluationResponse,
  RunConsolidationRequest,
  UpsertEntityOwnershipRequest,
  UpsertFxRateRequest,
} from '../../shared/consolidation.js';
import {
  AiPolicyConfigSchema,
  FormulaEvalResponseSchema,
  GenerateCommentaryResponseSchema,
  NarrativeCommentarySchema,
  NlqResponseSchema,
  type AiFeature,
  type AiPolicyConfigDto,
  type CommentarySentenceDto,
  type EngineFactDto,
  type FormulaEvalRequest,
  type FormulaEvalResponse,
  type GenerateCommentaryRequest,
  type GenerateCommentaryResponse,
  type NarrativeCommentaryDto,
  type NarrativeStatus,
  type NarrativeTransitionRequest,
  type NlqRequest,
  type NlqResponse,
} from '../../shared/ai.js';
import type {
  DqRulePolicy,
  LineageBreadcrumbHop,
  LineageEdge,
  LineageNode,
  LineageUpstreamBatch,
  StatementLineLineageGraph,
} from '../../shared/lineage.js';
import {
  DesktopExcelManifestResponseSchema,
  SpreadsheetPullResponseSchema,
  SpreadsheetPushResponseSchema,
  type SpreadsheetCellEdit,
  type SpreadsheetCellRow,
  type DesktopExcelManifestResponse,
  type SpreadsheetPullResponse,
  type SpreadsheetPushRequest,
  type SpreadsheetPushResponse,
  type SpreadsheetSource,
} from '../../shared/spreadsheets.js';
import {
  DesktopSyncMutationResponseSchema,
  DesktopSyncPullRequestSchema as DesktopSyncPullBodySchema,
  DesktopSyncPushRequestSchema as DesktopSyncPushBodySchema,
  DesktopSyncStatusResponseSchema,
  type DesktopSyncMutationResponse,
  type DesktopSyncPullRequest,
  type DesktopSyncPushRequest,
  type DesktopSyncStatusResponse,
} from '../../shared/desktopSync.js';
import {
  PersistedSimulationRunSchema,
  SimulationListResponseSchema,
  type AssumptionParameter,
  type AssumptionRangeInput,
  type DistributionKind,
  type HistogramBucket,
  type MonteCarloRunRequest,
  type MonteCarloSimulationResult,
  type PersistedSimulationRun,
  type SimulationListResponse,
  type SimulationPercentiles,
  type SimulationStatus,
  type TornadoSensitivityRow,
} from '../../shared/montecarlo.js';
import {
  PagedTrialBalanceReportSchema,
  type PagedTrialBalanceReport,
} from '../../shared/reports.js';
import {
  ArchivingMutationResponseSchema,
  ArchivingOverviewResponseSchema,
  RetentionPolicyRecordSchema,
  type ArchiveFiscalYearRequest,
  type ArchivingMutationResponse,
  type ArchivingOverviewResponse,
  type FiscalYearArchiveRecord,
  type FiscalYearSummaryStatus,
  type MultiYearFiscalSummaryRow,
  type RestoreFiscalYearRequest,
  type RetentionDataClass,
  type RetentionPolicyInput,
  type RetentionPolicyRecord,
} from '../../shared/archiving.js';
export type {
  BoardPackExportFormat,
  ConsolidationEntitySummary,
  ConsolidationRunSummary,
  ConsolidationWorkspaceResponse,
  CreateEntityRequest,
  CreateIntercompanyRuleRequest,
  DqRulePolicy,
  LineageBreadcrumbHop,
  LineageEdge,
  LineageNode,
  LineageUpstreamBatch,
  StatementLineLineageGraph,
  SpreadsheetCellEdit,
  SpreadsheetCellRow,
  DesktopExcelManifestResponse,
  SpreadsheetPullResponse,
  SpreadsheetPushRequest,
  SpreadsheetPushResponse,
  SpreadsheetSource,
  EntityOwnershipSummary,
  FxRateSummary,
  IntercompanyRuleSummary,
  MonetaryRevaluationRequest,
  MonetaryRevaluationResponse,
  RunConsolidationRequest,
  UpsertEntityOwnershipRequest,
  UpsertFxRateRequest,
  ExceptionScanRequest,
  ExceptionTransitionRequest,
  ExceptionWorkspaceResponse,
  RectifyExceptionRequest,
  CloseCycleSummary,
  CloseDerivedStatus,
  CloseOwnerRole,
  CloseReconciliationSummary,
  CloseTaskCategory,
  CloseTaskStatus,
  CloseTaskSummary,
  CloseTaskTemplateInput,
  CloseTaskTemplateSummary,
  CloseWorkspaceResponse,
  ConnectorConfigSummary,
  ConnectorSourceSystem,
  ConnectorsOverviewResponse,
  CreateConnectorRequest,
  DerivedCloseStatusSummary,
  IndustryPackDetail,
  IndustryPackKey,
  InitializeCloseCycleRequest,
  NormalizedJournalEntry,
  OnboardingApproveMappingsRequest,
  OnboardingApproveMappingsResponse,
  OnboardingChecklistResponse,
  OnboardingMappingSuggestionDto,
  PeriodCloseOverviewItem,
  PeriodLockEventSummary,
  PeriodLockStatus,
  PeriodWriteAdvisory,
  TransitionCloseTaskRequest,
  TransitionPeriodLockRequest,
  UpsertCloseTemplatesRequest,
  UpsertCloseTemplatesResponse,
  OnboardingRehearseMode,
  OnboardingRehearseRequest,
  OnboardingRehearseResponse,
  OnboardingValidateRequest,
  OnboardingValidationReport,
  AiFeature,
  AiPolicyConfigDto,
  CommentarySentenceDto,
  EngineFactDto,
  FormulaEvalRequest,
  FormulaEvalResponse,
  GenerateCommentaryRequest,
  GenerateCommentaryResponse,
  NarrativeCommentaryDto,
  NarrativeStatus,
  NarrativeTransitionRequest,
  NlqRequest,
  NlqResponse,
  SyncConnectorRequest,
  SyncConnectorResponse,
  SyncMode,
  SyncRunSummary,
  AssetClass,
  CapexAssetInput,
  CapexAssetScheduleSummary,
  CapexCommitRequest,
  CapexCommitResponse,
  CapexMethod,
  CapexScheduleLine,
  CapexScheduleRequest,
  CreditFacilityInput,
  RunwaySummary,
  SaveWeeklyCashLinesRequest,
  SaveWeeklyCashLinesResponse,
  TreasuryBreachItem,
  TreasuryForecastPayload,
  WeeklyCashLineInput,
  WeeklyCashProjectionRow,
};

export interface ApiErrorEnvelope {
  readonly code: string;
  readonly userMessage: string;
  readonly httpStatus: number;
  readonly details: Readonly<Record<string, unknown>>;
}

export class ApiClientError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(envelope: ApiErrorEnvelope) {
    super(envelope.userMessage);
    this.name = 'ApiClientError';
    this.code = envelope.code;
    this.httpStatus = envelope.httpStatus;
    this.details = envelope.details;
  }
}

export interface SessionCompany {
  readonly id: string;
  readonly name: string;
  readonly baseCurrency: string;
}

export interface WorkspacePeriod {
  readonly id: string;
  readonly code: string;
  readonly label: string;
  readonly fiscalYear: number;
  readonly periodNo: number;
  readonly quarter: number;
  readonly startDate: string;
  readonly endDate: string;
  readonly isAdjustment: boolean;
}

export interface CompanyWorkspace {
  readonly companyId: string;
  readonly companyName: string;
  readonly baseCurrency: string;
  readonly currencyScale: number;
  readonly calendarKind: string;
  readonly periods: readonly WorkspacePeriod[];
  readonly entities: readonly { readonly id: string; readonly code: string; readonly name: string }[];
}

export interface SessionWorkspace {
  readonly authenticated: boolean;
  readonly identity: { readonly email: string; readonly displayName: string };
  readonly userId?: string | null;
  readonly userRole?: 'owner' | 'editor' | 'reviewer' | 'viewer' | null;
  readonly companies: readonly SessionCompany[];
  readonly workspace: CompanyWorkspace | null;
}

export interface CreateCompanyRequest {
  readonly companyName: string;
  readonly baseCurrency: string;
  readonly calendarKind: string;
  readonly fiscalYear: number;
  readonly entityCode: string;
  readonly entityName: string;
}

export interface SandboxTokenResponse {
  readonly token: string;
  readonly tokenType: string;
  readonly expiresInSeconds: number;
}

export interface ApiClientOptions {
  /** Token for the current session; returns null when the user is not signed in. */
  readonly getToken: () => string | null;
  readonly fetchImpl?: typeof fetch;
  readonly baseUrl?: string;
}

/** Server-computed payout split; every field is a canonical decimal string (`E11`). */
export interface PayoutSplitDto {
  readonly grossAmount: string;
  readonly publisherAmount: string;
  readonly platformAmount: string;
  readonly sumCheck: string;
  readonly payoutStatus: 'eligible' | 'deferred_below_threshold';
}

export interface ApiClient {
  signInSandboxToken(request: {
    readonly email: string;
    readonly displayName: string;
  }): Promise<SandboxTokenResponse>;
  getSessionWorkspace(): Promise<SessionWorkspace>;
  createCompany(request: CreateCompanyRequest): Promise<CompanyWorkspace>;
  getCompanyWorkspace(companyId: string): Promise<CompanyWorkspace>;
  getStatements(
    companyId: string,
    query: {
      readonly period: string;
      readonly fiscalYear?: number | null;
      readonly includeArchived?: boolean;
    },
  ): Promise<FinancialStatementsPayload>;
  previewImport(companyId: string, request: ImportPreviewRequest): Promise<ImportPreviewPayload>;
  getChart(companyId: string): Promise<ChartOfAccountsPayload>;
  importChart(companyId: string, request: { readonly csvText: string }): Promise<ChartImportPayload>;
  getCoaMappings(
    companyId: string,
    query?: { readonly asOfDate?: string },
  ): Promise<CoaMappingReportPayload>;
  commitCoaMappings(
    companyId: string,
    request: CoaMappingCommitRequestPayload,
  ): Promise<CoaMappingCommitPayload>;
  getBudget(
    companyId: string,
    query: { readonly fiscalYear: number },
  ): Promise<BudgetReportPayload>;
  getBva(
    companyId: string,
    query: { readonly period: string; readonly fiscalYear?: number | null },
  ): Promise<BvaReportPayload>;
  getBoardPack(
    companyId: string,
    query: { readonly period: string; readonly fiscalYear?: number | null },
  ): Promise<BoardPackReportPayload>;
  downloadBoardPack(
    companyId: string,
    query: {
      readonly period: string;
      readonly fiscalYear?: number | null;
      readonly format: BoardPackExportFormat;
    },
  ): Promise<Blob>;
  listReportSchedules(companyId: string): Promise<readonly ReportScheduleRecord[]>;
  createReportSchedule(companyId: string, request: CreateReportScheduleRequest): Promise<ReportScheduleRecord>;
  setReportScheduleStatus(companyId: string, scheduleId: string, status: 'active' | 'paused'): Promise<ReportScheduleRecord>;
  dispatchReportSchedule(companyId: string, scheduleId: string, idempotencyKey: string): Promise<{ schedule: ReportScheduleRecord; dispatched: boolean }>;
  listAlertRules(companyId: string): Promise<readonly AlertRuleRecord[]>;
  createAlertRule(companyId: string, request: CreateAlertRuleRequest): Promise<AlertRuleRecord>;
  setAlertRuleStatus(companyId: string, ruleId: string, status: 'active' | 'paused'): Promise<AlertRuleRecord>;
  evaluateAlertRules(companyId: string, request: EvaluateAlertsRequest): Promise<EvaluateAlertsResponse>;
  listDimensionPolicies(companyId: string): Promise<readonly DimensionAccessPolicy[]>;
  createDimensionPolicy(companyId: string, request: CreateDimensionPolicyRequest): Promise<DimensionAccessPolicy>;
  deleteDimensionPolicy(companyId: string, policyId: string): Promise<{ success: boolean }>;
  getSsoConfig(companyId: string): Promise<SsoProviderRecord | null>;
  upsertSsoConfig(companyId: string, request: UpsertSsoConfigRequest): Promise<SsoProviderRecord>;
  verifySsoAssertion(request: VerifySsoAssertionRequest): Promise<{ readonly success: boolean; readonly verifiedEmail: string }>;
  listSoxRules(companyId: string): Promise<readonly ApprovalMatrixRule[]>;
  createSoxRule(companyId: string, request: CreateApprovalMatrixRuleRequest): Promise<ApprovalMatrixRule>;
  listControlAttestations(companyId: string): Promise<readonly ControlAttestation[]>;
  createControlAttestation(companyId: string, request: CreateControlAttestationRequest): Promise<ControlAttestation>;
  listDsrRequests(companyId: string): Promise<readonly DsrRequest[]>;
  createDsrRequest(companyId: string, request: CreateDsrRequest): Promise<DsrRequest>;
  executeDsrRequest(companyId: string, requestId: string): Promise<DsrRequest>;
  downloadDsrExport(companyId: string, requestId: string): Promise<DsrExportResponse>;
  listApiKeys(companyId: string): Promise<readonly ApiKeyRecordDto[]>;
  createApiKey(companyId: string, request: CreateApiKeyInput): Promise<CreateApiKeyResponseDto>;
  revokeApiKey(companyId: string, keyId: string): Promise<{ readonly revoked: boolean }>;
  listWebhooks(companyId: string): Promise<readonly WebhookSubscriptionRecordDto[]>;
  createWebhook(companyId: string, request: CreateWebhookSubscriptionInput): Promise<WebhookSubscriptionRecordDto>;
  pingWebhook(companyId: string, webhookId: string): Promise<WebhookPingResponseDto>;
  listFeatureFlags(companyId: string): Promise<FeatureFlagsMapDto>;
  setFeatureFlag(companyId: string, request: SetFeatureFlagInput): Promise<{ readonly updated: boolean }>;
  listBiExportManifests(companyId: string): Promise<readonly BiManifestDto[]>;
  importBudget(
    companyId: string,
    request: {
      readonly csvText: string;
      readonly fiscalYear: number;
      readonly sourceFilename?: string;
    },
  ): Promise<BudgetImportPayload>;
  commitImport(companyId: string, request: ImportCommitRequest): Promise<ImportCommitPayload>;
  getTrialBalance(
    companyId: string,
    query?: {
      readonly period?: string | null;
      readonly fiscalYear?: number | null;
      readonly includeArchived?: boolean;
    },
  ): Promise<TrialBalancePayload>;
  getPagedTrialBalance(
    companyId: string,
    query?: {
      readonly offset?: number;
      readonly limit?: number;
      readonly search?: string;
      readonly period?: string | null;
      readonly fiscalYear?: number | null;
      readonly includeArchived?: boolean;
    },
  ): Promise<PagedTrialBalanceReport>;
  getAccountDrilldown(
    companyId: string,
    accountCode: string,
    query?: {
      readonly period?: string | null;
      readonly fiscalYear?: number | null;
      readonly includeArchived?: boolean;
    },
  ): Promise<AccountDrilldownPayload>;
  getStatementLineLineage(
    companyId: string,
    statementLineKey: string,
    query?: { readonly period?: string | null; readonly fiscalYear?: number | null },
  ): Promise<StatementLineLineageGraph>;
  listPlanningScenarios(companyId: string): Promise<ScenarioListResponse>;
  previewDriverPlan(
    companyId: string,
    request: DriverPlanPreviewRequest,
  ): Promise<DriverPlanPreviewResponse>;
  commitDriverPlan(
    companyId: string,
    request: DriverPlanCommitRequest,
  ): Promise<DriverPlanCommitResponse>;
  listCapexAssets(companyId: string): Promise<readonly CapexAssetInput[]>;
  createCapexAsset(companyId: string, request: CapexAssetInput): Promise<CapexAssetInput>;
  computeCapexSchedule(
    companyId: string,
    request: CapexScheduleRequest,
  ): Promise<readonly CapexAssetScheduleSummary[]>;
  commitCapexSchedule(companyId: string, request: CapexCommitRequest): Promise<CapexCommitResponse>;
  getRollingForecast(
    companyId: string,
    query: {
      readonly year: number;
      readonly scenario: string;
      readonly cutoffPeriod?: string | null;
    },
  ): Promise<RollingForecastResponse>;
  compareScenarios(
    companyId: string,
    query: {
      readonly year: number;
      readonly base: string;
      readonly target: string;
    },
  ): Promise<ScenarioComparisonResponse>;
  getWorkflowOverview(
    companyId: string,
    query?: { readonly scenario?: string | null },
  ): Promise<WorkflowOverviewResponse>;
  addCompanyMember(companyId: string, request: AddCompanyMemberRequest): Promise<CompanyMember>;
  createApprovalTask(
    companyId: string,
    request: CreateApprovalTaskRequest,
  ): Promise<ApprovalTaskSummary>;
  getWorkspaceSyncStatus(companyId: string, query?: Record<string, string>): Promise<unknown>;
  pushWorkspaceSync(companyId: string, request: unknown): Promise<unknown>;
  pullWorkspaceSync(companyId: string): Promise<unknown>;
  listWorkspaceBackups(companyId: string): Promise<unknown>;
  createWorkspaceBackup(companyId: string, request: unknown): Promise<unknown>;
  restoreWorkspaceBackup(companyId: string, request: unknown): Promise<unknown>;
  listAiChatThreads(companyId: string): Promise<unknown>;
  transitionApprovalTask(
    companyId: string,
    taskId: string,
    request: TransitionApprovalTaskRequest,
  ): Promise<ApprovalTaskSummary>;
  createWorkflowComment(
    companyId: string,
    request: CreateWorkflowCommentRequest,
  ): Promise<WorkflowCommentSummary>;
  markNotificationRead(
    companyId: string,
    notificationId: string,
  ): Promise<WorkflowNotificationSummary>;
  getWorkforceWorkspace(
    companyId: string,
    query?: { readonly year?: number | null },
  ): Promise<WorkforceWorkspaceResponse>;
  saveWorkforcePositions(
    companyId: string,
    request: WorkforceSavePositionsRequest,
  ): Promise<WorkforceWorkspaceResponse>;
  previewWorkforcePlan(
    companyId: string,
    request: WorkforcePreviewRequest,
  ): Promise<WorkforcePreviewResponse>;
  commitWorkforcePlan(
    companyId: string,
    request: WorkforceCommitRequest,
  ): Promise<WorkforceCommitResponse>;
  getFluxAnalysis(
    companyId: string,
    query: {
      readonly period: string;
      readonly fiscalYear?: number | null;
      readonly minAbs?: string | null;
      readonly topN?: number | null;
    },
  ): Promise<FluxAnalysisResponse>;
  computePvmBridge(
    companyId: string,
    request: PvmBridgeRequest,
  ): Promise<PvmBridgeResponse>;
  getDashboardSummary(
    companyId: string,
    query: {
      readonly period: string;
      readonly fiscalYear?: number | null;
      readonly template?: DashboardReportTemplateId | null;
    },
  ): Promise<DashboardSummaryResponse>;
  extractBudgetFromDocument(request: BudgetExtractRequest): Promise<BudgetExtractResponse>;
  evaluateCustomKpi(
    companyId: string,
    request: CustomKpiEvaluateRequest,
  ): Promise<CustomKpiEvaluateResponse>;
  listCustomKpis(companyId: string): Promise<CustomKpiListResponse>;
  saveCustomKpi(
    companyId: string,
    request: CustomKpiSaveRequest,
  ): Promise<CustomKpiListResponse>;
  listIndustryPacks(companyId: string): Promise<IndustryPackCatalogResponse>;
  applyIndustryPack(
    companyId: string,
    packKey: IndustryPackKey,
  ): Promise<ApplyIndustryPackResponse>;
  listConnectors(companyId: string): Promise<ConnectorsOverviewResponse>;
  createConnector(
    companyId: string,
    request: CreateConnectorRequest,
  ): Promise<ConnectorConfigSummary>;
  listConnectorRuns(companyId: string, connectorId: string): Promise<ConnectorRunsResponse>;
  listPartnerBenchmarkFeeds(companyId: string): Promise<readonly PartnerBenchmarkFeedRecord[]>;
  ingestPartnerBenchmarkFeed(
    companyId: string,
    request: IngestPartnerBenchmarkFeedRequest,
  ): Promise<PartnerBenchmarkFeedRecord>;
  listPublishers(companyId: string): Promise<readonly PublisherAccountRecord[]>;
  createPublisher(companyId: string, request: CreatePublisherRequest): Promise<PublisherAccountRecord>;
  revokePublisher(
    companyId: string,
    publisherId: string,
  ): Promise<{ readonly publisher: PublisherAccountRecord; readonly revokedInstalls: number }>;
  listMarketplacePayouts(companyId: string): Promise<readonly MarketplacePayoutRecord[]>;
  createMarketplacePayout(
    companyId: string,
    request: CreateMarketplacePayoutRequest,
  ): Promise<{ readonly record: MarketplacePayoutRecord; readonly split: PayoutSplitDto }>;
  listCopilotSessions(companyId: string): Promise<readonly CopilotSessionRecord[]>;
  proposeCopilotStress(
    companyId: string,
    request: CopilotStressProposalRequest,
  ): Promise<CopilotProposeResponse>;
  applyCopilotSession(companyId: string, sessionId: string): Promise<CopilotSessionRecord>;
  listPluginRuns(companyId: string): Promise<readonly PluginRunRecord[]>;
  evaluatePlugin(
    companyId: string,
    listingId: string,
    request: EvaluatePluginRequest,
  ): Promise<{ readonly run: PluginRunRecord; readonly evaluation: PluginEvaluationResult }>;
  listMaTransactions(companyId: string): Promise<readonly MaTransactionRecord[]>;
  createMaTransaction(
    companyId: string,
    request: CreateMaTransactionRequest,
  ): Promise<{ readonly record: MaTransactionRecord; readonly result: AcquisitionProFormaResult }>;
  listEquityRounds(companyId: string): Promise<readonly EquityRoundRecord[]>;
  createEquityRound(
    companyId: string,
    request: CreateEquityRoundRequest,
  ): Promise<{ readonly record: EquityRoundRecord; readonly result: EquityRoundDilutionResult }>;
  listErpCompanyCodeMaps(
    companyId: string,
    provider?: ErpCompanyCodeProvider,
  ): Promise<readonly ErpCompanyCodeMap[]>;
  upsertErpCompanyCodeMap(
    companyId: string,
    request: UpsertErpCompanyCodeMapRequest,
  ): Promise<ErpCompanyCodeMap>;
  syncConnector(
    companyId: string,
    connectorId: string,
    request: SyncConnectorRequest,
  ): Promise<SyncConnectorResponse>;
  validateOnboarding(
    companyId: string,
    request: OnboardingValidateRequest,
  ): Promise<OnboardingValidationReport>;
  approveOnboardingMappings(
    companyId: string,
    request: OnboardingApproveMappingsRequest,
  ): Promise<OnboardingApproveMappingsResponse>;
  rehearseOnboarding(
    companyId: string,
    request: OnboardingRehearseRequest,
  ): Promise<OnboardingRehearseResponse>;
  getOnboardingChecklist(companyId: string): Promise<OnboardingChecklistResponse>;
  signOffOnboardingChecklist(companyId: string): Promise<OnboardingChecklistResponse>;
  getCloseWorkspace(
    companyId: string,
    query?: { readonly year?: number | null; readonly period?: string | null },
  ): Promise<CloseWorkspaceResponse>;
  upsertCloseTemplates(
    companyId: string,
    request: UpsertCloseTemplatesRequest,
  ): Promise<UpsertCloseTemplatesResponse>;
  initializeCloseCycle(
    companyId: string,
    request: InitializeCloseCycleRequest,
  ): Promise<CloseWorkspaceResponse>;
  transitionCloseTask(
    companyId: string,
    cycleId: string,
    taskId: string,
    request: TransitionCloseTaskRequest,
  ): Promise<CloseWorkspaceResponse>;
  transitionPeriodLock(
    companyId: string,
    periodId: string,
    request: TransitionPeriodLockRequest,
  ): Promise<CloseWorkspaceResponse>;
  getExceptionsWorkspace(
    companyId: string,
    query?: { readonly year?: number | null; readonly period?: string | null },
  ): Promise<ExceptionWorkspaceResponse>;
  scanCompanyExceptions(
    companyId: string,
    request?: ExceptionScanRequest,
  ): Promise<ExceptionWorkspaceResponse>;
  transitionExceptionFinding(
    companyId: string,
    findingId: string,
    request: ExceptionTransitionRequest,
  ): Promise<ExceptionWorkspaceResponse>;
  rectifyExceptionFinding(
    companyId: string,
    findingId: string,
    request: RectifyExceptionRequest,
  ): Promise<ExceptionWorkspaceResponse>;
  getConsolidationWorkspace(companyId: string): Promise<ConsolidationWorkspaceResponse>;
  createConsolidationEntity(
    companyId: string,
    request: CreateEntityRequest,
  ): Promise<ConsolidationEntitySummary>;
  upsertEntityOwnership(
    companyId: string,
    request: UpsertEntityOwnershipRequest,
  ): Promise<EntityOwnershipSummary>;
  upsertFxRate(companyId: string, request: UpsertFxRateRequest): Promise<FxRateSummary>;
  createIntercompanyRule(
    companyId: string,
    request: CreateIntercompanyRuleRequest,
  ): Promise<IntercompanyRuleSummary>;
  previewFxRevaluation(
    companyId: string,
    request: MonetaryRevaluationRequest,
  ): Promise<MonetaryRevaluationResponse>;
  runConsolidation(
    companyId: string,
    request: RunConsolidationRequest,
  ): Promise<ConsolidationRunSummary>;
  getAiPolicy(companyId: string): Promise<AiPolicyConfigDto>;
  updateAiPolicy(
    companyId: string,
    request: { readonly aiEnabled: boolean },
  ): Promise<AiPolicyConfigDto>;
  generateAiCommentary(
    companyId: string,
    request: GenerateCommentaryRequest,
  ): Promise<GenerateCommentaryResponse>;
  transitionNarrativeCommentary(
    companyId: string,
    commentaryId: string,
    request: NarrativeTransitionRequest,
  ): Promise<NarrativeCommentaryDto>;
  runAiNlq(companyId: string, request: NlqRequest): Promise<NlqResponse>;
  evaluateGuardedFormula(
    companyId: string,
    request: FormulaEvalRequest,
  ): Promise<FormulaEvalResponse>;
  getTreasuryForecast(
    companyId: string,
    query?: { readonly scenarioId?: string | null; readonly planVersionId?: string | null },
  ): Promise<TreasuryForecastPayload>;
  saveCreditFacility(
    companyId: string,
    request: CreditFacilityInput,
  ): Promise<CreditFacilityInput>;
  saveWeeklyCashLines(
    companyId: string,
    request: SaveWeeklyCashLinesRequest,
  ): Promise<SaveWeeklyCashLinesResponse>;
  getSalesWorkspace(
    companyId: string,
    query?: { readonly fiscalYear?: number | null },
  ): Promise<SalesWorkspaceResponse>;
  saveSalesQuotas(
    companyId: string,
    request: SaveSalesQuotasRequest,
  ): Promise<{ readonly quotas: readonly SalesQuotaInput[] }>;
  saveCommissionTiers(
    companyId: string,
    request: SaveCommissionTiersRequest,
  ): Promise<{ readonly tiers: readonly CommissionTierInput[] }>;
  commitSalesPlan(
    companyId: string,
    request: SalesCommitRequest,
  ): Promise<SalesCommitResponse>;
  getSaasCohorts(
    companyId: string,
    query?: { readonly fiscalYear?: number | null; readonly throughPeriodCode?: string | null },
  ): Promise<SaasWorkspaceResponse>;
  saveSaasCohorts(
    companyId: string,
    request: SaveSaasCohortsRequest,
  ): Promise<{ readonly cohorts: readonly (SaasCohortFactInput & { readonly endingArr: string })[] }>;
  getProfitabilityRules(
    companyId: string,
    query?: { readonly fiscalYear?: number | null; readonly throughPeriodCode?: string | null },
  ): Promise<ProfitabilityWorkspaceResponse>;
  saveProfitabilityRules(
    companyId: string,
    request: SaveProfitabilityRulesRequest,
  ): Promise<{ readonly rules: readonly DimensionAllocationRuleInput[] }>;
  evaluateProfitability(
    companyId: string,
    request: EvaluateProfitabilityRequest,
  ): Promise<ProfitabilityReport>;
  getLongRangePlan(
    companyId: string,
    query?: { readonly planId?: string | null },
  ): Promise<LrpWorkspaceResponse>;
  saveLongRangePlan(
    companyId: string,
    request: SaveLrpRequest,
  ): Promise<LrpStoredPlanSummary>;
  approveLongRangePlan(
    companyId: string,
    planId: string,
    request: ApproveLrpRequest,
  ): Promise<LrpStoredPlanSummary>;
  pullExcelWorkbook(
    companyId: string,
    query?: { readonly year?: number | null; readonly scenario?: string | null },
  ): Promise<SpreadsheetPullResponse>;
  pullSheetsWorkbook(
    companyId: string,
    query?: { readonly year?: number | null; readonly scenario?: string | null },
  ): Promise<SpreadsheetPullResponse>;
  pushExcelWorkbook(
    companyId: string,
    request: SpreadsheetPushRequest,
    idempotencyKey?: string,
  ): Promise<SpreadsheetPushResponse>;
  pushSheetsWorkbook(
    companyId: string,
    request: SpreadsheetPushRequest,
    idempotencyKey?: string,
  ): Promise<SpreadsheetPushResponse>;
  getDesktopExcelManifest(
    companyId: string,
    loopbackOrigin: string,
  ): Promise<DesktopExcelManifestResponse>;
  getDesktopSyncStatus(
    companyId: string,
    query?: { readonly localSnapshotSha256?: string; readonly remoteSnapshotSha256?: string },
  ): Promise<DesktopSyncStatusResponse>;
  pushDesktopSync(
    companyId: string,
    request: DesktopSyncPushRequest,
  ): Promise<DesktopSyncMutationResponse>;
  pullDesktopSync(
    companyId: string,
    request: DesktopSyncPullRequest,
  ): Promise<DesktopSyncMutationResponse>;
  runMonteCarloSimulation(
    companyId: string,
    idempotencyKey: string,
    request: MonteCarloRunRequest,
  ): Promise<PersistedSimulationRun>;
  listMonteCarloRuns(
    companyId: string,
    query?: { readonly limit?: number | null },
  ): Promise<SimulationListResponse>;
  getMonteCarloRun(companyId: string, runId: string): Promise<PersistedSimulationRun>;
  getArchivingOverview(companyId: string): Promise<ArchivingOverviewResponse>;
  upsertRetentionPolicy(
    companyId: string,
    request: RetentionPolicyInput,
  ): Promise<RetentionPolicyRecord>;
  archiveFiscalYear(
    companyId: string,
    request: ArchiveFiscalYearRequest,
  ): Promise<ArchivingMutationResponse>;
  restoreFiscalYear(
    companyId: string,
    request: RestoreFiscalYearRequest,
  ): Promise<ArchivingMutationResponse>;
  getBillingOverview(companyId: string): Promise<{ readonly subscription: SubscriptionState | null; readonly usage: { readonly aiCallsLastHour: number } }>;
  updateBillingSubscription(companyId: string, request: UpsertSubscriptionRequest): Promise<SubscriptionState>;
  createBillingPortalSession(companyId: string): Promise<{ readonly url: string; readonly returnUrl: string; readonly mode: string }>;
  getDataResidency(companyId: string): Promise<{ readonly dataRegion: string; readonly events: readonly ResidencyPolicyEvent[] }>;
  checkResidencyEgress(companyId: string, request: CheckResidencyEgressRequest): Promise<{ readonly evaluation: RegionEgressResult; readonly event: ResidencyPolicyEvent }>;
  listBenchmarks(companyId: string): Promise<{ readonly series: readonly BenchmarkSeriesRecord[] }>;
  publishBenchmarkCohort(companyId: string, request: BenchmarkCohortRequest): Promise<{ readonly result: BenchmarkCohortResult; readonly record: BenchmarkSeriesRecord }>;
  listMarketplaceListings(companyId: string): Promise<{ readonly listings: readonly MarketplaceListingRecord[] }>;
  createMarketplaceListing(companyId: string, request: CreateListingRequest): Promise<{ readonly listing: MarketplaceListingRecord }>;
  listMarketplaceInstalls(companyId: string): Promise<{ readonly installs: readonly MarketplaceInstallRecord[] }>;
  installMarketplaceListing(companyId: string, request: InstallListingRequest): Promise<{ readonly install: MarketplaceInstallRecord }>;
  uninstallMarketplaceListing(companyId: string, installId: string): Promise<{ readonly install: MarketplaceInstallRecord }>;
}

export type {
  ArchiveFiscalYearRequest,
  ArchivingMutationResponse,
  ArchivingOverviewResponse,
  FiscalYearArchiveRecord,
  FiscalYearSummaryStatus,
  MultiYearFiscalSummaryRow,
  PagedTrialBalanceReport,
  RestoreFiscalYearRequest,
  RetentionDataClass,
  RetentionPolicyInput,
  RetentionPolicyRecord,
  AssumptionParameter,
  AssumptionRangeInput,
  DistributionKind,
  HistogramBucket,
  MonteCarloRunRequest,
  MonteCarloSimulationResult,
  PersistedSimulationRun,
  SimulationListResponse,
  SimulationPercentiles,
  SimulationStatus,
  TornadoSensitivityRow,
  AllocationMethod,
  ApproveLrpRequest,
  CommissionTierInput,
  DimensionAllocationRuleInput,
  DimensionProfitabilityRow,
  DimensionSliceInput,
  DimensionType,
  EvaluateProfitabilityRequest,
  LrpHorizonYears,
  LrpMdaBridgeStep,
  LrpOpeningBalanceSheet,
  LrpPlanEvaluation,
  LrpProjectedYear,
  LrpStatus,
  LrpStoredPlanSummary,
  LrpWorkspaceResponse,
  LrpYearAssumptionInput,
  ProfitabilityOverheadAccount,
  ProfitabilityPoolTieOut,
  ProfitabilityReport,
  ProfitabilityWorkspaceResponse,
  RepPeriodProjection,
  SaasCohortFactInput,
  SaasFinancialContext,
  SaasMetricsSummary,
  SaasWorkspaceResponse,
  SalesCommitRequest,
  SalesCommitResponse,
  SalesPlanComputation,
  SalesQuotaInput,
  SalesWorkspaceResponse,
  SaveLrpRequest,
  SaveCommissionTiersRequest,
  SaveProfitabilityRulesRequest,
  SaveSaasCohortsRequest,
  SaveSalesQuotasRequest,
};

function boardPackQuery(period: string, fiscalYear?: number | null): string {
  const params = new URLSearchParams({ period });
  if (fiscalYear !== undefined && fiscalYear !== null) params.set('year', String(fiscalYear));
  return params.toString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toApiError(status: number, body: unknown): ApiClientError {
  const envelope = isRecord(body) && isRecord(body['error']) ? body['error'] : null;
  const code = envelope !== null && typeof envelope['code'] === 'string' ? envelope['code'] : 'INTERNAL_ERROR';
  const userMedia =
    envelope !== null && typeof envelope['userMessage'] === 'string'
      ? envelope['userMessage']
      : 'The server rejected the request.';
  const details = envelope !== null && isRecord(envelope['details']) ? envelope['details'] : {};
  return new ApiClientError({ code, userMessage: userMedia, httpStatus: status, details });
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  const baseUrl = options.baseUrl ?? '';
  const doFetch = options.fetchImpl ?? globalThis.fetch.bind(globalThis);

  async function request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    requireAuth = true,
    extraHeaders?: Readonly<Record<string, string>>,
  ): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (extraHeaders !== undefined) {
      for (const [k, v] of Object.entries(extraHeaders)) {
        headers[k] = v;
      }
    }
    if (requireAuth) {
      const token = options.getToken();
      if (token === null || token.length === 0) {
        throw new ApiClientError({
          code: 'SESSION_REQUIRED',
          userMessage: 'Sign in before loading company data.',
          httpStatus: 401,
          details: {},
        });
      }
      headers['authorization'] = `Bearer ${token}`;
    }

    const response = await doFetch(`${baseUrl}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

    const text = await response.text();
    let parsed: unknown = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        // A proxy or gateway can answer with HTML; treat it as "no typed envelope" and let the
        // status decide the error code instead of throwing a JSON SyntaxError at the screen.
        parsed = null;
      }
    }
    if (!response.ok) {
      throw toApiError(response.status, parsed);
    }
    return parsed as T;
  }

  return {
    signInSandboxToken: (requestBody) =>
      request<SandboxTokenResponse>(
        'POST',
        '/api/session/sandbox-token',
        { email: requestBody.email, displayName: requestBody.displayName, ttlSeconds: 3600 },
        false,
      ),
    getSessionWorkspace: () => request<SessionWorkspace>('GET', '/api/session/workspace'),
    createCompany: (companyRequest) =>
      request<CompanyWorkspace>('POST', '/api/setup/company', companyRequest),
    getCompanyWorkspace: (companyId) =>
      request<CompanyWorkspace>('GET', `/api/companies/${encodeURIComponent(companyId)}/workspace`),
    getStatements: (companyId, query) => {
      const params = new URLSearchParams({ period: query.period });
      if (query.fiscalYear !== undefined && query.fiscalYear !== null) {
        params.set('year', String(query.fiscalYear));
      }
      if (query.includeArchived === true) {
        params.set('includeArchived', 'true');
      }
      return request<FinancialStatementsPayload>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/statements?${params.toString()}`,
      );
    },
    /**
     * Company-scoped read-only preview. The SERVER classifies the rows against its own chart and
     * applies the journal-balance gate, so the browser never supplies — or invents — the set of
     * mapped accounts and the preview can never disagree with the commit (§1.6-7, G1).
     */
    previewImport: (companyId, previewRequest) =>
      request<ImportPreviewPayload>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/import/preview`,
        { csvText: previewRequest.csvText },
      ),
    getChart: (companyId) =>
      request<ChartOfAccountsPayload>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/accounts`,
      ),
    importChart: (companyId, chartRequest) =>
      request<ChartImportPayload>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/chart/import`,
        { csvText: chartRequest.csvText },
      ),
    getCoaMappings: (companyId, query) => {
      const params = new URLSearchParams();
      if (query?.asOfDate !== undefined) params.set('asOfDate', query.asOfDate);
      const suffix = params.size > 0 ? `?${params.toString()}` : '';
      return request<CoaMappingReportPayload>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/coa-mapping${suffix}`,
      );
    },
    commitCoaMappings: (companyId, mappingRequest) =>
      request<CoaMappingCommitPayload>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/coa-mapping/commit`,
        { entries: mappingRequest.entries },
      ),
    getBudget: (companyId, query) => {
      const params = new URLSearchParams();
      params.set('year', String(query.fiscalYear));
      return request<BudgetReportPayload>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/budget?${params.toString()}`,
      );
    },
    getBva: (companyId, query) => {
      const params = new URLSearchParams();
      params.set('period', query.period);
      if (query.fiscalYear !== undefined && query.fiscalYear !== null) {
        params.set('year', String(query.fiscalYear));
      }
      return request<BvaReportPayload>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/bva?${params.toString()}`,
      );
    },
    getBoardPack: (companyId, query) =>
      request<BoardPackReportPayload>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/board-pack?${boardPackQuery(query.period, query.fiscalYear)}`,
      ),
    /**
     * Binary export: same token, same relative URL and the same typed error envelope as JSON
     * routes. The browser receives an opaque Blob; it never parses or reformats a money value.
     */
    downloadBoardPack: async (companyId, query) => {
      const token = options.getToken();
      if (token === null || token.length === 0) {
        throw new ApiClientError({
          code: 'SESSION_REQUIRED',
          userMessage: 'Sign in before exporting a board pack.',
          httpStatus: 401,
          details: {},
        });
      }
      const params = new URLSearchParams(boardPackQuery(query.period, query.fiscalYear));
      params.set('format', query.format);
      const response = await doFetch(
        `${baseUrl}/api/companies/${encodeURIComponent(companyId)}/board-pack/export?${params.toString()}`,
        { method: 'GET', headers: { authorization: `Bearer ${token}`, accept: '*/*' } },
      );
      if (!response.ok) {
        throw toApiError(response.status, await response.json().catch(() => null));
      }
      return response.blob();
    },
    importBudget: (companyId, budgetRequest) =>
      request<BudgetImportPayload>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/budget/import`,
        {
          csvText: budgetRequest.csvText,
          fiscalYear: budgetRequest.fiscalYear,
          ...(budgetRequest.sourceFilename === undefined
            ? {}
            : { sourceFilename: budgetRequest.sourceFilename }),
        },
      ),
    commitImport: (companyId, commitRequest) =>
      request<ImportCommitPayload>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/import/commit`,
        {
          kind: commitRequest.kind,
          sourceFilename: commitRequest.sourceFilename,
          csvText: commitRequest.csvText,
          ...(commitRequest.dqPolicy === undefined ? {} : { dqPolicy: commitRequest.dqPolicy }),
        },
      ),
    getTrialBalance: (companyId, query) => {
      const params = new URLSearchParams();
      if (query?.period !== undefined && query.period !== null) params.set('period', query.period);
      if (query?.fiscalYear !== undefined && query.fiscalYear !== null) {
        params.set('year', String(query.fiscalYear));
      }
      if (query?.includeArchived === true) {
        params.set('includeArchived', 'true');
      }
      const suffix = params.toString();
      return request<TrialBalancePayload>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/trial-balance${suffix.length > 0 ? `?${suffix}` : ''}`,
      );
    },
    getPagedTrialBalance: async (companyId, query) => {
      const params = new URLSearchParams();
      if (query?.offset !== undefined) params.set('offset', String(query.offset));
      if (query?.limit !== undefined) params.set('limit', String(query.limit));
      if (query?.search !== undefined && query.search.trim().length > 0) {
        params.set('search', query.search.trim());
      }
      if (query?.period !== undefined && query.period !== null && query.period.length > 0) {
        params.set('period', query.period);
      }
      if (query?.fiscalYear !== undefined && query.fiscalYear !== null) {
        params.set('year', String(query.fiscalYear));
      }
      if (query?.includeArchived === true) {
        params.set('includeArchived', 'true');
      }
      const suffix = params.toString();
      return PagedTrialBalanceReportSchema.parse(
        await request<unknown>(
          'GET',
          `/api/companies/${encodeURIComponent(companyId)}/trial-balance/paged${suffix.length > 0 ? `?${suffix}` : ''}`,
        ),
      );
    },
    getAccountDrilldown: (companyId, accountCode, query) => {
      const params = new URLSearchParams();
      if (query?.period !== undefined && query.period !== null) params.set('period', query.period);
      if (query?.fiscalYear !== undefined && query.fiscalYear !== null) {
        params.set('year', String(query.fiscalYear));
      }
      if (query?.includeArchived === true) {
        params.set('includeArchived', 'true');
      }
      const suffix = params.toString();
      return request<AccountDrilldownPayload>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/accounts/${encodeURIComponent(accountCode)}/drill${
          suffix.length > 0 ? `?${suffix}` : ''
        }`,
      );
    },
    getStatementLineLineage: (companyId, statementLineKey, query) => {
      const params = new URLSearchParams();
      if (query?.period !== undefined && query.period !== null) params.set('period', query.period);
      if (query?.fiscalYear !== undefined && query.fiscalYear !== null) {
        params.set('year', String(query.fiscalYear));
      }
      const suffix = params.toString();
      return request<StatementLineLineageGraph>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/lineage/${encodeURIComponent(statementLineKey)}${
          suffix.length > 0 ? `?${suffix}` : ''
        }`,
      );
    },
    listPlanningScenarios: (companyId) =>
      request<ScenarioListResponse>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/planning/scenarios`,
      ),
    previewDriverPlan: (companyId, body) =>
      request<DriverPlanPreviewResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/planning/drivers/preview`,
        body,
      ),
    commitDriverPlan: (companyId, body) =>
      request<DriverPlanCommitResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/planning/drivers/commit`,
        body,
      ),
    getRollingForecast: (companyId, query) => {
      const params = new URLSearchParams({
        year: String(query.year),
        scenario: query.scenario,
      });
      if (query.cutoffPeriod !== undefined && query.cutoffPeriod !== null) {
        params.set('cutoffPeriod', query.cutoffPeriod);
      }
      return request<RollingForecastResponse>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/planning/rolling-forecast?${params.toString()}`,
      );
    },
    compareScenarios: (companyId, query) => {
      const params = new URLSearchParams({
        year: String(query.year),
        base: query.base,
        target: query.target,
      });
      return request<ScenarioComparisonResponse>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/planning/compare?${params.toString()}`,
      );
    },
    getWorkflowOverview: (companyId, query) => {
      const params = new URLSearchParams();
      if (query?.scenario !== undefined && query.scenario !== null && query.scenario.trim().length > 0) {
        params.set('scenario', query.scenario.trim());
      }
      const suffix = params.toString();
      return request<WorkflowOverviewResponse>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/workflow${suffix.length > 0 ? `?${suffix}` : ''}`,
      );
    },
    addCompanyMember: (companyId, memberRequest) =>
      request<CompanyMember>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/members`,
        memberRequest,
      ),
    createApprovalTask: (companyId, taskRequest) =>
      request<ApprovalTaskSummary>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/workflow/approvals`,
        taskRequest,
      ),
    transitionApprovalTask: (companyId, taskId, transitionRequest) =>
      request<ApprovalTaskSummary>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/workflow/approvals/${encodeURIComponent(taskId)}/transition`,
        transitionRequest,
      ),
    createWorkflowComment: (companyId, commentRequest) =>
      request<WorkflowCommentSummary>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/workflow/comments`,
        commentRequest,
      ),
    markNotificationRead: (companyId, notificationId) =>
      request<WorkflowNotificationSummary>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/workflow/notifications/${encodeURIComponent(notificationId)}/read`,
        {},
      ),
    getWorkforceWorkspace: (companyId, query) => {
      const params = new URLSearchParams();
      if (query?.year !== undefined && query.year !== null) {
        params.set('year', String(query.year));
      }
      const suffix = params.toString();
      return request<WorkforceWorkspaceResponse>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/workforce${suffix.length > 0 ? `?${suffix}` : ''}`,
      );
    },
    saveWorkforcePositions: (companyId, body) =>
      request<WorkforceWorkspaceResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/workforce/positions`,
        body,
      ),
    previewWorkforcePlan: (companyId, body) =>
      request<WorkforcePreviewResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/workforce/preview`,
        body,
      ),
    commitWorkforcePlan: (companyId, body) =>
      request<WorkforceCommitResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/workforce/commit`,
        body,
      ),
    getFluxAnalysis: (companyId, query) => {
      const params = new URLSearchParams({ period: query.period });
      if (query.fiscalYear !== undefined && query.fiscalYear !== null) {
        params.set('year', String(query.fiscalYear));
      }
      if (query.minAbs !== undefined && query.minAbs !== null && query.minAbs.trim().length > 0) {
        params.set('minAbs', query.minAbs.trim());
      }
      if (query.topN !== undefined && query.topN !== null) {
        params.set('topN', String(query.topN));
      }
      return request<FluxAnalysisResponse>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/variance/flux?${params.toString()}`,
      );
    },
    computePvmBridge: (companyId, body) =>
      request<PvmBridgeResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/variance/pvm`,
        body,
      ),
    getDashboardSummary: (companyId, query) => {
      const params = new URLSearchParams({ period: query.period });
      if (query.fiscalYear !== undefined && query.fiscalYear !== null) {
        params.set('year', String(query.fiscalYear));
      }
      if (query.template !== undefined && query.template !== null) {
        params.set('template', query.template);
      }
      return request<DashboardSummaryResponse>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/dashboards?${params.toString()}`,
      );
    },
    listIndustryPacks: (companyId) =>
      request<IndustryPackCatalogResponse>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/packs`,
      ),
    applyIndustryPack: (companyId, packKey) =>
      request<ApplyIndustryPackResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/packs/${encodeURIComponent(packKey)}/apply`,
        {},
      ),
    listConnectors: (companyId) =>
      request<ConnectorsOverviewResponse>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/connectors`,
      ),
    createConnector: (companyId, body) =>
      request<ConnectorConfigSummary>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/connectors`,
        body,
      ),
    listConnectorRuns: (companyId, connectorId) =>
      request<ConnectorRunsResponse>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/connectors/${encodeURIComponent(connectorId)}/runs`,
      ),
    syncConnector: (companyId, connectorId, body) =>
      request<SyncConnectorResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/connectors/${encodeURIComponent(connectorId)}/sync`,
        body,
      ),
    listPartnerBenchmarkFeeds: (companyId) =>
      request<readonly PartnerBenchmarkFeedRecord[]>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/benchmarks/partner-feeds`,
      ),
    ingestPartnerBenchmarkFeed: (companyId, body) =>
      request<PartnerBenchmarkFeedRecord>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/benchmarks/partner-feeds`,
        body,
      ),
    listPublishers: (companyId) =>
      request<readonly PublisherAccountRecord[]>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/marketplace/publishers`,
      ),
    createPublisher: (companyId, body) =>
      request<PublisherAccountRecord>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/marketplace/publishers`,
        body,
      ),
    revokePublisher: (companyId, publisherId) =>
      request<{ readonly publisher: PublisherAccountRecord; readonly revokedInstalls: number }>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/marketplace/publishers/${encodeURIComponent(publisherId)}/revoke`,
      ),
    listMarketplacePayouts: (companyId) =>
      request<readonly MarketplacePayoutRecord[]>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/marketplace/payouts`,
      ),
    createMarketplacePayout: (companyId, body) =>
      request<{ readonly record: MarketplacePayoutRecord; readonly split: PayoutSplitDto }>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/marketplace/payouts`,
        body,
      ),
    listCopilotSessions: (companyId) =>
      request<readonly CopilotSessionRecord[]>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/ai/copilot/sessions`,
      ),
    proposeCopilotStress: (companyId, body) =>
      request<CopilotProposeResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/ai/copilot/propose`,
        body,
      ),
    applyCopilotSession: (companyId, sessionId) =>
      request<CopilotSessionRecord>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/ai/copilot/${encodeURIComponent(sessionId)}/apply`,
      ),
    listPluginRuns: (companyId) =>
      request<readonly PluginRunRecord[]>('GET', `/api/companies/${encodeURIComponent(companyId)}/plugins/runs`),
    evaluatePlugin: (companyId, listingId, body) =>
      request<{ readonly run: PluginRunRecord; readonly evaluation: PluginEvaluationResult }>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/plugins/${encodeURIComponent(listingId)}/evaluate`,
        body,
      ),
    listMaTransactions: (companyId) =>
      request<readonly MaTransactionRecord[]>('GET', `/api/companies/${encodeURIComponent(companyId)}/ma/transactions`),
    createMaTransaction: (companyId, body) =>
      request<{ readonly record: MaTransactionRecord; readonly result: AcquisitionProFormaResult }>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/ma/transactions`,
        body,
      ),
    listEquityRounds: (companyId) =>
      request<readonly EquityRoundRecord[]>('GET', `/api/companies/${encodeURIComponent(companyId)}/ma/rounds`),
    createEquityRound: (companyId, body) =>
      request<{ readonly record: EquityRoundRecord; readonly result: EquityRoundDilutionResult }>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/ma/rounds`,
        body,
      ),
    listErpCompanyCodeMaps: (companyId, provider) =>
      request<readonly ErpCompanyCodeMap[]>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/connectors/erp-company-codes${
          provider === undefined ? '' : `?provider=${encodeURIComponent(provider)}`
        }`,
      ),
    upsertErpCompanyCodeMap: (companyId, body) =>
      request<ErpCompanyCodeMap>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/connectors/erp-company-codes`,
        body,
      ),
    validateOnboarding: (companyId, body) =>
      request<OnboardingValidationReport>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/onboarding/validate`,
        body,
      ),
    approveOnboardingMappings: (companyId, body) =>
      request<OnboardingApproveMappingsResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/onboarding/mappings/approve`,
        body,
      ),
    rehearseOnboarding: (companyId, body) =>
      request<OnboardingRehearseResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/onboarding/rehearse`,
        body,
      ),
    getOnboardingChecklist: (companyId) =>
      request<OnboardingChecklistResponse>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/onboarding/checklist`,
      ),
    signOffOnboardingChecklist: (companyId) =>
      request<OnboardingChecklistResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/onboarding/checklist/signoff`,
        {},
      ),
    getCloseWorkspace: (companyId, query) => {
      const params = new URLSearchParams();
      if (query?.year !== undefined && query.year !== null) params.set('year', String(query.year));
      if (query?.period !== undefined && query.period !== null) params.set('period', query.period);
      const suffix = params.toString();
      return request<CloseWorkspaceResponse>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/close${suffix.length > 0 ? `?${suffix}` : ''}`,
      );
    },
    upsertCloseTemplates: (companyId, body) =>
      request<UpsertCloseTemplatesResponse>(
        'PUT',
        `/api/companies/${encodeURIComponent(companyId)}/close/templates`,
        body,
      ),
    initializeCloseCycle: (companyId, body) =>
      request<CloseWorkspaceResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/close/cycles`,
        body,
      ),
    transitionCloseTask: (companyId, cycleId, taskId, body) =>
      request<CloseWorkspaceResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/close/cycles/${encodeURIComponent(cycleId)}/tasks/${encodeURIComponent(taskId)}/transition`,
        body,
      ),
    transitionPeriodLock: (companyId, periodId, body) =>
      request<CloseWorkspaceResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/close/periods/${encodeURIComponent(periodId)}/lock`,
        body,
      ),
    getExceptionsWorkspace: (companyId, query) => {
      const params = new URLSearchParams();
      if (query?.year !== undefined && query.year !== null) params.set('year', String(query.year));
      if (query?.period !== undefined && query.period !== null) params.set('period', query.period);
      const suffix = params.toString();
      return request<ExceptionWorkspaceResponse>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/exceptions${suffix.length > 0 ? `?${suffix}` : ''}`,
      );
    },
    scanCompanyExceptions: (companyId, body) =>
      request<ExceptionWorkspaceResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/exceptions/scan`,
        body ?? {},
      ),
    transitionExceptionFinding: (companyId, findingId, body) =>
      request<ExceptionWorkspaceResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/exceptions/${encodeURIComponent(findingId)}/transition`,
        body,
      ),
    rectifyExceptionFinding: (companyId, findingId, body) =>
      request<ExceptionWorkspaceResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/exceptions/${encodeURIComponent(findingId)}/rectify`,
        body,
      ),
    getConsolidationWorkspace: (companyId) =>
      request<ConsolidationWorkspaceResponse>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/consolidation`,
      ),
    createConsolidationEntity: (companyId, body) =>
      request<ConsolidationEntitySummary>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/consolidation/entities`,
        body,
      ),
    upsertEntityOwnership: (companyId, body) =>
      request<EntityOwnershipSummary>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/consolidation/ownerships`,
        body,
      ),
    upsertFxRate: (companyId, body) =>
      request<FxRateSummary>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/consolidation/fx-rates`,
        body,
      ),
    createIntercompanyRule: (companyId, body) =>
      request<IntercompanyRuleSummary>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/consolidation/ic-rules`,
        body,
      ),
    previewFxRevaluation: (companyId, body) =>
      request<MonetaryRevaluationResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/consolidation/fx-revaluation`,
        body,
      ),
    runConsolidation: (companyId, body) =>
      request<ConsolidationRunSummary>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/consolidation/runs`,
        body,
      ),
    listCapexAssets: async (companyId) => {
      const raw = await request<{ readonly assets: unknown[] }>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/capex/assets`,
      );
      return raw.assets.map((item) => CapexAssetSchema.parse(item));
    },
    createCapexAsset: async (companyId, body) =>
      CapexAssetSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/capex/assets`,
          body,
        ),
      ),
    computeCapexSchedule: async (companyId, body) => {
      const raw = await request<{ readonly summaries: unknown[] }>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/capex/schedule`,
        body,
      );
      return raw.summaries.map((item) => CapexAssetScheduleSummarySchema.parse(item));
    },
    commitCapexSchedule: async (companyId, body) =>
      CapexCommitResponseSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/capex/commit`,
          body,
        ),
      ),
    getAiPolicy: async (companyId) =>
      AiPolicyConfigSchema.parse(
        await request<unknown>(
          'GET',
          `/api/companies/${encodeURIComponent(companyId)}/ai/policy`,
        ),
      ),
    updateAiPolicy: async (companyId, body) =>
      AiPolicyConfigSchema.parse(
        await request<unknown>(
          'PUT',
          `/api/companies/${encodeURIComponent(companyId)}/ai/policy`,
          body,
        ),
      ),
    generateAiCommentary: async (companyId, body) =>
      GenerateCommentaryResponseSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/ai/commentary/generate`,
          body,
        ),
      ),
    transitionNarrativeCommentary: async (companyId, commentaryId, body) =>
      NarrativeCommentarySchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/ai/commentary/${encodeURIComponent(commentaryId)}/transition`,
          body,
        ),
      ),
    runAiNlq: async (companyId, body) =>
      NlqResponseSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/ai/nlq`,
          body,
        ),
      ),
    evaluateGuardedFormula: async (companyId, body) =>
      FormulaEvalResponseSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/ai/formula/evaluate`,
          body,
        ),
      ),
    getTreasuryForecast: async (companyId, query) => {
      const params = new URLSearchParams();
      if (query?.scenarioId) params.set('scenarioId', query.scenarioId);
      if (query?.planVersionId) params.set('planVersionId', query.planVersionId);
      const suffix = params.toString().length > 0 ? `?${params.toString()}` : '';
      return TreasuryForecastPayloadSchema.parse(
        await request<unknown>(
          'GET',
          `/api/companies/${encodeURIComponent(companyId)}/treasury/forecast${suffix}`,
        ),
      );
    },
    saveCreditFacility: async (companyId, body) =>
      CreditFacilitySchema.parse(
        await request<unknown>(
          'PUT',
          `/api/companies/${encodeURIComponent(companyId)}/treasury/facility`,
          body,
        ),
      ),
    saveWeeklyCashLines: async (companyId, body) =>
      SaveWeeklyCashLinesResponseSchema.parse(
        await request<unknown>(
          'PUT',
          `/api/companies/${encodeURIComponent(companyId)}/treasury/weeks`,
          body,
        ),
      ),
    getSalesWorkspace: async (companyId, query) => {
      const params = new URLSearchParams();
      if (query?.fiscalYear !== undefined && query.fiscalYear !== null) {
        params.set('fiscalYear', String(query.fiscalYear));
      }
      const suffix = params.toString().length > 0 ? `?${params.toString()}` : '';
      return SalesWorkspaceResponseSchema.parse(
        await request<unknown>(
          'GET',
          `/api/companies/${encodeURIComponent(companyId)}/sales/workspace${suffix}`,
        ),
      );
    },
    saveSalesQuotas: async (companyId, body) => {
      const raw = await request<{ quotas: unknown[] }>(
        'PUT',
        `/api/companies/${encodeURIComponent(companyId)}/sales/quotas`,
        body,
      );
      return { quotas: (raw.quotas ?? []).map((q) => SalesQuotaInputSchema.parse(q)) };
    },
    saveCommissionTiers: async (companyId, body) => {
      const raw = await request<{ tiers: unknown[] }>(
        'PUT',
        `/api/companies/${encodeURIComponent(companyId)}/sales/tiers`,
        body,
      );
      return { tiers: (raw.tiers ?? []).map((t) => CommissionTierInputSchema.parse(t)) };
    },
    commitSalesPlan: async (companyId, body) =>
      SalesCommitResponseSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/sales/commit`,
          body,
        ),
      ),
    getSaasCohorts: async (companyId, query) => {
      const params = new URLSearchParams();
      if (query?.fiscalYear !== undefined && query.fiscalYear !== null) {
        params.set('fiscalYear', String(query.fiscalYear));
      }
      if (query?.throughPeriodCode !== undefined && query.throughPeriodCode !== null && query.throughPeriodCode.trim().length > 0) {
        params.set('throughPeriodCode', query.throughPeriodCode.trim());
      }
      const suffix = params.toString().length > 0 ? `?${params.toString()}` : '';
      return SaasWorkspaceResponseSchema.parse(
        await request<unknown>(
          'GET',
          `/api/companies/${encodeURIComponent(companyId)}/saas/cohorts${suffix}`,
        ),
      );
    },
    saveSaasCohorts: async (companyId, body) => {
      const raw = await request<{ cohorts: unknown[] }>(
        'PUT',
        `/api/companies/${encodeURIComponent(companyId)}/saas/cohorts`,
        body,
      );
      return {
        cohorts: (raw.cohorts ?? []).map((c) =>
          SaasCohortFactInputSchema.extend({ endingArr: SaasCohortFactInputSchema.shape.startingArr }).parse(c),
        ),
      };
    },
    getProfitabilityRules: async (companyId, query) => {
      const params = new URLSearchParams();
      if (query?.fiscalYear !== undefined && query.fiscalYear !== null) {
        params.set('fiscalYear', String(query.fiscalYear));
      }
      if (
        query?.throughPeriodCode !== undefined &&
        query.throughPeriodCode !== null &&
        query.throughPeriodCode.trim().length > 0
      ) {
        params.set('throughPeriodCode', query.throughPeriodCode.trim());
      }
      const suffix = params.toString().length > 0 ? `?${params.toString()}` : '';
      return ProfitabilityWorkspaceResponseSchema.parse(
        await request<unknown>(
          'GET',
          `/api/companies/${encodeURIComponent(companyId)}/profitability/rules${suffix}`,
        ),
      );
    },
    saveProfitabilityRules: async (companyId, body) => {
      const raw = await request<{ rules: unknown[] }>(
        'PUT',
        `/api/companies/${encodeURIComponent(companyId)}/profitability/rules`,
        body,
      );
      return {
        rules: (raw.rules ?? []).map((r) => DimensionAllocationRuleInputSchema.parse(r)),
      };
    },
    evaluateProfitability: async (companyId, body) =>
      ProfitabilityReportSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/profitability/evaluate`,
          body,
        ),
      ),
    getLongRangePlan: async (companyId, query) => {
      const params = new URLSearchParams();
      if (query?.planId !== undefined && query.planId !== null && query.planId.trim().length > 0) {
        params.set('planId', query.planId.trim());
      }
      const suffix = params.toString().length > 0 ? `?${params.toString()}` : '';
      return LrpWorkspaceResponseSchema.parse(
        await request<unknown>(
          'GET',
          `/api/companies/${encodeURIComponent(companyId)}/planning/lrp${suffix}`,
        ),
      );
    },
    saveLongRangePlan: async (companyId, body) =>
      LrpStoredPlanSummarySchema.parse(
        await request<unknown>(
          'PUT',
          `/api/companies/${encodeURIComponent(companyId)}/planning/lrp`,
          body,
        ),
      ),
    approveLongRangePlan: async (companyId, planId, body) =>
      LrpStoredPlanSummarySchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/planning/lrp/${encodeURIComponent(planId)}/approve`,
          body,
        ),
      ),
    pullExcelWorkbook: async (companyId, query) => {
      const params = new URLSearchParams();
      if (query?.year !== undefined && query.year !== null) params.set('year', String(query.year));
      if (query?.scenario !== undefined && query.scenario !== null && query.scenario.trim().length > 0) {
        params.set('scenario', query.scenario.trim());
      }
      const suffix = params.toString().length > 0 ? `?${params.toString()}` : '';
      return SpreadsheetPullResponseSchema.parse(
        await request<unknown>(
          'GET',
          `/api/companies/${encodeURIComponent(companyId)}/spreadsheets/excel/pull${suffix}`,
        ),
      );
    },
    pullSheetsWorkbook: async (companyId, query) => {
      const params = new URLSearchParams();
      if (query?.year !== undefined && query.year !== null) params.set('year', String(query.year));
      if (query?.scenario !== undefined && query.scenario !== null && query.scenario.trim().length > 0) {
        params.set('scenario', query.scenario.trim());
      }
      const suffix = params.toString().length > 0 ? `?${params.toString()}` : '';
      return SpreadsheetPullResponseSchema.parse(
        await request<unknown>(
          'GET',
          `/api/companies/${encodeURIComponent(companyId)}/spreadsheets/sheets/pull${suffix}`,
        ),
      );
    },
    pushExcelWorkbook: async (companyId, body, idempotencyKey) => {
      const headers =
        idempotencyKey !== undefined && idempotencyKey.length > 0
          ? { 'Idempotency-Key': idempotencyKey }
          : undefined;
      return SpreadsheetPushResponseSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/spreadsheets/excel/push`,
          body,
          true,
          headers,
        ),
      );
    },
    pushSheetsWorkbook: async (companyId, body, idempotencyKey) => {
      const headers =
        idempotencyKey !== undefined && idempotencyKey.length > 0
          ? { 'Idempotency-Key': idempotencyKey }
          : undefined;
      return SpreadsheetPushResponseSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/spreadsheets/sheets/push`,
          body,
          true,
          headers,
        ),
      );
    },
    getDesktopExcelManifest: async (companyId, loopbackOrigin) => {
      // Local desktop sideloader (`WI-0097B`): the server refuses anything but a loopback origin.
      const suffix = `?origin=${encodeURIComponent(loopbackOrigin)}`;
      return DesktopExcelManifestResponseSchema.parse(
        await request<unknown>(
          'GET',
          `/api/companies/${encodeURIComponent(companyId)}/spreadsheets/excel/desktop-manifest${suffix}`,
        ),
      );
    },
    getDesktopSyncStatus: async (companyId, query) => {
      const params = new URLSearchParams();
      if (query?.localSnapshotSha256 !== undefined && query.localSnapshotSha256.length > 0) {
        params.set('localSnapshotSha256', query.localSnapshotSha256);
      }
      if (query?.remoteSnapshotSha256 !== undefined && query.remoteSnapshotSha256.length > 0) {
        params.set('remoteSnapshotSha256', query.remoteSnapshotSha256);
      }
      const suffix = params.toString().length > 0 ? `?${params.toString()}` : '';
      return DesktopSyncStatusResponseSchema.parse(
        await request<unknown>(
          'GET',
          `/api/companies/${encodeURIComponent(companyId)}/desktop/sync/status${suffix}`,
        ),
      );
    },
    pushDesktopSync: async (companyId, body) => {
      // Validated on both sides: the client cannot send a field the server would drop.
      const payload = DesktopSyncPushBodySchema.parse(body);
      return DesktopSyncMutationResponseSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/desktop/sync/push`,
          payload,
          true,
        ),
      );
    },
    pullDesktopSync: async (companyId, body) => {
      const payload = DesktopSyncPullBodySchema.parse(body);
      return DesktopSyncMutationResponseSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/desktop/sync/pull`,
          payload,
          true,
        ),
      );
    },
    runMonteCarloSimulation: async (companyId, idempotencyKey, body) =>
      PersistedSimulationRunSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/simulations/run`,
          body,
          true,
          { 'Idempotency-Key': idempotencyKey },
        ),
      ),
    listMonteCarloRuns: async (companyId, query) => {
      const params = new URLSearchParams();
      if (query?.limit !== undefined && query.limit !== null) {
        params.set('limit', String(query.limit));
      }
      const suffix = params.toString().length > 0 ? `?${params.toString()}` : '';
      return SimulationListResponseSchema.parse(
        await request<unknown>(
          'GET',
          `/api/companies/${encodeURIComponent(companyId)}/simulations${suffix}`,
        ),
      );
    },
    getMonteCarloRun: async (companyId, runId) =>
      PersistedSimulationRunSchema.parse(
        await request<unknown>(
          'GET',
          `/api/companies/${encodeURIComponent(companyId)}/simulations/${encodeURIComponent(runId)}`,
        ),
      ),
    getArchivingOverview: async (companyId) =>
      ArchivingOverviewResponseSchema.parse(
        await request<unknown>(
          'GET',
          `/api/companies/${encodeURIComponent(companyId)}/archiving`,
        ),
      ),
    upsertRetentionPolicy: async (companyId, body) =>
      RetentionPolicyRecordSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/archiving/policies`,
          body,
        ),
      ),
    archiveFiscalYear: async (companyId, body) =>
      ArchivingMutationResponseSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/archiving/archive`,
          body,
        ),
      ),
    restoreFiscalYear: async (companyId, body) =>
      ArchivingMutationResponseSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/archiving/restore`,
          body,
        ),
      ),
    getBillingOverview: (companyId) =>
      request<{ readonly subscription: SubscriptionState | null; readonly usage: { readonly aiCallsLastHour: number } }>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/billing`,
      ),
    updateBillingSubscription: (companyId, body) =>
      request<SubscriptionState>(
        'PUT',
        `/api/companies/${encodeURIComponent(companyId)}/billing/subscription`,
        body,
      ),
    createBillingPortalSession: (companyId) =>
      request<{ readonly url: string; readonly returnUrl: string; readonly mode: string }>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/billing/portal`,
      ),
    getDataResidency: (companyId) =>
      request<{ readonly dataRegion: string; readonly events: readonly ResidencyPolicyEvent[] }>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/residency`,
      ),
    checkResidencyEgress: (companyId, body) =>
      request<{ readonly evaluation: RegionEgressResult; readonly event: ResidencyPolicyEvent }>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/residency/check`,
        body,
      ),
    listBenchmarks: (companyId: string) =>
      request<{ readonly series: readonly BenchmarkSeriesRecord[] }>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/benchmarks`,
      ),
    publishBenchmarkCohort: (companyId: string, body: BenchmarkCohortRequest) =>
      request<{ readonly result: BenchmarkCohortResult; readonly record: BenchmarkSeriesRecord }>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/benchmarks/publish`,
        body,
      ),
    listMarketplaceListings: (companyId: string) =>
      request<{ readonly listings: readonly MarketplaceListingRecord[] }>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/marketplace/listings`,
      ),
    createMarketplaceListing: (companyId: string, body: CreateListingRequest) =>
      request<{ readonly listing: MarketplaceListingRecord }>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/marketplace/listings`,
        body,
      ),
    listMarketplaceInstalls: (companyId: string) =>
      request<{ readonly installs: readonly MarketplaceInstallRecord[] }>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/marketplace/installs`,
      ),
    installMarketplaceListing: (companyId: string, body: InstallListingRequest) =>
      request<{ readonly install: MarketplaceInstallRecord }>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/marketplace/installs`,
        body,
      ),
    uninstallMarketplaceListing: (companyId: string, installId: string) =>
      request<{ readonly install: MarketplaceInstallRecord }>(
        'DELETE',
        `/api/companies/${encodeURIComponent(companyId)}/marketplace/installs/${encodeURIComponent(installId)}`,
      ),
    listReportSchedules: async (companyId) =>
      z.array(ReportScheduleRecordSchema).parse(
        await request<unknown>(
          'GET',
          `/api/companies/${encodeURIComponent(companyId)}/distributions/schedules`,
        ),
      ),
    createReportSchedule: async (companyId, body) =>
      ReportScheduleRecordSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/distributions/schedules`,
          body,
        ),
      ),
    setReportScheduleStatus: async (companyId, scheduleId, status) =>
      ReportScheduleRecordSchema.parse(
        await request<unknown>(
          'PATCH',
          `/api/companies/${encodeURIComponent(companyId)}/distributions/schedules/${encodeURIComponent(scheduleId)}/status`,
          { status },
        ),
      ),
    dispatchReportSchedule: async (companyId, scheduleId, idempotencyKey) => {
      const res = await fetch(
        `${options.baseUrl ?? ''}/api/companies/${encodeURIComponent(companyId)}/distributions/schedules/${encodeURIComponent(scheduleId)}/dispatch`,
        {
          method: 'POST',
          headers: {
            ...(options.getToken() ? { authorization: `Bearer ${options.getToken()}` } : {}),
            'Idempotency-Key': idempotencyKey,
          },
        },
      );
      if (!res.ok) {
        let envelope: { readonly error?: { readonly code?: string; readonly userMessage?: string; readonly details?: Record<string, unknown> } };
        try {
          envelope = (await res.json()) as typeof envelope;
        } catch {
          envelope = {};
        }
        throw new ApiClientError({
          code: envelope.error?.code ?? 'HTTP_ERROR',
          userMessage: envelope.error?.userMessage ?? res.statusText,
          httpStatus: res.status,
          details: envelope.error?.details ?? {},
        });
      }
      const data = (await res.json()) as { readonly schedule: unknown; readonly dispatched: unknown };
      return {
        schedule: ReportScheduleRecordSchema.parse(data.schedule),
        dispatched: Boolean(data.dispatched),
      };
    },
    listAlertRules: async (companyId) =>
      z.array(AlertRuleRecordSchema).parse(
        await request<unknown>(
          'GET',
          `/api/companies/${encodeURIComponent(companyId)}/distributions/alerts`,
        ),
      ),
    createAlertRule: async (companyId, body) =>
      AlertRuleRecordSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/distributions/alerts`,
          body,
        ),
      ),
    setAlertRuleStatus: async (companyId, ruleId, status) =>
      AlertRuleRecordSchema.parse(
        await request<unknown>(
          'PATCH',
          `/api/companies/${encodeURIComponent(companyId)}/distributions/alerts/${encodeURIComponent(ruleId)}/status`,
          { status },
        ),
      ),
    evaluateAlertRules: async (companyId, body) =>
      EvaluateAlertsResponseSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/distributions/alerts/evaluate`,
          body,
        ),
      ),
    listDimensionPolicies: async (companyId) =>
      z.array(DimensionAccessPolicySchema).parse(
        await request<unknown>(
          'GET',
          `/api/companies/${encodeURIComponent(companyId)}/dimension-policies`,
        ),
      ),
    createDimensionPolicy: async (companyId, body) =>
      DimensionAccessPolicySchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/dimension-policies`,
          body,
        ),
      ),
    deleteDimensionPolicy: async (companyId, policyId) =>
      await request<{ readonly success: boolean }>(
        'DELETE',
        `/api/companies/${encodeURIComponent(companyId)}/dimension-policies/${encodeURIComponent(policyId)}`,
      ),
    getSsoConfig: async (companyId) => {
      const res = await request<unknown>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/sso`,
      );
      if (res === null) return null;
      return SsoProviderRecordSchema.parse(res);
    },
    upsertSsoConfig: async (companyId, body) =>
      SsoProviderRecordSchema.parse(
        await request<unknown>(
          'PUT',
          `/api/companies/${encodeURIComponent(companyId)}/sso`,
          body,
        ),
      ),
    verifySsoAssertion: async (body) =>
      request<{ readonly success: boolean; readonly verifiedEmail: string }>(
        'POST',
        '/api/auth/sso/verify',
        body,
      ),
    listSoxRules: async (companyId) =>
      z.array(ApprovalMatrixRuleSchema).parse(
        await request<unknown>('GET', `/api/companies/${encodeURIComponent(companyId)}/sox/rules`),
      ),
    createSoxRule: async (companyId, body) =>
      ApprovalMatrixRuleSchema.parse(
        await request<unknown>('POST', `/api/companies/${encodeURIComponent(companyId)}/sox/rules`, body),
      ),
    getWorkspaceSyncStatus: async (companyId, query) => {
      const params = new URLSearchParams();
      if (query) {
        for (const [k, v] of Object.entries(query)) {
          if (v) params.set(k, v);
        }
      }
      const suffix = params.toString().length > 0 ? `?${params.toString()}` : '';
      return request<unknown>('GET', `/api/companies/${encodeURIComponent(companyId)}/workspace-sync/status${suffix}`);
    },
    pushWorkspaceSync: async (companyId, body) =>
      request<unknown>('POST', `/api/companies/${encodeURIComponent(companyId)}/workspace-sync/push`, body),
    pullWorkspaceSync: async (companyId) =>
      request<unknown>('POST', `/api/companies/${encodeURIComponent(companyId)}/workspace-sync/pull`),
    listWorkspaceBackups: async (companyId) =>
      request<unknown>('GET', `/api/companies/${encodeURIComponent(companyId)}/workspace-sync/backups`),
    createWorkspaceBackup: async (companyId, body) =>
      request<unknown>('POST', `/api/companies/${encodeURIComponent(companyId)}/workspace-sync/backups`, body),
    restoreWorkspaceBackup: async (companyId, body) =>
      request<unknown>('POST', `/api/companies/${encodeURIComponent(companyId)}/workspace-sync/backups/restore`, body),
    listAiChatThreads: async (companyId) =>
      request<unknown>('GET', `/api/ai/threads/${encodeURIComponent(companyId)}`),
    listControlAttestations: async (companyId) =>
      z.array(ControlAttestationSchema).parse(
        await request<unknown>('GET', `/api/companies/${encodeURIComponent(companyId)}/sox/attestations`),
      ),
    createControlAttestation: async (companyId, body) =>
      ControlAttestationSchema.parse(
        await request<unknown>('POST', `/api/companies/${encodeURIComponent(companyId)}/sox/attestations`, body),
      ),
    listDsrRequests: async (companyId) =>
      z.array(DsrRequestSchema).parse(
        await request<unknown>('GET', `/api/companies/${encodeURIComponent(companyId)}/dsr`),
      ),
    createDsrRequest: async (companyId, body) =>
      DsrRequestSchema.parse(
        await request<unknown>('POST', `/api/companies/${encodeURIComponent(companyId)}/dsr`, body),
      ),
    executeDsrRequest: async (companyId, requestId) =>
      DsrRequestSchema.parse(
        await request<unknown>('POST', `/api/companies/${encodeURIComponent(companyId)}/dsr/${encodeURIComponent(requestId)}/execute`),
      ),
    downloadDsrExport: async (companyId, requestId) =>
      DsrExportResponseSchema.parse(
        await request<unknown>('GET', `/api/companies/${encodeURIComponent(companyId)}/dsr/${encodeURIComponent(requestId)}/export`),
      ),
    listApiKeys: async (companyId) => {
      const raw = await request<{ readonly keys: unknown[] }>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/developer/keys`,
      );
      return z.array(ApiKeyRecordSchema).parse(raw.keys ?? []);
    },
    createApiKey: async (companyId, body) =>
      CreateApiKeyResponseSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/developer/keys`,
          body,
        ),
      ),
    revokeApiKey: async (companyId, keyId) =>
      request<{ readonly revoked: boolean }>(
        'DELETE',
        `/api/companies/${encodeURIComponent(companyId)}/developer/keys/${encodeURIComponent(keyId)}`,
      ),
    listWebhooks: async (companyId) => {
      const raw = await request<{ readonly subscriptions: unknown[] }>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/developer/webhooks`,
      );
      return z.array(WebhookSubscriptionRecordSchema).parse(raw.subscriptions ?? []);
    },
    createWebhook: async (companyId, body) =>
      WebhookSubscriptionRecordSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/developer/webhooks`,
          body,
        ),
      ),
    pingWebhook: async (companyId, webhookId) =>
      WebhookPingResponseSchema.parse(
        await request<unknown>(
          'POST',
          `/api/companies/${encodeURIComponent(companyId)}/developer/webhooks/${encodeURIComponent(webhookId)}/ping`,
        ),
      ),
    listFeatureFlags: async (companyId) => {
      const raw = await request<{ readonly flags: unknown }>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/developer/flags`,
      );
      return FeatureFlagsMapSchema.parse(raw.flags ?? {});
    },
    setFeatureFlag: async (companyId, body) =>
      request<{ readonly updated: boolean }>(
        'PUT',
        `/api/companies/${encodeURIComponent(companyId)}/developer/flags`,
        body,
      ),
    listBiExportManifests: async (companyId) => {
      const raw = await request<{ readonly manifests: unknown[] }>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/bi/manifests`,
      );
      return z.array(BiManifestSchema).parse(raw.manifests ?? []);
    },
    extractBudgetFromDocument: (body) =>
      request<BudgetExtractResponse>('POST', '/api/ai/extract-budget', body),
    evaluateCustomKpi: (companyId, body) =>
      request<CustomKpiEvaluateResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/kpis/custom/evaluate`,
        body,
      ),
    listCustomKpis: (companyId) =>
      request<CustomKpiListResponse>(
        'GET',
        `/api/companies/${encodeURIComponent(companyId)}/kpis/custom`,
      ),
    saveCustomKpi: (companyId, body) =>
      request<CustomKpiListResponse>(
        'POST',
        `/api/companies/${encodeURIComponent(companyId)}/kpis/custom`,
        body,
      ),
  };
}


export interface FinancialStatementsPayload {
  readonly companyId: string;
  readonly range: { readonly fromPeriodCode: string; readonly throughPeriodCode: string; readonly fiscalYear: number };
  readonly pnl: Readonly<Record<string, string>> & {
    readonly revenue: string;
    readonly cogs: string;
    readonly grossProfit: string;
    readonly opex: string;
    readonly ebitda: string;
    readonly depreciation: string;
    readonly ebit: string;
    readonly nonOperatingNet: string;
    readonly ebt: string;
    readonly tax: string;
    readonly netIncome: string;
  };
  readonly balanceSheet: Readonly<Record<string, string>> & {
    readonly totalAssets: string;
    readonly totalLiabilities: string;
    readonly totalEquity: string;
    readonly totalLiabilitiesAndEquity: string;
    readonly cashBalance: string;
    readonly isBalanced: boolean;
  };
  readonly cashFlow: Readonly<Record<string, string>> & {
    readonly netIncome: string;
    readonly nonCashAddbacks: string;
    readonly deltaWorkingCapitalCashImpact: string;
    readonly operatingCashFlow: string;
    readonly investingCashFlow: string;
    readonly freeCashFlow: string;
    readonly financingCashFlow: string;
    readonly beginningCash: string;
    readonly endingCash: string;
  };
  readonly retainedEarnings: {
    readonly opening: string;
    readonly netIncome: string;
    readonly distributions: string;
    readonly closingTotal: string;
    readonly rollForwardValid: boolean;
  };
  readonly articulation: {
    readonly valid: boolean;
    readonly checks: readonly { readonly id: string; readonly name: string; readonly passed: boolean; readonly detail: string }[];
  };
  readonly sources: readonly { readonly sourceFilename: string; readonly sourceHash: string }[];
}

/** Board-pack wire model (shared/boardPack.ts); every row value is an engine-issued string. */
export interface BoardPackRowPayload {
  readonly section: BoardPackSection;
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly detail: string | null;
}

export interface BoardPackReportPayload {
  readonly companyId: string;
  readonly companyName: string;
  readonly baseCurrency: string;
  readonly range: { readonly fromPeriodCode: string; readonly throughPeriodCode: string; readonly fiscalYear: number };
  readonly rows: readonly BoardPackRowPayload[];
  readonly articulation: {
    readonly valid: boolean;
    readonly checks: readonly {
      readonly id: string;
      readonly name: string;
      readonly passed: boolean;
      readonly delta: string;
      readonly detail: string;
    }[];
  };
  readonly sources: readonly TrialBalanceSourcePayload[];
  readonly hasPlan: boolean;
  readonly basis: string;
  readonly disclosure: string;
  readonly bva: BvaReportPayload;
}

/**
 * Import preview/commit contracts (shared/import.ts + server/app.ts `/api/import/preview`).
 * Money stays a canonical decimal string end to end (§5.2 E11).
 */
export interface ImportPreviewRequest {
  readonly csvText: string;
}

export interface ImportPreviewRow {
  readonly rowNo: number;
  readonly entryRef: string;
  readonly postingDate: string;
  readonly accountCode: string;
  readonly description: string;
  readonly debit: string;
  readonly credit: string;
}

export interface QuarantineReason {
  readonly rowNo: number;
  readonly reason: string;
}

export interface ImportPreviewPayload {
  readonly companyId: string;
  readonly rowsIn: number;
  readonly importedCount: number;
  readonly quarantinedCount: number;
  readonly duplicatesDetected: number;
  readonly entryCount: number;
  readonly totalDebits: string;
  readonly totalCredits: string;
  readonly imported: readonly ImportPreviewRow[];
  readonly quarantined: readonly QuarantineReason[];
  readonly periodAdvisories?: readonly PeriodWriteAdvisory[];
}

export interface ImportCommitRequest {
  readonly kind: 'actuals' | 'budget';
  readonly sourceFilename: string;
  readonly csvText: string;
  readonly dqPolicy?: Partial<DqRulePolicy>;
}

export interface ImportCommitPayload {
  readonly batchId: string;
  readonly replacedBatchId: string | null;
  readonly rowsIn: number;
  readonly importedCount: number;
  readonly quarantinedCount: number;
  readonly duplicatesDetected: number;
  readonly totalDebits: string;
  readonly totalCredits: string;
  readonly entryCount: number;
  readonly sourceHash: string;
  readonly quarantined: readonly QuarantineReason[];
  readonly periodAdvisories?: readonly PeriodWriteAdvisory[];
  readonly lineageNodeCount?: number;
  readonly dqFindingsCount?: number;
}

/** Trial-balance read model (shared/reports.ts `TrialBalanceReportSchema`). */
export interface TrialBalanceRowPayload {
  readonly accountId: string;
  readonly code: string;
  readonly name: string;
  readonly type: string;
  readonly normalSide: string;
  readonly statementLineKey: string;
  readonly totalDebit: string;
  readonly totalCredit: string;
  readonly naturalActivity: string;
  readonly sheetContribution: string;
}

export interface TrialBalanceSourcePayload {
  readonly batchId: string;
  readonly sourceFilename: string;
  readonly sourceHash: string;
  readonly importedAt: string;
}

export interface TrialBalancePayload {
  readonly companyId: string;
  readonly throughPeriodCode: string | null;
  readonly rows: readonly TrialBalanceRowPayload[];
  readonly totalDebit: string;
  readonly totalCredit: string;
  readonly isBalanced: boolean;
  readonly unbalancedEntryIds: readonly string[];
  readonly sources: readonly TrialBalanceSourcePayload[];
}

/** Drill-to-source read model (shared/reports.ts `AccountDrilldownSchema`). */
export interface AccountDrillRowPayload {
  readonly entryId: string;
  readonly entryDate: string;
  readonly sourceRef: string | null;
  readonly periodCode: string;
  readonly debit: string;
  readonly credit: string;
  readonly batchId: string;
  readonly sourceFilename: string;
  readonly sourceHash: string;
  readonly rowNo: number;
  readonly rawCells: readonly string[];
}

export interface AccountDrilldownPayload {
  readonly companyId: string;
  readonly accountCode: string;
  readonly accountName: string;
  readonly throughPeriodCode: string | null;
  readonly rows: readonly AccountDrillRowPayload[];
  readonly totalDebit: string;
  readonly totalCredit: string;
  readonly naturalActivity: string;
}

/** Chart-of-accounts contracts (shared/chart.ts) — the target side of every import mapping. */
export interface ChartAccountPayload {
  readonly code: string;
  readonly name: string;
  readonly type: string;
  readonly normalSide: string;
  readonly isContra: boolean;
  readonly isPostable: boolean;
  readonly statementLineKey: string;
  readonly parentCode: string | null;
  readonly active: boolean;
  readonly version: number;
}

export interface ChartOfAccountsPayload {
  readonly companyId: string;
  readonly accounts: readonly ChartAccountPayload[];
}

export interface ChartImportPayload {
  readonly companyId: string;
  readonly rowCount: number;
  readonly inserted: number;
  readonly updated: number;
  readonly accounts: readonly ChartAccountPayload[];
}

/** Versioned CoA mapping contracts (SPEC §3.6f) — codes stay strings, targets stay real chart rows. */
export type CoaMappingQuarantineReason =
  | 'MANUAL_QUARANTINE'
  | 'NO_TARGET_ACCOUNT'
  | 'AMBIGUOUS_TARGET';

export interface CoaMappingEntryPayload {
  readonly sourceSystem: 'csv';
  readonly sourceCode: string;
  readonly accountCode: string | null;
  readonly accountName: string | null;
  readonly mappingVersion: number;
  readonly effectiveFrom: string;
  readonly status: 'mapped' | 'quarantined' | 'unmapped';
  readonly quarantineReason: CoaMappingQuarantineReason | null;
  readonly targetConflict: boolean;
  readonly rowCount: number;
  readonly sampleValues: readonly string[];
}

export interface CoaMappingReportPayload {
  readonly companyId: string;
  readonly sourceSystem: 'csv';
  readonly effectiveFrom: string;
  readonly mappings: readonly CoaMappingEntryPayload[];
  readonly availableAccounts: readonly { readonly code: string; readonly name: string }[];
  readonly mappedCount: number;
  readonly quarantinedCount: number;
  readonly unmappedCount: number;
  readonly conflictCount: number;
}

export interface CoaMappingEditPayload {
  readonly sourceCode: string;
  readonly status: 'mapped' | 'quarantined';
  readonly accountCode: string | null;
  readonly quarantineReason: CoaMappingQuarantineReason | null;
}

export interface CoaMappingCommitRequestPayload {
  readonly entries: readonly CoaMappingEditPayload[];
}

export interface CoaMappingCommitPayload {
  readonly companyId: string;
  readonly effectiveFrom: string;
  readonly written: number;
  readonly unchanged: number;
  readonly report: CoaMappingReportPayload;
}

/** Budget (plan) contracts (shared/budget.ts) — plan rows never reach the GL. */
export interface BudgetLinePayload {
  readonly accountCode: string;
  readonly accountName: string;
  readonly accountType: string;
  readonly periodCode: string;
  readonly periodNo: number;
  readonly amount: string;
}

export interface BudgetAccountTotalPayload {
  readonly accountCode: string;
  readonly accountName: string;
  readonly accountType: string;
  readonly normalSide: string;
  readonly amount: string;
}

export interface BudgetReportPayload {
  readonly companyId: string;
  readonly fiscalYear: number;
  readonly scenarioId: string | null;
  readonly scenarioName: string | null;
  readonly planVersionId: string | null;
  readonly versionNo: number | null;
  readonly lineCount: number;
  readonly totalAmount: string;
  readonly lines: readonly BudgetLinePayload[];
  readonly accounts: readonly BudgetAccountTotalPayload[];
}

export interface BudgetImportPayload extends BudgetReportPayload {
  readonly rowCount: number;
}

/** Budget-vs-Actual contracts (shared/bva.ts) — plan null means "not planned", never zero. */
export interface BvaRowPayload {
  readonly accountCode: string;
  readonly accountName: string;
  readonly accountType: string;
  readonly actual: string | null;
  readonly plan: string | null;
  readonly varianceAmount: string | null;
  readonly variancePctKind: 'computed' | 'zero' | 'nm' | 'null';
  readonly variancePctFormatted: string | null;
  readonly favorability: 'favorable' | 'unfavorable' | 'neutral' | 'na';
}

export interface BvaReportPayload {
  readonly companyId: string;
  readonly fiscalYear: number;
  readonly throughPeriodCode: string;
  readonly scenarioId: string | null;
  readonly scenarioName: string | null;
  readonly planVersionId: string | null;
  readonly versionNo: number | null;
  readonly hasPlan: boolean;
  readonly rows: readonly BvaRowPayload[];
  readonly totals: {
    readonly actual: string;
    readonly plan: string;
    readonly unplannedActual: string;
    readonly varianceAmount: string;
    readonly plannedRows: number;
    readonly unplannedRows: number;
    readonly favorable: number;
    readonly unfavorable: number;
    readonly neutral: number;
    readonly na: number;
  };
  readonly byType: readonly {
    readonly accountType: string;
    readonly actual: string;
    readonly plan: string;
    readonly varianceAmount: string;
  }[];
}
