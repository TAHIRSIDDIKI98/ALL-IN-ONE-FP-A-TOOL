import { z } from 'zod';

const DecimalStringSchema = z
  .string()
  .regex(/^[+-]?\d+(?:\.\d+)?$/, 'Expected canonical decimal string');

export const LrpHorizonYearsSchema = z.union([z.literal(3), z.literal(4), z.literal(5)]);
export type LrpHorizonYears = z.infer<typeof LrpHorizonYearsSchema>;

export const LrpStatusSchema = z.enum(['draft', 'approved', 'locked']);
export type LrpStatus = z.infer<typeof LrpStatusSchema>;

export const LrpOpeningBalanceSheetSchema = z.object({
  baseFiscalYear: z.number().int().min(1900).max(2200),
  baseRevenue: DecimalStringSchema,
  cash: DecimalStringSchema,
  workingCapital: DecimalStringSchema,
  grossPpe: DecimalStringSchema,
  accumDepr: DecimalStringSchema,
  debt: DecimalStringSchema,
  commonStock: DecimalStringSchema,
  retainedEarnings: DecimalStringSchema,
});
export type LrpOpeningBalanceSheet = z.infer<typeof LrpOpeningBalanceSheetSchema>;

export const LrpYearAssumptionInputSchema = z.object({
  fiscalYear: z.number().int().min(1900).max(2200),
  revenueGrowthRate: DecimalStringSchema,
  cogsPctRevenue: DecimalStringSchema,
  opexPctRevenue: DecimalStringSchema,
  depreciationPctGrossPpe: DecimalStringSchema,
  interestRate: DecimalStringSchema,
  taxRate: DecimalStringSchema,
  workingCapitalPctRevenue: DecimalStringSchema,
  capexPctRevenue: DecimalStringSchema,
  netDebtIssuance: DecimalStringSchema,
  equityIssuance: DecimalStringSchema.default('0.00'),
  dividends: DecimalStringSchema.default('0.00'),
});
export type LrpYearAssumptionInput = z.infer<typeof LrpYearAssumptionInputSchema>;

export const LrpProjectedYearSchema = z.object({
  fiscalYear: z.number().int(),
  revenue: DecimalStringSchema,
  cogs: DecimalStringSchema,
  grossProfit: DecimalStringSchema,
  opex: DecimalStringSchema,
  ebitda: DecimalStringSchema,
  depreciation: DecimalStringSchema,
  ebit: DecimalStringSchema,
  interestExpense: DecimalStringSchema,
  ebt: DecimalStringSchema,
  taxExpense: DecimalStringSchema,
  netIncome: DecimalStringSchema,
  operatingCashFlow: DecimalStringSchema,
  investingCashFlow: DecimalStringSchema,
  financingCashFlow: DecimalStringSchema,
  netChangeInCash: DecimalStringSchema,
  freeCashFlow: DecimalStringSchema,
  openingCash: DecimalStringSchema,
  endingCash: DecimalStringSchema,
  workingCapital: DecimalStringSchema,
  grossPpe: DecimalStringSchema,
  accumDepr: DecimalStringSchema,
  netPpe: DecimalStringSchema,
  totalAssets: DecimalStringSchema,
  debt: DecimalStringSchema,
  totalLiabilities: DecimalStringSchema,
  commonStock: DecimalStringSchema,
  retainedEarnings: DecimalStringSchema,
  totalEquity: DecimalStringSchema,
  imbalance: DecimalStringSchema,
  articulationValid: z.boolean(),
});
export type LrpProjectedYear = z.infer<typeof LrpProjectedYearSchema>;

export const LrpMdaBridgeStepSchema = z.object({
  stepKey: z.string().min(1),
  fiscalYear: z.number().int(),
  label: z.string().min(1),
  deltaAmount: DecimalStringSchema,
  endingValue: DecimalStringSchema,
  citationToken: z.string().min(1),
  sentence: z.string().min(1),
});
export type LrpMdaBridgeStep = z.infer<typeof LrpMdaBridgeStepSchema>;

export const LrpPlanEvaluationSchema = z.object({
  planName: z.string().min(1),
  horizonYears: LrpHorizonYearsSchema,
  currencyScale: z.union([z.literal(0), z.literal(2), z.literal(3)]),
  allYearsArticulate: z.boolean(),
  totalCumulativeRevenue: DecimalStringSchema,
  totalCumulativeEbitda: DecimalStringSchema,
  totalCumulativeFreeCashFlow: DecimalStringSchema,
  terminalEndingCash: DecimalStringSchema,
  terminalNetPpe: DecimalStringSchema,
  terminalRetainedEarnings: DecimalStringSchema,
  revenueCagrPct: DecimalStringSchema.nullable(),
  revenueCagrDisplay: z.string().min(1),
  years: z.array(LrpProjectedYearSchema),
  mdaBridge: z.array(LrpMdaBridgeStepSchema),
});
export type LrpPlanEvaluation = z.infer<typeof LrpPlanEvaluationSchema>;

export const SaveLrpRequestSchema = z.object({
  planName: z.string().trim().min(1, 'Plan name is required').max(100),
  horizonYears: LrpHorizonYearsSchema,
  openingBalanceSheet: LrpOpeningBalanceSheetSchema,
  assumptions: z.array(LrpYearAssumptionInputSchema).min(3).max(5),
});
export type SaveLrpRequest = z.infer<typeof SaveLrpRequestSchema>;

export const ApproveLrpRequestSchema = z.object({
  targetStatus: z.enum(['approved', 'locked']),
  note: z.string().trim().max(500).optional(),
});
export type ApproveLrpRequest = z.infer<typeof ApproveLrpRequestSchema>;

export const LrpStoredPlanSummarySchema = z.object({
  id: z.string().uuid(),
  planName: z.string().min(1),
  horizonYears: LrpHorizonYearsSchema,
  status: LrpStatusSchema,
  openingBalanceSheet: LrpOpeningBalanceSheetSchema,
  assumptions: z.array(LrpYearAssumptionInputSchema),
  approvedBy: z.string().uuid().nullable(),
  approvedAt: z.string().nullable(),
  updatedAt: z.string(),
  evaluation: LrpPlanEvaluationSchema,
});
export type LrpStoredPlanSummary = z.infer<typeof LrpStoredPlanSummarySchema>;

export const LrpWorkspaceResponseSchema = z.object({
  companyId: z.string().uuid(),
  baseCurrency: z.string().length(3),
  currencyScale: z.union([z.literal(0), z.literal(2), z.literal(3)]),
  actorRole: z.enum(['owner', 'editor', 'reviewer', 'viewer']),
  activePlan: LrpStoredPlanSummarySchema.nullable(),
  defaultOpeningBalanceSheet: LrpOpeningBalanceSheetSchema,
});
export type LrpWorkspaceResponse = z.infer<typeof LrpWorkspaceResponseSchema>;
