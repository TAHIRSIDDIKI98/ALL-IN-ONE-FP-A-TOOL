import type Decimal from 'decimal.js';
import { sha256Hex } from '../audit/sha256.js';
import { add, fromMinorUnits, money, serialize } from '../money/index.js';

/**
 * Pure M4 Retention, Cold Fiscal-Year Archive & 10M Scale Windowing Kernel
 * (SPEC §8.2 WI-0061A, MASTER_PROMPT §12.9 RETN1–RETN3, §9.5 U10).
 *
 * Pure module: zero DB, network, filesystem, or clock calls. All monetary
 * arithmetic uses Decimal minor-unit integer scaling (`money` / `fromMinorUnits`).
 */

export type RetentionDataClass =
  | 'gl_actuals'
  | 'plan_scenarios'
  | 'audit_trail'
  | 'import_raw'
  | 'simulation_runs';

export interface RetentionPolicyCandidate {
  readonly dataClass: RetentionDataClass;
  readonly activeRetentionDays: number;
  readonly archiveAfterDays: number;
  readonly deleteAfterDays: number | null;
  readonly holdLegal: boolean;
}

export interface ArchivingPeriodState {
  readonly code: string;
  readonly lockStatus: 'open' | 'soft_closed' | 'hard_closed';
}

export type ValidationOutcome =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly errorCode: 'VALIDATION_FAILED' | 'PERIOD_LOCKED';
      readonly reason: string;
      readonly issues: readonly string[];
    };

const MIN_AUDIT_RETENTION_DAYS = 2555; // ~7 years (§11.11 / RETN1)
const MAX_RETENTION_DAYS = 36_500;

export function validateRetentionPolicyInput(
  input: RetentionPolicyCandidate,
): ValidationOutcome {
  const issues: string[] = [];
  if (
    !Number.isInteger(input.activeRetentionDays) ||
    input.activeRetentionDays < 1 ||
    input.activeRetentionDays > MAX_RETENTION_DAYS
  ) {
    issues.push('activeRetentionDays must be an integer between 1 and 36500');
  }
  if (
    !Number.isInteger(input.archiveAfterDays) ||
    input.archiveAfterDays < input.activeRetentionDays ||
    input.archiveAfterDays > MAX_RETENTION_DAYS
  ) {
    issues.push('archiveAfterDays must be >= activeRetentionDays and <= 36500');
  }
  if (input.deleteAfterDays !== null) {
    if (
      !Number.isInteger(input.deleteAfterDays) ||
      input.deleteAfterDays <= input.archiveAfterDays ||
      input.deleteAfterDays > MAX_RETENTION_DAYS
    ) {
      issues.push('deleteAfterDays must be null or strictly greater than archiveAfterDays');
    }
  }
  if (input.dataClass === 'audit_trail') {
    if (input.deleteAfterDays !== null) {
      issues.push('audit_trail retention policy forbids automatic purge (deleteAfterDays must be null)');
    }
    if (input.archiveAfterDays < MIN_AUDIT_RETENTION_DAYS) {
      issues.push('audit_trail archiveAfterDays must be at least 2555 days (7 years)');
    }
  }
  if (input.holdLegal && input.deleteAfterDays !== null) {
    issues.push('Policies under legal hold (holdLegal=true) must keep deleteAfterDays = null');
  }

  if (issues.length > 0) {
    return {
      ok: false,
      errorCode: 'VALIDATION_FAILED',
      reason: issues.join('; '),
      issues,
    };
  }
  return { ok: true };
}

export function validateArchiveReadiness(params: {
  readonly fiscalYear: number;
  readonly periods: readonly ArchivingPeriodState[];
  readonly hasActiveArchive: boolean;
  readonly reason: string;
}): ValidationOutcome {
  if (params.reason.trim().length < 3) {
    return {
      ok: false,
      errorCode: 'VALIDATION_FAILED',
      reason: 'Archive reason must be at least 3 characters.',
      issues: ['reason: minimum 3 characters'],
    };
  }
  if (params.periods.length === 0) {
    return {
      ok: false,
      errorCode: 'VALIDATION_FAILED',
      reason: `Fiscal year FY${String(params.fiscalYear)} has no configured periods to archive.`,
      issues: [`FY${String(params.fiscalYear)}: no periods found`],
    };
  }
  if (params.hasActiveArchive) {
    return {
      ok: false,
      errorCode: 'PERIOD_LOCKED',
      reason: `Fiscal year FY${String(params.fiscalYear)} is already in cold archive.`,
      issues: [`FY${String(params.fiscalYear)}: already archived`],
    };
  }
  const unclosed = params.periods
    .filter((p) => p.lockStatus !== 'hard_closed')
    .map((p) => `${p.code}:${p.lockStatus}`);
  if (unclosed.length > 0) {
    return {
      ok: false,
      errorCode: 'PERIOD_LOCKED',
      reason: `All periods in FY${String(params.fiscalYear)} must be hard_closed before cold archiving (${unclosed.join(', ')}).`,
      issues: unclosed,
    };
  }
  return { ok: true };
}

export function computeArchiveChecksum(snapshot: {
  readonly companyId: string;
  readonly fiscalYear: number;
  readonly entryCount: number;
  readonly rowCount: number;
  readonly totalDebit: string;
  readonly totalCredit: string;
  readonly revenueTotal: string;
  readonly netIncome: string;
  readonly closingCash: string;
  readonly byLine: Readonly<Record<string, string>>;
}): string {
  const sortedByLine: Record<string, string> = {};
  for (const key of Object.keys(snapshot.byLine).sort()) {
    sortedByLine[key] = snapshot.byLine[key] ?? '0.00';
  }
  const canonicalPayload = JSON.stringify({
    companyId: snapshot.companyId,
    fiscalYear: snapshot.fiscalYear,
    entryCount: snapshot.entryCount,
    rowCount: snapshot.rowCount,
    totalDebit: snapshot.totalDebit,
    totalCredit: snapshot.totalCredit,
    revenueTotal: snapshot.revenueTotal,
    netIncome: snapshot.netIncome,
    closingCash: snapshot.closingCash,
    byLine: sortedByLine,
  });
  return sha256Hex(canonicalPayload);
}

export interface VirtualScaleRow {
  readonly rowIndex: number;
  readonly accountCode: string;
  readonly accountName: string;
  readonly samplePeriodAmount: string;
  readonly rowTotal: string;
}

export interface VirtualScaleSliceResult {
  readonly accountCount: number;
  readonly columnCount: number;
  readonly totalCells: number;
  readonly offset: number;
  readonly limit: number;
  readonly matchedRowCount: number;
  readonly rows: readonly VirtualScaleRow[];
  readonly sliceTotal: string;
}

/**
 * Deterministic O(limit) server-side viewport generator over a virtual N-account x M-column matrix
 * (`100,000 x 100 = 10,000,000` cells) without materializing all rows in heap memory.
 * Cell formula for (r, c) in minor units: ((r * 37 + c * 13) % 900) + 100.
 */
function deterministicCellMinor(rowIdx: number, colIdx: number): number {
  return ((rowIdx * 37 + colIdx * 13) % 900) + 100;
}

function deterministicRowTotalMinor(rowIdx: number, columnCount: number): number {
  let rowSumMinor = 0;
  for (let colIdx = 0; colIdx < columnCount; colIdx += 1) {
    rowSumMinor += deterministicCellMinor(rowIdx, colIdx);
  }
  return rowSumMinor;
}

export function buildVirtualScaleSlice(params: {
  readonly accountCount: number;
  readonly columnCount: number;
  readonly offset: number;
  readonly limit: number;
  readonly currencyScale: 0 | 2 | 3;
}): VirtualScaleSliceResult {
  const safeOffset = Math.max(0, Math.min(params.offset, params.accountCount));
  const safeLimit = Math.max(1, Math.min(params.limit, 500));
  const endIdx = Math.min(params.accountCount, safeOffset + safeLimit);
  const rows: VirtualScaleRow[] = [];
  let runningSliceSum: Decimal = money('0');

  for (let rowIdx = safeOffset; rowIdx < endIdx; rowIdx += 1) {
    const accountCode = String(100_000 + rowIdx);
    const sampleCell = fromMinorUnits(deterministicCellMinor(rowIdx, 0), params.currencyScale);
    const rowSum = fromMinorUnits(
      deterministicRowTotalMinor(rowIdx, params.columnCount),
      params.currencyScale,
    );
    runningSliceSum = add(runningSliceSum, rowSum);
    rows.push({
      rowIndex: rowIdx,
      accountCode,
      accountName: `Scale Account ${accountCode}`,
      samplePeriodAmount: serialize(sampleCell, params.currencyScale),
      rowTotal: serialize(rowSum, params.currencyScale),
    });
  }

  return {
    accountCount: params.accountCount,
    columnCount: params.columnCount,
    totalCells: params.accountCount * params.columnCount,
    offset: safeOffset,
    limit: safeLimit,
    matchedRowCount: params.accountCount,
    rows,
    sliceTotal: serialize(runningSliceSum, params.currencyScale),
  };
}

export function computeVirtualScaleRollup(params: {
  readonly accountCount: number;
  readonly columnCount: number;
  readonly sampleStride: number;
  readonly currencyScale: 0 | 2 | 3;
}): {
  readonly sampledRowCount: number;
  readonly sampledCellCount: number;
  readonly grandTotal: string;
  readonly checksum: string;
} {
  const stride = Math.max(1, Math.floor(params.sampleStride));
  let sampledRowCount = 0;
  let runningRollup: Decimal = money('0');

  for (let rowIdx = 0; rowIdx < params.accountCount; rowIdx += stride) {
    const rowSum = fromMinorUnits(
      deterministicRowTotalMinor(rowIdx, params.columnCount),
      params.currencyScale,
    );
    runningRollup = add(runningRollup, rowSum);
    sampledRowCount += 1;
  }

  const grandTotal = serialize(runningRollup, params.currencyScale);
  const sampledCellCount = sampledRowCount * params.columnCount;
  const checksum = sha256Hex(
    `${String(params.accountCount)}:${String(params.columnCount)}:${String(stride)}:${grandTotal}`,
  );
  return {
    sampledRowCount,
    sampledCellCount,
    grandTotal,
    checksum,
  };
}
