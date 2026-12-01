import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computeAssetDepreciationSchedule,
  compileCapexToDrivers,
  CapexCoreError,
  type CapexAssetInput,
} from './capex.js';

const oracleRaw = readFileSync(
  join(process.cwd(), 'fixtures', 'oracles', 'capex', 'capex_oracle.json'),
  'utf8',
);
const oracle = JSON.parse(oracleRaw) as {
  periods: string[];
  assets: CapexAssetInput[];
  oddCentStraightLine36m: {
    asset: CapexAssetInput;
    expectedMonths1To35: string;
    expectedMonth36: string;
    expectedTotalDepreciation: string;
  };
  jpyAsset: CapexAssetInput;
  expectedP12Totals: {
    ast01TotalDepreciation: string;
    ast01FinalNbv: string;
    ast02P03Depreciation: string;
    ast02P10Depreciation: string;
    ast02TotalDepreciation: string;
    ast02DisposalGainLoss: string;
    jpyMonthlyMonths1To6: string;
    jpyMonthlyMonth7: string;
    jpyTotalDepreciation: string;
    jpyFinalNbv: string;
  };
};

describe('CapEx & Depreciation Operating Module Core', () => {
  it('CapEx straight-line asset depreciation ties out to oracle exact', () => {
    const asset1 = oracle.assets[0]!;
    const summary = computeAssetDepreciationSchedule(asset1, oracle.periods, 2);
    expect(summary.totalDepreciation).toBe(oracle.expectedP12Totals.ast01TotalDepreciation);
    expect(summary.finalNbv).toBe(oracle.expectedP12Totals.ast01FinalNbv);
    expect(summary.lines.length).toBe(12);
    expect(summary.lines[0]?.depreciationAmount).toBe('1000.00');
    expect(summary.lines[11]?.depreciationAmount).toBe('1000.00');
    expect(summary.lines[11]?.nbvEnding).toBe('0.00');
  });

  it('CapEx double-declining asset with disposal computes depreciation and gain/loss accurately', () => {
    const asset2 = oracle.assets[1]!;
    const summary = computeAssetDepreciationSchedule(asset2, oracle.periods, 2);
    expect(summary.lines.length).toBe(12);
    expect(summary.lines[0]?.active).toBe(false);
    expect(summary.lines[1]?.active).toBe(false);
    expect(summary.lines[2]?.active).toBe(true);
    expect(summary.lines[2]?.capexCashOutflow).toBe('50000.00');
    expect(summary.lines[2]?.depreciationAmount).toBe(oracle.expectedP12Totals.ast02P03Depreciation);
    expect(summary.totalDepreciation).toBe(oracle.expectedP12Totals.ast02TotalDepreciation);
    const disposalLine = summary.lines[9]!;
    expect(disposalLine.periodCode).toBe('P10');
    expect(disposalLine.depreciationAmount).toBe(oracle.expectedP12Totals.ast02P10Depreciation);
    expect(disposalLine.disposalProceeds).toBe('35000.00');
    expect(disposalLine.disposalGainLoss).toBe(oracle.expectedP12Totals.ast02DisposalGainLoss);
    expect(disposalLine.nbvEnding).toBe('0.00');
  });

  it('handles 36-month odd-cent USD remainder and 0-decimal JPY precision without fractional leaks', () => {
    const periods36 = Array.from({ length: 36 }, (_, idx) => `P${String(idx + 1).padStart(2, '0')}`);
    const oddSl = computeAssetDepreciationSchedule(oracle.oddCentStraightLine36m.asset, periods36, 2);
    expect(oddSl.lines[0]?.depreciationAmount).toBe(oracle.oddCentStraightLine36m.expectedMonths1To35);
    expect(oddSl.lines[34]?.depreciationAmount).toBe(oracle.oddCentStraightLine36m.expectedMonths1To35);
    expect(oddSl.lines[35]?.depreciationAmount).toBe(oracle.oddCentStraightLine36m.expectedMonth36);
    expect(oddSl.totalDepreciation).toBe(oracle.oddCentStraightLine36m.expectedTotalDepreciation);
    expect(oddSl.finalNbv).toBe('0.00');

    const jpySummary = computeAssetDepreciationSchedule(oracle.jpyAsset, oracle.periods, 0);
    expect(jpySummary.lines[0]?.depreciationAmount).toBe(oracle.expectedP12Totals.jpyMonthlyMonths1To6);
    expect(jpySummary.lines[6]?.depreciationAmount).toBe(oracle.expectedP12Totals.jpyMonthlyMonth7);
    expect(jpySummary.lines[7]?.depreciationAmount).toBe('0');
    expect(jpySummary.totalDepreciation).toBe(oracle.expectedP12Totals.jpyTotalDepreciation);
    expect(jpySummary.finalNbv).toBe(oracle.expectedP12Totals.jpyFinalNbv);
  });

  it('compileCapexToDrivers compiles active PP&E balances and excludes pre-service and disposed periods', () => {
    expect(compileCapexToDrivers([], oracle.periods, 2, 'scen-1')).toEqual([]);

    const drivers = compileCapexToDrivers(oracle.assets, oracle.periods, 2, 'scen-1');
    expect(drivers.length).toBe(4);
    const depDriver = drivers.find((d) => d.accountCode === '6500');
    expect(depDriver?.periodOverrides?.['P01']).toBe('1000.00');
    expect(depDriver?.periodOverrides?.['P03']).toBe('5166.67');
    expect(depDriver?.periodOverrides?.['P11']).toBe('1000.00');

    const capexCashDriver = drivers.find((d) => d.accountCode === '1500');
    expect(capexCashDriver?.periodOverrides?.['P01']).toBe('-12000.00');
    expect(capexCashDriver?.periodOverrides?.['P03']).toBe('-50000.00');

    const grossDriver = drivers.find((d) => d.accountCode === '1510');
    expect(grossDriver?.periodOverrides?.['P01']).toBe('12000.00');
    expect(grossDriver?.periodOverrides?.['P03']).toBe('62000.00');
    expect(grossDriver?.periodOverrides?.['P10']).toBe('12000.00');
  });

  it('CapEx negative cases reject invalid salvage, disposal order, useful life, and currency scale', () => {
    const invalidAsset: CapexAssetInput = {
      id: 'inv-01',
      companyId: 'cmp-test',
      assetCode: 'AST-INV',
      description: 'Invalid salvage',
      assetClass: 'it_hardware',
      entityCode: '001',
      departmentCode: null,
      inServicePeriodCode: 'P01',
      usefulLifeMonths: 12,
      method: 'straight_line',
      costGross: '1000.00',
      salvageValue: '2000.00',
      accumDeprOpening: '0.00',
      disposalPeriodCode: null,
      disposalProceeds: '0.00',
    };

    expect(() => computeAssetDepreciationSchedule(invalidAsset, oracle.periods, 2)).toThrowError(CapexCoreError);
    expect(() =>
      computeAssetDepreciationSchedule({ ...invalidAsset, salvageValue: '100.00', inServicePeriodCode: 'P05', disposalPeriodCode: 'P03' }, oracle.periods, 2),
    ).toThrowError(CapexCoreError);
    expect(() =>
      computeAssetDepreciationSchedule({ ...invalidAsset, salvageValue: '0.00', usefulLifeMonths: 0 }, oracle.periods, 2),
    ).toThrowError(CapexCoreError);
    expect(() =>
      computeAssetDepreciationSchedule({ ...invalidAsset, salvageValue: '0.00' }, oracle.periods, 4),
    ).toThrowError(CapexCoreError);
  });
});
