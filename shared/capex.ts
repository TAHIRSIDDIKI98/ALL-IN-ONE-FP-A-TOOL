import { z } from 'zod';

const DecimalStringSchema = z.string().regex(/^[+-]?\d+(?:\.\d+)?$/, 'Expected canonical decimal string');

export const CapexMethodSchema = z.enum(['straight_line', 'double_declining']);
export type CapexMethod = z.infer<typeof CapexMethodSchema>;

export const AssetClassSchema = z.enum(['it_hardware', 'machinery', 'leasehold', 'software']);
export type AssetClass = z.infer<typeof AssetClassSchema>;

export const CapexAssetSchema = z.object({
  id: z.string().min(1),
  companyId: z.string().min(1),
  assetCode: z.string().min(1),
  description: z.string().min(1),
  assetClass: AssetClassSchema,
  entityCode: z.string().min(1),
  departmentCode: z.string().nullable().default(null),
  inServicePeriodCode: z.string().regex(/^P\d{2}$/),
  usefulLifeMonths: z.number().int().min(1).max(600),
  method: CapexMethodSchema,
  costGross: DecimalStringSchema,
  salvageValue: DecimalStringSchema,
  accumDeprOpening: DecimalStringSchema,
  disposalPeriodCode: z.string().regex(/^P\d{2}$/).nullable().default(null),
  disposalProceeds: DecimalStringSchema.nullable().default('0.00'),
});

export type CapexAssetInput = z.infer<typeof CapexAssetSchema>;

export const CapexScheduleLineSchema = z.object({
  periodCode: z.string().regex(/^P\d{2}$/),
  costGross: DecimalStringSchema,
  salvageValue: DecimalStringSchema,
  openingNbv: DecimalStringSchema,
  depreciationAmount: DecimalStringSchema,
  accumDeprEnding: DecimalStringSchema,
  nbvEnding: DecimalStringSchema,
  capexCashOutflow: DecimalStringSchema,
  disposalProceeds: DecimalStringSchema,
  disposalGainLoss: DecimalStringSchema,
  active: z.boolean(),
});

export type CapexScheduleLine = z.infer<typeof CapexScheduleLineSchema>;

export const CapexAssetScheduleSummarySchema = z.object({
  assetId: z.string(),
  assetCode: z.string(),
  lines: z.array(CapexScheduleLineSchema),
  totalDepreciation: DecimalStringSchema,
  finalNbv: DecimalStringSchema,
});

export type CapexAssetScheduleSummary = z.infer<typeof CapexAssetScheduleSummarySchema>;

export const CapexScheduleRequestSchema = z.object({
  periods: z.array(z.string().regex(/^P\d{2}$/)).min(1),
  currencyDecimals: z.number().int().min(0).max(3).default(2),
});

export type CapexScheduleRequest = z.infer<typeof CapexScheduleRequestSchema>;

export const CapexCommitRequestSchema = z.object({
  scenarioId: z.string().uuid(),
  planVersionId: z.string().uuid().optional(),
  fiscalYear: z.number().int().min(2000).max(2100).optional(),
  currencyDecimals: z.number().int().min(0).max(3).default(2),
});

export type CapexCommitRequest = z.infer<typeof CapexCommitRequestSchema>;

export const CapexCommitResponseSchema = z.object({
  eventId: z.string().uuid(),
  driversCount: z.number().int().nonnegative(),
  lineCount: z.number().int().nonnegative(),
  totalDepreciation: DecimalStringSchema,
  scenarioId: z.string().uuid(),
  planVersionId: z.string().uuid(),
});

export type CapexCommitResponse = z.infer<typeof CapexCommitResponseSchema>;

