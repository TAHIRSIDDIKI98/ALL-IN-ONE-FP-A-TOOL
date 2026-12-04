import { z } from 'zod';

/**
 * M4 Retention Policy, Cold Fiscal-Year Archive & 10M Scale Benchmark Contracts
 * (SPEC §8.2 WI-0061A/B, MASTER_PROMPT §12.9 RETN1–RETN3, §9.5 U10).
 *
 * Monetary summaries cross HTTP boundaries strictly as canonical Decimal strings.
 */

export const RetentionDataClassSchema = z.enum([
  'gl_actuals',
  'plan_scenarios',
  'audit_trail',
  'import_raw',
  'simulation_runs',
]);

export type RetentionDataClass = z.infer<typeof RetentionDataClassSchema>;

export const RetentionPolicyInputSchema = z.object({
  dataClass: RetentionDataClassSchema,
  activeRetentionDays: z.number().int().min(1).max(36_500),
  archiveAfterDays: z.number().int().min(1).max(36_500),
  deleteAfterDays: z.number().int().min(1).max(36_500).nullable(),
  holdLegal: z.boolean().default(false),
});

export type RetentionPolicyInput = z.infer<typeof RetentionPolicyInputSchema>;

export const RetentionPolicyRecordSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  dataClass: RetentionDataClassSchema,
  activeRetentionDays: z.number().int().min(1),
  archiveAfterDays: z.number().int().min(1),
  deleteAfterDays: z.number().int().min(1).nullable(),
  holdLegal: z.boolean(),
  updatedBy: z.string().uuid(),
  updatedAt: z.string(),
});

export type RetentionPolicyRecord = z.infer<typeof RetentionPolicyRecordSchema>;

export const ArchiveFiscalYearRequestSchema = z.object({
  fiscalYear: z.number().int().min(1900).max(2200),
  reason: z.string().trim().min(3).max(500),
});

export type ArchiveFiscalYearRequest = z.infer<typeof ArchiveFiscalYearRequestSchema>;

export const RestoreFiscalYearRequestSchema = z.object({
  fiscalYear: z.number().int().min(1900).max(2200),
  reason: z.string().trim().min(3).max(500),
});

export type RestoreFiscalYearRequest = z.infer<typeof RestoreFiscalYearRequestSchema>;

export const ArchiveStatusSchema = z.enum(['archived', 'restored']);
export type ArchiveStatus = z.infer<typeof ArchiveStatusSchema>;

export const FiscalYearArchiveRecordSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  fiscalYear: z.number().int(),
  status: ArchiveStatusSchema,
  storageTier: z.enum(['cold_archive', 'warm_restored']),
  entryCount: z.number().int().nonnegative(),
  rowCount: z.number().int().nonnegative(),
  totalDebit: z.string(),
  totalCredit: z.string(),
  revenueTotal: z.string(),
  netIncome: z.string(),
  closingCash: z.string(),
  byLine: z.record(z.string(), z.string()),
  archiveChecksum: z.string().regex(/^[0-9a-f]{64}$/),
  reason: z.string(),
  archivedBy: z.string().uuid(),
  archivedAt: z.string(),
  restoredBy: z.string().uuid().nullable(),
  restoredAt: z.string().nullable(),
  restoreReason: z.string().nullable(),
});

export type FiscalYearArchiveRecord = z.infer<typeof FiscalYearArchiveRecordSchema>;

export const FiscalYearSummaryStatusSchema = z.object({
  fiscalYear: z.number().int(),
  periodCount: z.number().int().nonnegative(),
  hardClosedCount: z.number().int().nonnegative(),
  allHardClosed: z.boolean(),
  isArchived: z.boolean(),
  canArchive: z.boolean(),
  canRestore: z.boolean(),
  activeArchiveId: z.string().uuid().nullable(),
});

export type FiscalYearSummaryStatus = z.infer<typeof FiscalYearSummaryStatusSchema>;

export const MultiYearFiscalSummaryRowSchema = z.object({
  fiscalYear: z.number().int(),
  sourceTier: z.enum(['active_gl', 'cold_archive']),
  entryCount: z.number().int().nonnegative(),
  rowCount: z.number().int().nonnegative(),
  totalDebit: z.string(),
  totalCredit: z.string(),
  revenueTotal: z.string(),
  netIncome: z.string(),
  closingCash: z.string(),
});

export type MultiYearFiscalSummaryRow = z.infer<typeof MultiYearFiscalSummaryRowSchema>;

export const ScaleBenchmarkMetricsSchema = z.object({
  accountCount: z.number().int().positive(),
  columnCount: z.number().int().positive(),
  totalCells: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  sampledRollupCells: z.number().int().positive(),
  pageSliceDurationMs: z.number().nonnegative(),
  rollupDurationMs: z.number().nonnegative(),
  pageSubtotal: z.string(),
  sampledGrandTotal: z.string(),
  deterministicChecksum: z.string().regex(/^[0-9a-f]{64}$/),
});

export type ScaleBenchmarkMetrics = z.infer<typeof ScaleBenchmarkMetricsSchema>;

export const ArchivingOverviewResponseSchema = z.object({
  companyId: z.string().uuid(),
  policies: z.array(RetentionPolicyRecordSchema),
  fiscalYears: z.array(FiscalYearSummaryStatusSchema),
  archives: z.array(FiscalYearArchiveRecordSchema),
  multiYearSummary: z.array(MultiYearFiscalSummaryRowSchema),
  summaryQueryDurationMs: z.number().nonnegative(),
});

export type ArchivingOverviewResponse = z.infer<typeof ArchivingOverviewResponseSchema>;

export const ArchivingMutationResponseSchema = z.object({
  archive: FiscalYearArchiveRecordSchema,
  overview: ArchivingOverviewResponseSchema,
});

export type ArchivingMutationResponse = z.infer<typeof ArchivingMutationResponseSchema>;

