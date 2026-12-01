import { describe, expect, it } from 'vitest';
import oracleData from '../../fixtures/oracles/profitability/profitability_oracle.json' with { type: 'json' };
import { add, money, round, serialize } from '../money/index.js';
import {
  evaluateDimensionalProfitability,
  matchAccountToPattern,
  ProfitabilityCoreError,
  type AllocationMethod,
  type DimensionSliceInput,
  type ResolvedAllocationRuleInput,
} from './profitability.js';

function createPrng(seedInit: number): () => number {
  let state = seedInit >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state;
  };
}

describe('/core/modules/profitability Dimensional Profitability (WI-0053A)', () => {
  it('matches golden USD odd-penny split oracle with largest-remainder allocation and zero orphan pennies', () => {
    const usd = oracleData.usdOddPennySplit;
    const report = evaluateDimensionalProfitability({
      dimensionType: 'project',
      currencyScale: 2,
      slices: usd.slices,
      rules: usd.rules as readonly ResolvedAllocationRuleInput[],
      glOverheadPoolTotal: '200.00',
    });

    expect(report.totalRevenue).toBe(usd.expected.totalRevenue);
    expect(report.totalDirectCost).toBe(usd.expected.totalDirectCost);
    expect(report.totalGrossContribution).toBe(usd.expected.totalGrossContribution);
    expect(report.totalPoolAmount).toBe(usd.expected.totalPoolAmount);
    expect(report.totalAllocatedOverhead).toBe(usd.expected.totalAllocatedOverhead);
    expect(report.totalNetContribution).toBe(usd.expected.totalNetContribution);
    expect(report.allocationTieOutDelta).toBe(usd.expected.allocationTieOutDelta);
    expect(report.tieOutValid).toBe(true);
    expect(report.glOverheadPoolTotal).toBe('200.00');
    expect(report.unallocatedGlOverhead).toBe('50.00');

    expect(report.rows.map((r) => r.dimensionValue)).toEqual([
      'PRJ-CYPRESS',
      'PRJ-ATLAS',
      'PRJ-BEACON',
    ]);

    for (const row of report.rows) {
      const exp = usd.expected.rowsByKey[row.dimensionValue as keyof typeof usd.expected.rowsByKey];
      expect(row.grossContribution).toBe(exp.grossContribution);
      expect(row.allocatedOverhead).toBe(exp.allocatedOverhead);
      expect(row.netContribution).toBe(exp.netContribution);
      expect(row.netMarginPct).toBe(exp.netMarginPct);
      expect(row.rank).toBe(exp.rank);
    }
  });

  it('supports 0-decimal JPY scale, zero-weight bucket isolation, and n/m margin when revenue is zero', () => {
    const jpy = oracleData.jpyZeroScaleCase;
    const report = evaluateDimensionalProfitability({
      dimensionType: 'customer',
      currencyScale: 0,
      slices: jpy.slices,
      rules: jpy.rules as readonly ResolvedAllocationRuleInput[],
    });

    expect(report.totalAllocatedOverhead).toBe(jpy.expected.totalAllocatedOverhead);
    expect(report.allocationTieOutDelta).toBe(jpy.expected.allocationTieOutDelta);
    expect(report.tieOutValid).toBe(true);

    const alpha = report.rows.find((r) => r.dimensionValue === 'CUST-ALPHA');
    const beta = report.rows.find((r) => r.dimensionValue === 'CUST-BETA');
    const gamma = report.rows.find((r) => r.dimensionValue === 'CUST-GAMMA');

    expect(alpha?.allocatedOverhead).toBe(jpy.expected.alphaOverhead);
    expect(beta?.allocatedOverhead).toBe(jpy.expected.betaOverhead);
    expect(gamma?.allocatedOverhead).toBe('0');
    expect(gamma?.netMarginPct).toBeNull();
    expect(gamma?.netMarginDisplay).toBe('n/m');
  });

  it('supports 3-decimal KWD scale and exact GL account/statement-line pattern matching', () => {
    expect(matchAccountToPattern('6210', 'pl.opex.ga', '62*')).toBe(true);
    expect(matchAccountToPattern('6210', 'pl.opex.ga', 'pl.opex.*')).toBe(true);
    expect(matchAccountToPattern('6210', 'pl.opex.ga', '63*')).toBe(false);
    expect(matchAccountToPattern('6210', 'pl.opex.ga', '6210')).toBe(true);

    const report = evaluateDimensionalProfitability({
      dimensionType: 'product',
      currencyScale: 3,
      slices: [
        { dimensionValue: 'SKU-1', revenue: '500.000', directCost: '100.000' },
        { dimensionValue: 'SKU-2', revenue: '500.000', directCost: '150.000' },
        { dimensionValue: 'SKU-3', revenue: '500.000', directCost: '200.000' },
      ],
      rules: [
        {
          ruleKey: 'kwd_equal',
          dimensionType: 'product',
          sourceAccountPattern: '*',
          allocationMethod: 'equal_weight',
          poolAmount: '1.000',
          active: true,
        },
      ],
    });

    expect(report.totalAllocatedOverhead).toBe('1.000');
    expect(report.allocationTieOutDelta).toBe('0.000');
    expect(report.tieOutValid).toBe(true);
  });

  it('rejects all-zero allocation weights cleanly with ALLOCATION_ZERO_WEIGHTS and zero silent fallbacks', () => {
    expect(() =>
      evaluateDimensionalProfitability({
        dimensionType: 'project',
        currencyScale: 2,
        slices: [
          { dimensionValue: 'P1', revenue: '0.00', directCost: '10.00', headcountWeight: '0' },
          { dimensionValue: 'P2', revenue: '0.00', directCost: '20.00', headcountWeight: '0' },
        ],
        rules: [
          {
            ruleKey: 'r1',
            dimensionType: 'project',
            sourceAccountPattern: '6*',
            allocationMethod: 'headcount_share',
            poolAmount: '250.00',
            active: true,
          },
        ],
      }),
    ).toThrow(ProfitabilityCoreError);

    try {
      evaluateDimensionalProfitability({
        dimensionType: 'project',
        currencyScale: 2,
        slices: [{ dimensionValue: 'P1', revenue: '0.00', directCost: '10.00' }],
        rules: [
          {
            ruleKey: 'r1',
            dimensionType: 'project',
            sourceAccountPattern: '6*',
            allocationMethod: 'revenue_share',
            poolAmount: '100.00',
            active: true,
          },
        ],
      });
    } catch (err) {
      expect(err).toBeInstanceOf(ProfitabilityCoreError);
      expect((err as ProfitabilityCoreError).code).toBe('ALLOCATION_ZERO_WEIGHTS');
    }
  });

  it('satisfies 10,000-case deterministic allocation sum tie-out law across currency scales 0, 2, 3', () => {
    const rng = createPrng(20261130);
    const scales: readonly (0 | 2 | 3)[] = [0, 2, 3];
    const methods: readonly AllocationMethod[] = [
      'revenue_share',
      'headcount_share',
      'equal_weight',
      'fixed_pct',
    ];

    for (let i = 0; i < 10_000; i += 1) {
      const scale = scales[rng() % 3]!;
      const method = methods[rng() % 4]!;
      const sliceCount = (rng() % 5) + 2;

      const slices: DimensionSliceInput[] = [];
      for (let s = 0; s < sliceCount; s += 1) {
        const revNum = (rng() % 50_000) + 1;
        const dcNum = rng() % revNum;
        const hcNum = (rng() % 100) + 1;
        slices.push({
          dimensionValue: `DIM-${String(s + 1)}`,
          revenue: `${String(revNum)}.${scale === 0 ? '0' : '50'.slice(0, scale).padEnd(scale, '0')}`.replace(/\.0$/, ''),
          directCost: String(dcNum),
          headcountWeight: String(hcNum),
          fixedPctWeight: String(hcNum),
        });
      }

      const divisor = scale === 0 ? 1 : scale === 2 ? 100 : 1000;
      const minorPool = (rng() % 900_000) + 1;
      const poolDecimal = round(money(String(minorPool)).div(divisor), scale, 'HALF_UP');
      const poolStr = serialize(poolDecimal, scale);

      const report = evaluateDimensionalProfitability({
        dimensionType: 'project',
        currencyScale: scale,
        slices,
        rules: [
          {
            ruleKey: 'prop_rule',
            dimensionType: 'project',
            sourceAccountPattern: '*',
            allocationMethod: method,
            poolAmount: poolStr,
            active: true,
          },
        ],
      });

      let rowOverheadSum = money('0');
      for (const row of report.rows) {
        rowOverheadSum = add(rowOverheadSum, money(row.allocatedOverhead));
      }
      expect(serialize(round(rowOverheadSum, scale, 'HALF_UP'), scale)).toBe(poolStr);
      expect(report.tieOutValid).toBe(true);
    }
  });
});
