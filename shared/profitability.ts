import { z } from 'zod';

const DecimalStringSchema = z
  .string()
  .regex(/^[+-]?\d+(?:\.\d+)?$/, 'Expected canonical decimal string');

export const DimensionTypeSchema = z.enum(['project', 'customer', 'product']);
export type DimensionType = z.infer<typeof DimensionTypeSchema>;

export const AllocationMethodSchema = z.enum([
  'revenue_share',
  'headcount_share',
  'equal_weight',
  'fixed_pct',
]);
export type AllocationMethod = z.infer<typeof AllocationMethodSchema>;

export const DimensionSliceInputSchema = z.object({
  dimensionValue: z.string().trim().min(1, 'Dimension value is required'),
  revenue: DecimalStringSchema,
  directCost: DecimalStringSchema,
  headcountWeight: DecimalStringSchema.optional(),
  fixedPctWeight: DecimalStringSchema.optional(),
});
export type DimensionSliceInput = z.infer<typeof DimensionSliceInputSchema>;

export const DimensionAllocationRuleInputSchema = z.object({
  id: z.string().min(1).optional(),
  ruleKey: z
    .string()
    .trim()
    .min(1, 'Rule key is required')
    .max(64, 'Rule key cannot exceed 64 characters'),
  dimensionType: DimensionTypeSchema,
  sourceAccountPattern: z
    .string()
    .trim()
    .min(1, 'Source account pattern is required')
    .max(64),
  allocationMethod: AllocationMethodSchema,
  poolAmountOverride: DecimalStringSchema.nullable().optional(),
  active: z.boolean().default(true),
});
export type DimensionAllocationRuleInput = z.infer<typeof DimensionAllocationRuleInputSchema>;

export const DimensionProfitabilityRowSchema = z.object({
  dimensionValue: z.string().min(1),
  revenue: DecimalStringSchema,
  directCost: DecimalStringSchema,
  grossContribution: DecimalStringSchema,
  grossMarginPct: DecimalStringSchema.nullable(),
  grossMarginDisplay: z.string().min(1),
  allocatedOverhead: DecimalStringSchema,
  allocatedByRule: z.record(z.string(), DecimalStringSchema),
  netContribution: DecimalStringSchema,
  netMarginPct: DecimalStringSchema.nullable(),
  netMarginDisplay: z.string().min(1),
  rank: z.number().int().positive(),
});
export type DimensionProfitabilityRow = z.infer<typeof DimensionProfitabilityRowSchema>;

export const ProfitabilityPoolTieOutSchema = z.object({
  ruleKey: z.string().min(1),
  sourceAccountPattern: z.string().min(1),
  allocationMethod: AllocationMethodSchema,
  poolAmount: DecimalStringSchema,
  allocatedTotal: DecimalStringSchema,
  tieOutDelta: DecimalStringSchema,
  tieOutValid: z.boolean(),
});
export type ProfitabilityPoolTieOut = z.infer<typeof ProfitabilityPoolTieOutSchema>;

export const ProfitabilityReportSchema = z.object({
  dimensionType: DimensionTypeSchema,
  currencyScale: z.union([z.literal(0), z.literal(2), z.literal(3)]),
  totalRevenue: DecimalStringSchema,
  totalDirectCost: DecimalStringSchema,
  totalGrossContribution: DecimalStringSchema,
  totalPoolAmount: DecimalStringSchema,
  totalAllocatedOverhead: DecimalStringSchema,
  totalNetContribution: DecimalStringSchema,
  allocationTieOutDelta: DecimalStringSchema,
  tieOutValid: z.boolean(),
  glOverheadPoolTotal: DecimalStringSchema.nullable(),
  unallocatedGlOverhead: DecimalStringSchema.nullable(),
  poolBreakdowns: z.array(ProfitabilityPoolTieOutSchema),
  rows: z.array(DimensionProfitabilityRowSchema),
});
export type ProfitabilityReport = z.infer<typeof ProfitabilityReportSchema>;

export const SaveProfitabilityRulesRequestSchema = z.object({
  rules: z.array(DimensionAllocationRuleInputSchema),
});
export type SaveProfitabilityRulesRequest = z.infer<typeof SaveProfitabilityRulesRequestSchema>;

export const EvaluateProfitabilityRequestSchema = z.object({
  fiscalYear: z.number().int().min(1900).max(2200).optional(),
  throughPeriodCode: z.string().regex(/^P\d{2}$/).optional(),
  dimensionType: DimensionTypeSchema,
  slices: z.array(DimensionSliceInputSchema),
  rulesOverride: z.array(DimensionAllocationRuleInputSchema).optional(),
});
export type EvaluateProfitabilityRequest = z.infer<typeof EvaluateProfitabilityRequestSchema>;

export const ProfitabilityOverheadAccountSchema = z.object({
  code: z.string().min(1),
  name: z.string().min(1),
  statementLineKey: z.string().min(1),
  balance: DecimalStringSchema,
});
export type ProfitabilityOverheadAccount = z.infer<typeof ProfitabilityOverheadAccountSchema>;

export const ProfitabilityWorkspaceResponseSchema = z.object({
  companyId: z.string().uuid(),
  baseCurrency: z.string().length(3),
  currencyScale: z.union([z.literal(0), z.literal(2), z.literal(3)]),
  fiscalYear: z.number().int(),
  throughPeriodCode: z.string(),
  actorRole: z.enum(['owner', 'editor', 'reviewer', 'viewer']),
  rules: z.array(DimensionAllocationRuleInputSchema),
  availableOverheadAccounts: z.array(ProfitabilityOverheadAccountSchema),
  totalGlOverheadPool: DecimalStringSchema,
});
export type ProfitabilityWorkspaceResponse = z.infer<typeof ProfitabilityWorkspaceResponseSchema>;
