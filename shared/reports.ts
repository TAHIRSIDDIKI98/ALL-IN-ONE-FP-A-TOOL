import { z } from 'zod';
import { AccountTypeSchema, NormalSideSchema } from './index.js';
import { StatementLineKeySchema } from './spine.js';

/**
 * Read-model contracts for the reports that the spine screens render
 * (MASTER_PROMPT §5.2, §7.6; Spine Gates G2/G3/G6).
 *
 * Money crosses this boundary ONLY as canonical decimal strings (§5.2 E11). Every row can be
 * drilled back to the import file, batch, and source row number that produced it (§7.6 G6).
 */

export const TrialBalanceRowSchema = z.object({
  accountId: z.string().uuid(),
  code: z.string(),
  name: z.string(),
  type: AccountTypeSchema,
  normalSide: NormalSideSchema,
  statementLineKey: StatementLineKeySchema,
  totalDebit: z.string(),
  totalCredit: z.string(),
  naturalActivity: z.string(),
  sheetContribution: z.string(),
});

export type TrialBalanceRow = z.infer<typeof TrialBalanceRowSchema>;

export const TrialBalanceSourceSchema = z.object({
  batchId: z.string().uuid(),
  sourceFilename: z.string(),
  sourceHash: z.string(),
  importedAt: z.string(),
});

export type TrialBalanceSource = z.infer<typeof TrialBalanceSourceSchema>;

export const TrialBalanceReportSchema = z.object({
  companyId: z.string().uuid(),
  throughPeriodCode: z.string().nullable(),
  rows: z.array(TrialBalanceRowSchema),
  totalDebit: z.string(),
  totalCredit: z.string(),
  isBalanced: z.boolean(),
  unbalancedEntryIds: z.array(z.string().uuid()),
  sources: z.array(TrialBalanceSourceSchema),
});

export type TrialBalanceReport = z.infer<typeof TrialBalanceReportSchema>;

export const PagedTrialBalanceReportSchema = z.object({
  companyId: z.string().uuid(),
  throughPeriodCode: z.string().nullable(),
  fiscalYear: z.number().int().nullable(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().min(1).max(500),
  search: z.string(),
  includeArchived: z.boolean(),
  totalRows: z.number().int().nonnegative(),
  rows: z.array(TrialBalanceRowSchema),
  totalDebit: z.string(),
  totalCredit: z.string(),
  isBalanced: z.boolean(),
  unbalancedEntryIds: z.array(z.string().uuid()),
  archivedFiscalYears: z.array(z.number().int()),
  excludedArchivedYears: z.array(z.number().int()),
  queryDurationMs: z.number().nonnegative(),
  sources: z.array(TrialBalanceSourceSchema),
});

export type PagedTrialBalanceReport = z.infer<typeof PagedTrialBalanceReportSchema>;

export const AccountDrillRowSchema = z.object({
  entryId: z.string().uuid(),
  entryDate: z.string(),
  sourceRef: z.string().nullable(),
  periodCode: z.string(),
  debit: z.string(),
  credit: z.string(),
  batchId: z.string().uuid(),
  sourceFilename: z.string(),
  sourceHash: z.string(),
  rowNo: z.number().int().positive(),
  rawCells: z.array(z.string()),
});

export type AccountDrillRow = z.infer<typeof AccountDrillRowSchema>;

export const AccountDrilldownSchema = z.object({
  companyId: z.string().uuid(),
  accountCode: z.string(),
  accountName: z.string(),
  throughPeriodCode: z.string().nullable(),
  rows: z.array(AccountDrillRowSchema),
  totalDebit: z.string(),
  totalCredit: z.string(),
  naturalActivity: z.string(),
});

export type AccountDrilldown = z.infer<typeof AccountDrilldownSchema>;

/** One articulation check (A1–A5) as the statements screen reports it (§4.5, §5.6). */
export const ArticulationCheckSchema = z.object({
  id: z.string(),
  name: z.string(),
  passed: z.boolean(),
  delta: z.string(),
  detail: z.string(),
});

export const StatementPeriodRangeSchema = z.object({
  fromPeriodCode: z.string(),
  throughPeriodCode: z.string(),
  fiscalYear: z.number().int(),
});

export const FinancialStatementsSchema = z.object({
  companyId: z.string().uuid(),
  range: StatementPeriodRangeSchema,
  pnl: z.object({
    byKey: z.record(z.string(), z.string()),
    revenue: z.string(),
    cogs: z.string(),
    grossProfit: z.string(),
    opex: z.string(),
    ebitda: z.string(),
    depreciation: z.string(),
    ebit: z.string(),
    nonOperatingNet: z.string(),
    ebt: z.string(),
    tax: z.string(),
    netIncome: z.string(),
  }),
  balanceSheet: z.object({
    byKey: z.record(z.string(), z.string()),
    currentAssets: z.string(),
    nonCurrentAssets: z.string(),
    totalAssets: z.string(),
    currentLiabilities: z.string(),
    nonCurrentLiabilities: z.string(),
    totalLiabilities: z.string(),
    totalEquity: z.string(),
    totalLiabilitiesAndEquity: z.string(),
    cashBalance: z.string(),
    balanceDelta: z.string(),
    isBalanced: z.boolean(),
  }),
  cashFlow: z.object({
    netIncome: z.string(),
    nonCashAddbacks: z.string(),
    deltaWorkingCapitalCashImpact: z.string(),
    operatingCashFlow: z.string(),
    investingCashFlow: z.string(),
    freeCashFlow: z.string(),
    financingCashFlow: z.string(),
    netCashChange: z.string(),
    beginningCash: z.string(),
    endingCash: z.string(),
  }),
  retainedEarnings: z.object({
    opening: z.string(),
    netIncome: z.string(),
    distributions: z.string(),
    closingTotal: z.string(),
    rollForwardValid: z.boolean(),
  }),
  articulation: z.object({
    valid: z.boolean(),
    checks: z.array(ArticulationCheckSchema),
  }),
  sources: z.array(TrialBalanceSourceSchema),
});

export type FinancialStatements = z.infer<typeof FinancialStatementsSchema>;
