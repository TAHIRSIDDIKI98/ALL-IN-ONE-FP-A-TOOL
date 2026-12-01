import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildThirteenWeekCashForecast,
  computeCashRunwayMonths,
  TreasuryCoreError,
  type CreditFacilityInput,
  type WeeklyCashLineInput,
} from './treasury.js';

interface TreasuryOracleFile {
  readonly standardCase: {
    readonly openingCash: string;
    readonly facility: CreditFacilityInput;
    readonly weeklyLines: readonly WeeklyCashLineInput[];
    readonly expectedWeek4Draw: string;
    readonly expectedWeek5Draw: string;
    readonly expectedWeek5DrawnEnding: string;
    readonly expectedWeek9Paydown: string;
    readonly expectedWeek12Paydown: string;
    readonly expectedFinalCash: string;
    readonly expectedAverageMonthlyBurn: string;
    readonly expectedRunwayMonths: number;
    readonly expectedRunwayDisplay: string;
    readonly expectedBreachCount: number;
  };
  readonly breachCase: {
    readonly openingCash: string;
    readonly facility: CreditFacilityInput;
    readonly weeklyLines: readonly WeeklyCashLineInput[];
    readonly expectedWeek1Draw: string;
    readonly expectedWeek1EndingCash: string;
    readonly expectedWeek1Deficit: string;
    readonly expectedBreachWeeksCount: number;
  };
  readonly positiveCashflowCase: {
    readonly openingCash: string;
    readonly facility: CreditFacilityInput;
    readonly weeklyLines: readonly WeeklyCashLineInput[];
    readonly expectedWeek1Paydown: string;
    readonly expectedFinalCash: string;
    readonly expectedRunwayMonths: null;
    readonly expectedRunwayDisplay: string;
  };
  readonly jpyZeroDecimalCase: {
    readonly openingCash: string;
    readonly currencyDecimals: number;
    readonly facility: CreditFacilityInput;
    readonly weeklyLines: readonly WeeklyCashLineInput[];
    readonly expectedFinalCash: string;
  };
}

describe('WI-0050A Treasury Module Core (§7.6, One-Engine Law)', () => {
  const oraclePath = join(process.cwd(), 'fixtures', 'oracles', 'treasury', 'treasury_oracle.json');
  const oracle = JSON.parse(readFileSync(oraclePath, 'utf8')) as TreasuryOracleFile;

  it('ties cent-for-cent to golden oracle auto-draws (W4-W5), paydowns (W9, W12), and 7.0m runway', () => {
    const c = oracle.standardCase;
    const result = buildThirteenWeekCashForecast(c.openingCash, c.facility, c.weeklyLines, 2);

    expect(result.rows).toHaveLength(13);
    expect(result.rows[0]?.openingCash).toBe('125000.00');
    expect(result.rows[3]?.revolverDraw).toBe(c.expectedWeek4Draw);
    expect(result.rows[4]?.revolverDraw).toBe(c.expectedWeek5Draw);
    expect(result.rows[4]?.revolverDrawnEnding).toBe(c.expectedWeek5DrawnEnding);
    expect(result.rows[8]?.revolverPaydown).toBe(c.expectedWeek9Paydown);
    expect(result.rows[11]?.revolverPaydown).toBe(c.expectedWeek12Paydown);
    expect(result.rows[12]?.endingCash).toBe(c.expectedFinalCash);
    expect(result.breaches).toHaveLength(c.expectedBreachCount);
    expect(result.runway.cashBalance).toBe(c.expectedFinalCash);
    expect(result.runway.averageMonthlyBurn).toBe(c.expectedAverageMonthlyBurn);
    expect(result.runway.runwayMonths).toBe(c.expectedRunwayMonths);
    expect(result.runway.runwayDisplay).toBe(c.expectedRunwayDisplay);
  });

  it('emits structured BREACH records with exact deficit when revolver cap cannot restore min cash buffer', () => {
    const c = oracle.breachCase;
    const result = buildThirteenWeekCashForecast(c.openingCash, c.facility, c.weeklyLines, 2);

    expect(result.rows[0]?.revolverDraw).toBe(c.expectedWeek1Draw);
    expect(result.rows[0]?.endingCash).toBe(c.expectedWeek1EndingCash);
    expect(result.rows[0]?.covenantBreach).toBe(true);
    expect(result.breaches).toHaveLength(c.expectedBreachWeeksCount);
    expect(result.breaches[0]).toEqual({
      weekIndex: 1,
      weekLabel: 'W01',
      deficitAmount: c.expectedWeek1Deficit,
      covenantStatus: 'BREACH',
    });
  });

  it('returns null runwayMonths and exact "n/m" when net operating cashflow is zero or positive', () => {
    const c = oracle.positiveCashflowCase;
    const result = buildThirteenWeekCashForecast(c.openingCash, c.facility, c.weeklyLines, 2);

    expect(result.rows[0]?.revolverPaydown).toBe(c.expectedWeek1Paydown);
    expect(result.rows[12]?.endingCash).toBe(c.expectedFinalCash);
    expect(result.runway.runwayMonths).toBeNull();
    expect(result.runway.runwayDisplay).toBe('n/m');

    const emptyBurn = computeCashRunwayMonths('100000.00', [], 2);
    expect(emptyBurn.runwayMonths).toBeNull();
    expect(emptyBurn.runwayDisplay).toBe('n/m');

    const positiveRunway = computeCashRunwayMonths('100000.00', ['-10000.00', '-5000.00'], 2);
    expect(positiveRunway.runwayMonths).toBeNull();
    expect(positiveRunway.runwayDisplay).toBe('n/m');
  });

  it('supports 0-decimal JPY precision and positive burn in computeCashRunwayMonths', () => {
    const c = oracle.jpyZeroDecimalCase;
    const result = buildThirteenWeekCashForecast(c.openingCash, c.facility, c.weeklyLines, c.currencyDecimals);
    expect(result.rows[12]?.endingCash).toBe(c.expectedFinalCash);

    const runway = computeCashRunwayMonths('100000.00', ['25000.00', '25000.00', '25000.00', '25000.00'], 2);
    expect(runway.runwayMonths).toBe(4.0);
    expect(runway.runwayDisplay).toBe('4.0');

    const depleted = computeCashRunwayMonths('-5000.00', ['10000.00'], 2);
    expect(depleted.runwayMonths).toBe(0);
    expect(depleted.runwayDisplay).toBe('0.0');
  });

  it('rejects negative limits, over-drawn facility, bad scale, negative receipts/disbursements, and missing/duplicate weeks', () => {
    const c = oracle.standardCase;

    expect(() =>
      buildThirteenWeekCashForecast(c.openingCash, c.facility, c.weeklyLines.slice(0, 5), 2),
    ).toThrowError(TreasuryCoreError);

    expect(() =>
      buildThirteenWeekCashForecast(
        c.openingCash,
        { ...c.facility, commitmentLimit: '-100.00' },
        c.weeklyLines,
        2,
      ),
    ).toThrowError(TreasuryCoreError);

    expect(() =>
      buildThirteenWeekCashForecast(
        c.openingCash,
        { ...c.facility, currentDrawn: '150000.00', commitmentLimit: '100000.00' },
        c.weeklyLines,
        2,
      ),
    ).toThrowError(TreasuryCoreError);

    const duplicatedWeeks = c.weeklyLines.map((w, idx) => (idx === 12 ? { ...w, weekIndex: 12 } : w));
    expect(() =>
      buildThirteenWeekCashForecast(c.openingCash, c.facility, duplicatedWeeks, 2),
    ).toThrowError(TreasuryCoreError);

    const negReceiptWeeks = c.weeklyLines.map((w, idx) => (idx === 0 ? { ...w, cashReceipts: '-1.00' } : w));
    expect(() =>
      buildThirteenWeekCashForecast(c.openingCash, c.facility, negReceiptWeeks, 2),
    ).toThrowError(TreasuryCoreError);

    expect(() =>
      buildThirteenWeekCashForecast('NaN', c.facility, c.weeklyLines, 2),
    ).toThrowError(TreasuryCoreError);

    expect(() =>
      buildThirteenWeekCashForecast(c.openingCash, c.facility, c.weeklyLines, 4),
    ).toThrowError(TreasuryCoreError);
  });
});
