import { z } from 'zod';
import {
  EvaluatedKpiSchema,
  SaasCohortPeriodSummarySchema,
  SaasMetricsSummarySchema,
  type SaasCohortPeriodSummary,
  type SaasMetricsSummary,
} from './dashboards.js';

export {
  SaasCohortPeriodSummarySchema,
  SaasMetricsSummarySchema,
  type SaasCohortPeriodSummary,
  type SaasMetricsSummary,
};

const DecimalStringSchema = z
  .string()
  .regex(/^[+-]?\d+(?:\.\d+)?$/, 'Expected canonical decimal string');

const CohortMonthSchema = z.string().regex(/^\d{4}-\d{2}$/, 'Cohort month must follow YYYY-MM');
const PeriodCodeSchema = z.string().regex(/^P\d{2}$/, 'Period code must follow P01..P13 format');

export const SaasCohortFactInputSchema = z.object({
  id: z.string().min(1).optional(),
  cohortMonth: CohortMonthSchema,
  periodCode: PeriodCodeSchema,
  startingArr: DecimalStringSchema,
  expansionArr: DecimalStringSchema,
  contractionArr: DecimalStringSchema,
  churnArr: DecimalStringSchema,
  endingArr: DecimalStringSchema.optional(),
  startingLogos: z.number().int().nonnegative(),
  newLogos: z.number().int().nonnegative(),
  churnedLogos: z.number().int().nonnegative(),
});
export type SaasCohortFactInput = z.infer<typeof SaasCohortFactInputSchema>;

export const SaasFinancialContextSchema = z.object({
  smExpense: DecimalStringSchema,
  priorQuarterSmSpend: DecimalStringSchema,
  priorArr: DecimalStringSchema.optional(),
  grossMarginPct: DecimalStringSchema,
  fcfMarginPct: DecimalStringSchema.nullable().default(null),
});
export type SaasFinancialContext = z.infer<typeof SaasFinancialContextSchema>;

export const SaveSaasCohortsRequestSchema = z.object({
  cohorts: z.array(SaasCohortFactInputSchema),
});
export type SaveSaasCohortsRequest = z.infer<typeof SaveSaasCohortsRequestSchema>;

export const SaasWorkspaceResponseSchema = z.object({
  companyId: z.string().uuid(),
  baseCurrency: z.string().length(3),
  currencyScale: z.union([z.literal(0), z.literal(2), z.literal(3)]),
  fiscalYear: z.number().int(),
  actorRole: z.enum(['owner', 'editor', 'reviewer', 'viewer']),
  cohorts: z.array(SaasCohortFactInputSchema.extend({ endingArr: DecimalStringSchema })),
  financialContext: SaasFinancialContextSchema,
  summary: SaasMetricsSummarySchema,
  evaluatedKpis: z.array(EvaluatedKpiSchema),
});
export type SaasWorkspaceResponse = z.infer<typeof SaasWorkspaceResponseSchema>;
