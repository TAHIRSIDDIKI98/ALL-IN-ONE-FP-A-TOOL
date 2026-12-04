import { z } from 'zod';
import { DriverDefinitionSchema } from './planning.js';

const DecimalStringSchema = z.string().regex(/^[+-]?\d+(?:\.\d+)?$/, 'Expected canonical decimal string');
const NonEmptyTextSchema = z.string().trim().min(1);
const Hex64Schema = z.string().regex(/^[0-9a-f]{64}$/, 'Expected 64-char SHA-256 hex digest');

export const DistributionKindSchema = z.enum(['uniform', 'triangular', 'normal']);
export type DistributionKind = z.infer<typeof DistributionKindSchema>;

export const AssumptionParameterSchema = z.enum(['amount', 'baseAmount', 'ratePerPeriod', 'ratio']);
export type AssumptionParameter = z.infer<typeof AssumptionParameterSchema>;

export const AssumptionRangeInputSchema = z.object({
  driverKey: NonEmptyTextSchema,
  parameter: AssumptionParameterSchema,
  distribution: DistributionKindSchema,
  minFactor: DecimalStringSchema,
  modeFactor: DecimalStringSchema,
  maxFactor: DecimalStringSchema,
  stdDevFactor: DecimalStringSchema,
});
export type AssumptionRangeInput = z.infer<typeof AssumptionRangeInputSchema>;

export const MonteCarloRunRequestSchema = z.object({
  fiscalYear: z.number().int().min(2000).max(2100),
  scenarioName: NonEmptyTextSchema.optional(),
  periods: z.array(NonEmptyTextSchema).min(1),
  drivers: z.array(DriverDefinitionSchema).min(1),
  assumptions: z.array(AssumptionRangeInputSchema).min(1),
  seed: z.number().int().min(0).max(4294967295),
  iterationCount: z.number().int().min(1).max(10000),
  targetAccountCode: NonEmptyTextSchema.nullable().optional(),
});
export type MonteCarloRunRequest = z.infer<typeof MonteCarloRunRequestSchema>;

export const SimulationPercentilesSchema = z.object({
  min: DecimalStringSchema,
  p10: DecimalStringSchema,
  p50: DecimalStringSchema,
  p90: DecimalStringSchema,
  max: DecimalStringSchema,
  mean: DecimalStringSchema,
  spreadP90P10: DecimalStringSchema,
});
export type SimulationPercentiles = z.infer<typeof SimulationPercentilesSchema>;

export const TornadoSensitivityRowSchema = z.object({
  driverKey: NonEmptyTextSchema,
  accountCode: NonEmptyTextSchema,
  assumptionLabel: NonEmptyTextSchema,
  parameter: AssumptionParameterSchema,
  lowFactor: DecimalStringSchema,
  highFactor: DecimalStringSchema,
  lowOutput: DecimalStringSchema,
  baseOutput: DecimalStringSchema,
  highOutput: DecimalStringSchema,
  swingRange: DecimalStringSchema,
});
export type TornadoSensitivityRow = z.infer<typeof TornadoSensitivityRowSchema>;

export const HistogramBucketSchema = z.object({
  bucketIndex: z.number().int().nonnegative(),
  fromInclusive: DecimalStringSchema,
  toInclusive: DecimalStringSchema,
  count: z.number().int().nonnegative(),
});
export type HistogramBucket = z.infer<typeof HistogramBucketSchema>;

export const SimulationDisclosureSchema = z.literal('Simulated Assumption Distribution');

export const MonteCarloSimulationResultSchema = z.object({
  disclosure: SimulationDisclosureSchema,
  seed: z.number().int().min(0).max(4294967295),
  iterationCount: z.number().int().min(1).max(10000),
  currencyScale: z.union([z.literal(0), z.literal(2), z.literal(3)]),
  targetAccountCode: z.string().nullable(),
  baseOutcome: DecimalStringSchema,
  percentiles: SimulationPercentilesSchema,
  tornadoRows: z.array(TornadoSensitivityRowSchema),
  histogramBuckets: z.array(HistogramBucketSchema),
  resultChecksum: Hex64Schema,
});
export type MonteCarloSimulationResult = z.infer<typeof MonteCarloSimulationResultSchema>;

export const SimulationStatusSchema = z.enum(['queued', 'running', 'completed', 'failed']);
export type SimulationStatus = z.infer<typeof SimulationStatusSchema>;

export const PersistedSimulationRunSchema = MonteCarloSimulationResultSchema.extend({
  runId: z.string().uuid(),
  companyId: z.string().uuid(),
  jobId: z.string().uuid(),
  fiscalYear: z.number().int(),
  scenarioName: z.string().nullable(),
  idempotencyKey: NonEmptyTextSchema,
  status: SimulationStatusSchema,
  progressPct: z.number().int().min(0).max(100),
  replayed: z.boolean().optional(),
  createdBy: z.string().uuid(),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
});
export type PersistedSimulationRun = z.infer<typeof PersistedSimulationRunSchema>;

export const SimulationListResponseSchema = z.object({
  companyId: z.string().uuid(),
  runs: z.array(PersistedSimulationRunSchema),
});
export type SimulationListResponse = z.infer<typeof SimulationListResponseSchema>;
