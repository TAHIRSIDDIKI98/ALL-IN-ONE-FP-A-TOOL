import { z } from 'zod';

const DecimalStringSchema = z
  .string()
  .regex(/^[+-]?\d+(?:\.\d+)?$/, 'Expected canonical decimal string');

const PeriodCodeSchema = z.string().regex(/^P\d{2}$/, 'Period code must follow P01..P13 format');

export const CommissionTierInputSchema = z.object({
  id: z.string().min(1).optional(),
  tierCode: z.string().min(1).max(40),
  minAttainmentPct: DecimalStringSchema,
  maxAttainmentPct: DecimalStringSchema.nullable().default(null),
  commissionRate: DecimalStringSchema,
});

export type CommissionTierInput = z.infer<typeof CommissionTierInputSchema>;

export const SalesQuotaInputSchema = z.object({
  id: z.string().min(1).optional(),
  companyId: z.string().min(1).optional(),
  repCode: z.string().min(1).max(64),
  repName: z.string().min(1).max(160),
  segment: z.string().min(1).max(80).default('Enterprise'),
  entityCode: z.string().min(1).max(40).default('HQ'),
  startPeriodCode: PeriodCodeSchema,
  rampMonths: z.number().int().min(0).max(60),
  monthlyQuota: DecimalStringSchema,
  attainmentRatio: DecimalStringSchema.default('1.0000'),
  bookingsByPeriod: z.record(PeriodCodeSchema, DecimalStringSchema).default({}),
  revenueAccountCode: z.string().min(1).max(32).default('4000'),
  commissionAccountCode: z.string().min(1).max(32).default('6300'),
});

export type SalesQuotaInput = z.infer<typeof SalesQuotaInputSchema>;

export const RepPeriodProjectionSchema = z.object({
  repCode: z.string(),
  repName: z.string(),
  periodCode: PeriodCodeSchema,
  rampFactor: DecimalStringSchema,
  effectiveQuota: DecimalStringSchema,
  projectedBookings: DecimalStringSchema,
  attainmentPct: DecimalStringSchema.nullable(),
  attainmentDisplay: z.string(),
  commissionAccrual: DecimalStringSchema,
});

export type RepPeriodProjection = z.infer<typeof RepPeriodProjectionSchema>;

export const SalesPlanComputationSchema = z.object({
  periods: z.array(PeriodCodeSchema),
  currencyScale: z.union([z.literal(0), z.literal(2), z.literal(3)]),
  totalEffectiveQuota: DecimalStringSchema,
  totalProjectedBookings: DecimalStringSchema,
  totalCommissionAccrual: DecimalStringSchema,
  blendedAttainmentPct: DecimalStringSchema.nullable(),
  blendedAttainmentDisplay: z.string(),
  totalsByPeriod: z.record(
    z.string(),
    z.object({
      effectiveQuota: DecimalStringSchema,
      projectedBookings: DecimalStringSchema,
      commissionAccrual: DecimalStringSchema,
    }),
  ),
  rows: z.array(RepPeriodProjectionSchema),
});

export type SalesPlanComputation = z.infer<typeof SalesPlanComputationSchema>;

export const SaveSalesQuotasRequestSchema = z.object({
  quotas: z.array(SalesQuotaInputSchema),
});
export type SaveSalesQuotasRequest = z.infer<typeof SaveSalesQuotasRequestSchema>;

export const SaveCommissionTiersRequestSchema = z.object({
  tiers: z.array(CommissionTierInputSchema).min(1),
});
export type SaveCommissionTiersRequest = z.infer<typeof SaveCommissionTiersRequestSchema>;

export const SalesCommitRequestSchema = z.object({
  scenarioName: z.string().min(1).max(120),
  scenarioKind: z.enum(['budget', 'forecast']).default('forecast'),
  fiscalYear: z.number().int().min(2000).max(2100).optional(),
  currencyDecimals: z.union([z.literal(0), z.literal(2), z.literal(3)]).default(2),
});
export type SalesCommitRequest = z.infer<typeof SalesCommitRequestSchema>;

export const SalesCommitResponseSchema = z.object({
  scenarioId: z.string().uuid(),
  scenarioName: z.string(),
  planVersionId: z.string().uuid(),
  versionNo: z.number().int().positive(),
  driversCount: z.number().int().nonnegative(),
  lineCount: z.number().int().nonnegative(),
  totalBookingsCommitted: DecimalStringSchema,
  totalCommissionsCommitted: DecimalStringSchema,
});
export type SalesCommitResponse = z.infer<typeof SalesCommitResponseSchema>;

export const SalesWorkspaceResponseSchema = z.object({
  companyId: z.string().uuid(),
  baseCurrency: z.string().length(3),
  currencyScale: z.union([z.literal(0), z.literal(2), z.literal(3)]),
  fiscalYear: z.number().int(),
  actorRole: z.enum(['owner', 'editor', 'reviewer', 'viewer']),
  periods: z.array(PeriodCodeSchema),
  quotas: z.array(SalesQuotaInputSchema),
  tiers: z.array(CommissionTierInputSchema),
  availableAccounts: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      statementLineKey: z.string(),
    }),
  ),
  computation: SalesPlanComputationSchema.nullable(),
});
export type SalesWorkspaceResponse = z.infer<typeof SalesWorkspaceResponseSchema>;
