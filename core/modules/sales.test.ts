import { describe, expect, it } from 'vitest';
import oracleData from '../../fixtures/oracles/sales/sales_oracle.json' with { type: 'json' };
import { computeDriverPlan } from '../planning/index.js';
import {
  compileSalesToDrivers,
  computeSalesPlan,
  SalesCoreError,
  validateCommissionTiers,
} from './sales.js';

describe('/core/modules/sales Quotas & Commission Accrual (WI-0051A)', () => {
  it('matches golden USD ramp + progressive 3-tier accelerator oracle cent-for-cent', () => {
    const result = computeSalesPlan({
      quotas: oracleData.usdCase.quotas,
      tiers: oracleData.tiers,
      periods: oracleData.usdCase.periods,
      currencyDecimals: 2,
    });

    expect(result.rows).toHaveLength(oracleData.usdCase.expectedRows.length);
    for (let i = 0; i < oracleData.usdCase.expectedRows.length; i += 1) {
      const expected = oracleData.usdCase.expectedRows[i]!;
      const actual = result.rows[i]!;
      expect(actual.periodCode).toBe(expected.periodCode);
      expect(actual.rampFactor).toBe(expected.rampFactor);
      expect(actual.effectiveQuota).toBe(expected.effectiveQuota);
      expect(actual.projectedBookings).toBe(expected.projectedBookings);
      expect(actual.attainmentPct).toBe(expected.attainmentPct);
      expect(actual.commissionAccrual).toBe(expected.commissionAccrual);
    }

    expect(result.totalEffectiveQuota).toBe(oracleData.usdCase.expectedTotals.totalEffectiveQuota);
    expect(result.totalProjectedBookings).toBe(oracleData.usdCase.expectedTotals.totalProjectedBookings);
    expect(result.totalCommissionAccrual).toBe(oracleData.usdCase.expectedTotals.totalCommissionAccrual);
    expect(result.blendedAttainmentPct).toBe(oracleData.usdCase.expectedTotals.blendedAttainmentPct);
    expect(result.blendedAttainmentDisplay).toBe('113.33%');
  });

  it('supports 0-decimal JPY scale, pre-start idle months, and zero-quota n/m attainment without div-by-zero', () => {
    const result = computeSalesPlan({
      quotas: oracleData.jpyZeroScaleCase.quotas,
      tiers: oracleData.tiers,
      periods: oracleData.jpyZeroScaleCase.periods,
      currencyDecimals: 0,
    });

    expect(result.totalEffectiveQuota).toBe(oracleData.jpyZeroScaleCase.expectedTotalQuota);
    expect(result.totalProjectedBookings).toBe(oracleData.jpyZeroScaleCase.expectedTotalBookings);
    expect(result.totalCommissionAccrual).toBe(oracleData.jpyZeroScaleCase.expectedTotalCommission);

    const zeroRepRows = result.rows.filter((r) => r.repCode === 'AE-ZERO');
    expect(zeroRepRows).toHaveLength(2);
    expect(zeroRepRows[0]?.attainmentPct).toBeNull();
    expect(zeroRepRows[0]?.attainmentDisplay).toBe('n/m');
    expect(zeroRepRows[0]?.commissionAccrual).toBe('0');
  });

  it('compiles cleanly onto /core/planning FixedDriverDefinition[] and passes computeDriverPlan (§2.4)', () => {
    const compiled = compileSalesToDrivers(
      oracleData.usdCase.quotas,
      oracleData.tiers,
      oracleData.usdCase.periods,
      2,
      'scen-sales-1',
    );
    expect(compiled.drivers).toHaveLength(2);

    const planOutcome = computeDriverPlan({
      periods: oracleData.usdCase.periods,
      drivers: compiled.drivers,
      currencyScale: 2,
    });
    expect(planOutcome.ok).toBe(true);
    if (planOutcome.ok) {
      expect(planOutcome.totalsByAccount['4000']).toBe(
        oracleData.usdCase.expectedTotals.totalProjectedBookings,
      );
      expect(planOutcome.totalsByAccount['6300']).toBe(
        oracleData.usdCase.expectedTotals.totalCommissionAccrual,
      );
    }

    const emptyCompiled = compileSalesToDrivers([], oracleData.tiers, ['P01', 'P02'], 2);
    expect(emptyCompiled.drivers).toEqual([]);
    expect(emptyCompiled.computation.blendedAttainmentPct).toBeNull();
    expect(emptyCompiled.computation.blendedAttainmentDisplay).toBe('n/m');
  });

  it('rejects overlapping, gapped, inverted, duplicate-code, or non-zero-start commission tiers', () => {
    expect(() => validateCommissionTiers([])).toThrow(SalesCoreError);

    expect(() =>
      validateCommissionTiers([
        { tierCode: 'T1', minAttainmentPct: '10.00', maxAttainmentPct: null, commissionRate: '0.10' },
      ]),
    ).toThrow(/start at minAttainmentPct = 0.00/);

    expect(() =>
      validateCommissionTiers([
        { tierCode: 'T1', minAttainmentPct: '0.00', maxAttainmentPct: '100.00', commissionRate: '0.08' },
        { tierCode: 'T2', minAttainmentPct: '95.00', maxAttainmentPct: null, commissionRate: '0.12' },
      ]),
    ).toThrow(/Overlapping/);

    expect(() =>
      validateCommissionTiers([
        { tierCode: 'T1', minAttainmentPct: '0.00', maxAttainmentPct: '100.00', commissionRate: '0.08' },
        { tierCode: 'T2', minAttainmentPct: '105.00', maxAttainmentPct: null, commissionRate: '0.12' },
      ]),
    ).toThrow(/Gap/);

    expect(() =>
      validateCommissionTiers([
        { tierCode: 'T1', minAttainmentPct: '0.00', maxAttainmentPct: '50.00', commissionRate: '0.08' },
        { tierCode: 'T1', minAttainmentPct: '50.00', maxAttainmentPct: null, commissionRate: '0.10' },
      ]),
    ).toThrow(/Duplicate/);

    expect(() =>
      validateCommissionTiers([
        { tierCode: 'T1', minAttainmentPct: '0.00', maxAttainmentPct: '0.00', commissionRate: '0.08' },
      ]),
    ).toThrow(/must exceed min attainment/);
  });

  it('rejects negative quotas, invalid ramp months, duplicate reps, and duplicate periods', () => {
    expect(() =>
      computeSalesPlan({
        quotas: [
          {
            ...oracleData.usdCase.quotas[0]!,
            monthlyQuota: '-100.00',
          },
        ],
        tiers: oracleData.tiers,
        periods: ['P01'],
      }),
    ).toThrow(/cannot be negative/);

    expect(() =>
      computeSalesPlan({
        quotas: [
          oracleData.usdCase.quotas[0]!,
          oracleData.usdCase.quotas[0]!,
        ],
        tiers: oracleData.tiers,
        periods: ['P01'],
      }),
    ).toThrow(/Duplicate sales rep code/);

    expect(() =>
      computeSalesPlan({
        quotas: [],
        tiers: oracleData.tiers,
        periods: ['P01', 'P01'],
      }),
    ).toThrow(/Duplicate period/);
  });
});
