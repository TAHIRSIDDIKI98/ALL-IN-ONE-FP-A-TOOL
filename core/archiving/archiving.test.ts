import { describe, expect, it } from 'vitest';
import {
  buildVirtualScaleSlice,
  computeArchiveChecksum,
  computeVirtualScaleRollup,
  validateArchiveReadiness,
  validateRetentionPolicyInput,
} from './index.js';

describe('WI-0061A core archiving, retention & 10M scale windowing kernel', () => {
  it('validates retention policy SLAs and enforces 7-year immutable audit_trail rules (RETN1)', () => {
    expect(
      validateRetentionPolicyInput({
        dataClass: 'gl_actuals',
        activeRetentionDays: 365,
        archiveAfterDays: 730,
        deleteAfterDays: 3650,
        holdLegal: false,
      }),
    ).toEqual({ ok: true });

    expect(
      validateRetentionPolicyInput({
        dataClass: 'audit_trail',
        activeRetentionDays: 365,
        archiveAfterDays: 2555,
        deleteAfterDays: null,
        holdLegal: false,
      }),
    ).toEqual({ ok: true });

    // Negative: audit_trail cannot delete or archive < 2555 days
    const badAuditDelete = validateRetentionPolicyInput({
      dataClass: 'audit_trail',
      activeRetentionDays: 365,
      archiveAfterDays: 2555,
      deleteAfterDays: 3650,
      holdLegal: false,
    });
    expect(badAuditDelete.ok).toBe(false);
    if (!badAuditDelete.ok) expect(badAuditDelete.errorCode).toBe('VALIDATION_FAILED');

    const badAuditShort = validateRetentionPolicyInput({
      dataClass: 'audit_trail',
      activeRetentionDays: 365,
      archiveAfterDays: 1800,
      deleteAfterDays: null,
      holdLegal: false,
    });
    expect(badAuditShort.ok).toBe(false);

    // Negative: legal hold forbids deleteAfterDays, and archiveAfterDays < activeRetentionDays rejected
    const badHold = validateRetentionPolicyInput({
      dataClass: 'gl_actuals',
      activeRetentionDays: 365,
      archiveAfterDays: 730,
      deleteAfterDays: 2000,
      holdLegal: true,
    });
    expect(badHold.ok).toBe(false);

    const invertedDays = validateRetentionPolicyInput({
      dataClass: 'plan_scenarios',
      activeRetentionDays: 400,
      archiveAfterDays: 200,
      deleteAfterDays: null,
      holdLegal: false,
    });
    expect(invertedDays.ok).toBe(false);
  });

  it('requires 100% hard_closed periods before allowing cold fiscal-year archiving (RETN2)', () => {
    const ready = validateArchiveReadiness({
      fiscalYear: 2025,
      periods: [
        { code: 'P01', lockStatus: 'hard_closed' },
        { code: 'P02', lockStatus: 'hard_closed' },
      ],
      hasActiveArchive: false,
      reason: 'FY2025 statutory close archived to cold tier',
    });
    expect(ready).toEqual({ ok: true });

    const notClosed = validateArchiveReadiness({
      fiscalYear: 2025,
      periods: [
        { code: 'P01', lockStatus: 'hard_closed' },
        { code: 'P02', lockStatus: 'soft_closed' },
      ],
      hasActiveArchive: false,
      reason: 'Attempt premature archive',
    });
    expect(notClosed.ok).toBe(false);
    if (!notClosed.ok) expect(notClosed.errorCode).toBe('PERIOD_LOCKED');

    const alreadyArchived = validateArchiveReadiness({
      fiscalYear: 2025,
      periods: [{ code: 'P01', lockStatus: 'hard_closed' }],
      hasActiveArchive: true,
      reason: 'Duplicate archive',
    });
    expect(alreadyArchived.ok).toBe(false);
    if (!alreadyArchived.ok) expect(alreadyArchived.errorCode).toBe('PERIOD_LOCKED');

    const emptyYear = validateArchiveReadiness({
      fiscalYear: 2020,
      periods: [],
      hasActiveArchive: false,
      reason: 'No periods',
    });
    expect(emptyYear.ok).toBe(false);
    if (!emptyYear.ok) expect(emptyYear.errorCode).toBe('VALIDATION_FAILED');
  });

  it('computes canonical order-independent SHA-256 archive checksums', () => {
    const hashA = computeArchiveChecksum({
      companyId: '00000000-0000-0000-0000-000000000001',
      fiscalYear: 2025,
      entryCount: 4,
      rowCount: 12,
      totalDebit: '1500.00',
      totalCredit: '1500.00',
      revenueTotal: '1000.00',
      netIncome: '400.00',
      closingCash: '900.00',
      byLine: { 'pl.revenue.product': '1000.00', 'bs.asset.cash': '900.00' },
    });
    const hashB = computeArchiveChecksum({
      companyId: '00000000-0000-0000-0000-000000000001',
      fiscalYear: 2025,
      entryCount: 4,
      rowCount: 12,
      totalDebit: '1500.00',
      totalCredit: '1500.00',
      revenueTotal: '1000.00',
      netIncome: '400.00',
      closingCash: '900.00',
      byLine: { 'bs.asset.cash': '900.00', 'pl.revenue.product': '1000.00' },
    });
    expect(hashA).toMatch(/^[0-9a-f]{64}$/);
    expect(hashA).toBe(hashB);
  });

  it('slices 10,000,000 virtual cells deterministically in O(limit) with Decimal formatting', () => {
    const slice = buildVirtualScaleSlice({
      accountCount: 100_000,
      columnCount: 100,
      offset: 50_000,
      limit: 50,
      currencyScale: 2,
    });
    expect(slice.totalCells).toBe(10_000_000);
    expect(slice.rows).toHaveLength(50);
    expect(slice.rows[0]?.accountCode).toBe('150000');
    expect(slice.rows[0]?.samplePeriodAmount).toMatch(/^\d+\.\d{2}$/);
    expect(slice.rows[0]?.rowTotal).toMatch(/^\d+\.\d{2}$/);

    const rollup = computeVirtualScaleRollup({
      accountCount: 100_000,
      columnCount: 100,
      sampleStride: 100,
      currencyScale: 0,
    });
    expect(rollup.sampledRowCount).toBe(1_000);
    expect(rollup.sampledCellCount).toBe(100_000);
    expect(rollup.grandTotal).toMatch(/^\d+$/);
    expect(rollup.checksum).toMatch(/^[0-9a-f]{64}$/);
  });
});
