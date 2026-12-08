import { z } from 'zod';
import {
  ArticulationCheckSchema,
  StatementPeriodRangeSchema,
  TrialBalanceSourceSchema,
} from './reports.js';

/**
 * M2 Dashboards v1 & KPI Library wire contracts (MASTER_PROMPT §11.5: RPT1, RPT2, RPT4).
 *
 * All evaluated KPI figures cross the wire as canonical decimal strings (or null for `nm` /
 * `not_planned`), accompanied by formatted display values issued verbatim by /core/metrics.
 */

export const MetricCategorySchema = z.enum([
  'profitability',
  'cash',
  'balance_sheet',
  'plan',
  'saas',
]);
export type MetricCategoryDto = z.infer<typeof MetricCategorySchema>;

export const MetricUnitSchema = z.enum(['currency', 'percent', 'ratio']);
export const MetricFormatSchema = z.enum(['currency', 'percent', 'multiple']);
export const MetricBasisSchema = z.enum(['ytd', 'point_in_time']);
export const MetricStatusSchema = z.enum(['computed', 'nm', 'not_planned']);

export const EvaluatedKpiSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  category: MetricCategorySchema,
  formula: z.string().min(1),
  sourceKeys: z.array(z.string().min(1)),
  boardPackKey: z.string().min(1).nullable(),
  unit: MetricUnitSchema,
  format: MetricFormatSchema,
  basis: MetricBasisSchema,
  phase: z.enum(['M2', 'M3']),
  value: z.string().nullable(),
  formattedValue: z.string().min(1),
  status: MetricStatusSchema,
});
export type EvaluatedKpiDto = z.infer<typeof EvaluatedKpiSchema>;

export const DashboardTrendPointSchema = z.object({
  periodCode: z.string().min(1),
  periodNo: z.number().int().min(1),
  fiscalYear: z.number().int(),
  revenue: z.string(),
  ebitda: z.string(),
  netIncome: z.string(),
  operatingCashFlow: z.string(),
  endingCash: z.string(),
  revenueBarPct: z.number().int().min(0).max(100),
  ebitdaBarPct: z.number().int().min(0).max(100),
  cashBarPct: z.number().int().min(0).max(100),
  ebitdaPositive: z.boolean(),
  cashPositive: z.boolean(),
});
export type DashboardTrendPointDto = z.infer<typeof DashboardTrendPointSchema>;

export const DashboardReportTemplateIdSchema = z.enum([
  'executive_summary',
  'cash_and_runway',
  'plan_performance',
]);
export type DashboardReportTemplateId = z.infer<typeof DashboardReportTemplateIdSchema>;

export const DashboardReportBlockSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['metric', 'statement_line']),
  title: z.string().min(1),
  citationKey: z.string().min(1),
  unit: MetricUnitSchema,
  value: z.string().nullable(),
  formattedValue: z.string().min(1),
  status: MetricStatusSchema,
  cited: z.boolean(),
});
export type DashboardReportBlockDto = z.infer<typeof DashboardReportBlockSchema>;

export const DashboardReportBuilderSchema = z.object({
  templateId: DashboardReportTemplateIdSchema,
  templateLabel: z.string().min(1),
  blockCount: z.number().int().nonnegative(),
  citedBlockCount: z.number().int().nonnegative(),
  unlinkedBlockCount: z.number().int().nonnegative(),
  citationCoveragePct: z.string().min(1),
  blocks: z.array(DashboardReportBlockSchema),
});
export type DashboardReportBuilderDto = z.infer<typeof DashboardReportBuilderSchema>;

export const SaasCohortPeriodSummarySchema = z.object({
  periodCode: z.string().regex(/^P\d{2}$/, 'Period code must follow P01..P13 format'),
  startingArr: z.string(),
  expansionArr: z.string(),
  contractionArr: z.string(),
  churnArr: z.string(),
  endingArr: z.string(),
  retainedEndingArr: z.string(),
  startingLogos: z.number().int().nonnegative(),
  newLogos: z.number().int().nonnegative(),
  churnedLogos: z.number().int().nonnegative(),
  endingLogos: z.number().int().nonnegative(),
});
export type SaasCohortPeriodSummary = z.infer<typeof SaasCohortPeriodSummarySchema>;

export const SaasMetricsSummarySchema = z.object({
  hasData: z.boolean(),
  currencyScale: z.union([z.literal(0), z.literal(2), z.literal(3)]),
  latestPeriodCode: z.string().nullable(),
  totalEndingArr: z.string(),
  netNewArr: z.string(),
  nrrPct: z.string().nullable(),
  grrPct: z.string().nullable(),
  logoChurnPct: z.string().nullable(),
  cac: z.string().nullable(),
  ltv: z.string().nullable(),
  ltvToCac: z.string().nullable(),
  magicNumber: z.string().nullable(),
  ruleOf40: z.string().nullable(),
  periods: z.array(SaasCohortPeriodSummarySchema),
});
export type SaasMetricsSummary = z.infer<typeof SaasMetricsSummarySchema>;

export const DashboardSummaryResponseSchema = z.object({
  companyId: z.string().uuid(),
  companyName: z.string().min(1),
  baseCurrency: z.string().length(3),
  currencyScale: z.union([z.literal(0), z.literal(2), z.literal(3)]),
  range: StatementPeriodRangeSchema,
  hasActuals: z.boolean(),
  hasPlan: z.boolean(),
  scenarioName: z.string().nullable(),
  versionNo: z.number().int().nullable(),
  articulation: z.object({
    valid: z.boolean(),
    checks: z.array(ArticulationCheckSchema),
  }),
  kpis: z.array(EvaluatedKpiSchema),
  trend: z.array(DashboardTrendPointSchema),
  reportBuilder: DashboardReportBuilderSchema,
  sources: z.array(TrialBalanceSourceSchema),
  saasSummary: SaasMetricsSummarySchema.optional(),
});
export type DashboardSummaryResponse = z.infer<typeof DashboardSummaryResponseSchema>;

export const CustomKpiDefinitionSchema = z.object({
  id: z.string().min(1),
  key: z.string().min(1),
  label: z.string().min(1).max(120),
  formula: z.string().min(1).max(500),
  unit: MetricUnitSchema.default('percent'),
  scale: z.union([z.literal(0), z.literal(2), z.literal(3)]).default(2),
  lastValue: z.string().nullable(),
  note: z.string().nullable().optional(),
  updatedAt: z.string().optional(),
});
export type CustomKpiDefinitionDto = z.infer<typeof CustomKpiDefinitionSchema>;

export const CustomKpiEvaluateRequestSchema = z.object({
  formula: z.string().min(1).max(500),
  variables: z.record(z.string().min(1), z.string().regex(/^[+-]?\d+(?:\.\d+)?$/)).default({}),
  scale: z.union([z.literal(0), z.literal(2), z.literal(3)]).default(2),
});
export type CustomKpiEvaluateRequest = z.infer<typeof CustomKpiEvaluateRequestSchema>;

export const CustomKpiEvaluateResponseSchema = z.object({
  ok: z.literal(true),
  value: z.string().nullable(),
  note: z.string().nullable(),
  formula: z.string(),
  scale: z.union([z.literal(0), z.literal(2), z.literal(3)]),
});
export type CustomKpiEvaluateResponse = z.infer<typeof CustomKpiEvaluateResponseSchema>;

export const CustomKpiSaveRequestSchema = z.object({
  id: z.string().min(1).optional(),
  key: z.string().min(1).max(80),
  label: z.string().min(1).max(120),
  formula: z.string().min(1).max(500),
  unit: MetricUnitSchema.default('percent'),
  scale: z.union([z.literal(0), z.literal(2), z.literal(3)]).default(2),
  variables: z.record(z.string().min(1), z.string().regex(/^[+-]?\d+(?:\.\d+)?$/)).default({}),
});
export type CustomKpiSaveRequest = z.infer<typeof CustomKpiSaveRequestSchema>;

export const CustomKpiListResponseSchema = z.object({
  companyId: z.string().uuid(),
  kpis: z.array(CustomKpiDefinitionSchema),
});
export type CustomKpiListResponse = z.infer<typeof CustomKpiListResponseSchema>;

