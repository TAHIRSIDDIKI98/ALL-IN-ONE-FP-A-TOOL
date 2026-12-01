import { z } from 'zod';

const DecimalStringSchema = z.string().regex(/^[+-]?\d+(?:\.\d+)?$/, 'Expected canonical decimal string');

export const CreditFacilitySchema = z.object({
  facilityName: z.string().trim().min(1).max(120),
  commitmentLimit: DecimalStringSchema,
  currentDrawn: DecimalStringSchema,
  interestRatePct: DecimalStringSchema,
  minCashBuffer: DecimalStringSchema,
});

export type CreditFacilityInput = z.infer<typeof CreditFacilitySchema>;

export const WeeklyCashLineSchema = z.object({
  weekIndex: z.number().int().min(1).max(13),
  weekLabel: z.string().trim().min(1).max(32),
  cashReceipts: DecimalStringSchema,
  cashDisbursements: DecimalStringSchema,
});

export type WeeklyCashLineInput = z.infer<typeof WeeklyCashLineSchema>;

export const WeeklyCashProjectionRowSchema = WeeklyCashLineSchema.extend({
  openingCash: DecimalStringSchema,
  netOperatingCashflow: DecimalStringSchema,
  preFinancingEndingCash: DecimalStringSchema,
  revolverDraw: DecimalStringSchema,
  revolverPaydown: DecimalStringSchema,
  endingCash: DecimalStringSchema,
  revolverDrawnEnding: DecimalStringSchema,
  covenantBreach: z.boolean(),
});

export type WeeklyCashProjectionRow = z.infer<typeof WeeklyCashProjectionRowSchema>;

export const TreasuryBreachItemSchema = z.object({
  weekIndex: z.number().int().min(1).max(13),
  weekLabel: z.string().min(1),
  deficitAmount: DecimalStringSchema,
  covenantStatus: z.literal('BREACH'),
});

export type TreasuryBreachItem = z.infer<typeof TreasuryBreachItemSchema>;

export const RunwaySummarySchema = z.object({
  cashBalance: DecimalStringSchema,
  averageMonthlyBurn: DecimalStringSchema,
  runwayMonths: z.number().nullable(),
  runwayDisplay: z.string().min(1),
});

export type RunwaySummary = z.infer<typeof RunwaySummarySchema>;

export const TreasuryForecastPayloadSchema = z.object({
  companyId: z.string().uuid(),
  scenarioId: z.string().uuid().nullable(),
  planVersionId: z.string().uuid().nullable(),
  openingCash: DecimalStringSchema,
  openingCashPeriodCode: z.string().nullable(),
  hasPostedCash: z.boolean(),
  hasPersistedFacility: z.boolean(),
  hasPersistedWeeks: z.boolean(),
  facility: CreditFacilitySchema,
  rows: z.array(WeeklyCashProjectionRowSchema).length(13),
  breaches: z.array(TreasuryBreachItemSchema),
  runway: RunwaySummarySchema,
});

export type TreasuryForecastPayload = z.infer<typeof TreasuryForecastPayloadSchema>;

export const SaveWeeklyCashLinesRequestSchema = z.object({
  scenarioId: z.string().uuid().optional(),
  planVersionId: z.string().uuid().optional(),
  lines: z.array(WeeklyCashLineSchema).length(13),
});

export type SaveWeeklyCashLinesRequest = z.infer<typeof SaveWeeklyCashLinesRequestSchema>;

export const SaveWeeklyCashLinesResponseSchema = z.object({
  ok: z.literal(true),
  scenarioId: z.string().uuid(),
  planVersionId: z.string().uuid(),
  savedCount: z.literal(13),
});

export type SaveWeeklyCashLinesResponse = z.infer<typeof SaveWeeklyCashLinesResponseSchema>;
