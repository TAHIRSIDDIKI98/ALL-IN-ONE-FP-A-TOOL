import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MonteCarloCoreError,
  runMonteCarloSimulation,
  type AssumptionRangeInput,
} from './index.js';
import type { DriverDefinition } from '../planning/index.js';

interface McOracleCase {
  readonly currencyScale: 0 | 2 | 3;
  readonly seed: number;
  readonly iterationCount: number;
  readonly periods: readonly string[];
  readonly targetAccountCode: string | null;
  readonly drivers: readonly DriverDefinition[];
  readonly assumptions: readonly AssumptionRangeInput[];
  readonly expected: {
    readonly disclosure: 'Simulated Assumption Distribution';
    readonly baseOutcome: string;
    readonly percentiles: {
      readonly min: string;
      readonly p10: string;
      readonly p50: string;
      readonly p90: string;
      readonly max: string;
      readonly mean: string;
      readonly spreadP90P10: string;
    };
    readonly tornadoRows: readonly {
      readonly driverKey: string;
      readonly accountCode: string;
      readonly assumptionLabel: string;
      readonly parameter: string;
      readonly lowFactor: string;
      readonly highFactor: string;
      readonly lowOutput: string;
      readonly baseOutput: string;
      readonly highOutput: string;
      readonly swingRange: string;
    }[];
  };
}

interface McOracleFile {
  readonly usdUniformTornado: McOracleCase;
  readonly jpyNormalZeroDecimal: McOracleCase;
  readonly triangularWithDependentDriver: McOracleCase;
}

const oracle: McOracleFile = JSON.parse(
  readFileSync(join(process.cwd(), 'fixtures', 'oracles', 'montecarlo', 'mc_oracle.json'), 'utf8'),
);

describe('WI-0060A Pure Monte Carlo & Tornado Sensitivity Kernel (/core/montecarlo)', () => {
  it('ties cent-for-cent to USD uniform + Tornado sensitivity oracle and reproduces identical checksum for same seed', () => {
    const c = oracle.usdUniformTornado;
    const first = runMonteCarloSimulation({
      periods: c.periods,
      drivers: c.drivers,
      assumptions: c.assumptions,
      seed: c.seed,
      iterationCount: c.iterationCount,
      currencyScale: c.currencyScale,
      targetAccountCode: c.targetAccountCode,
    });

    expect(first.disclosure).toBe(c.expected.disclosure);
    expect(first.baseOutcome).toBe(c.expected.baseOutcome);
    expect(first.percentiles).toEqual(c.expected.percentiles);
    expect(first.tornadoRows).toEqual(c.expected.tornadoRows);
    expect(first.histogramBuckets.reduce((acc, b) => acc + b.count, 0)).toBe(c.iterationCount);
    expect(first.resultChecksum).toMatch(/^[0-9a-f]{64}$/);

    // Identical seed produces byte-identical distribution and checksum; different seed diverges
    const replay = runMonteCarloSimulation({
      periods: [...c.periods],
      drivers: structuredClone(c.drivers),
      assumptions: structuredClone(c.assumptions),
      seed: c.seed,
      iterationCount: c.iterationCount,
      currencyScale: c.currencyScale,
      targetAccountCode: c.targetAccountCode,
    });
    expect(replay.resultChecksum).toBe(first.resultChecksum);

    const shiftedSeed = runMonteCarloSimulation({
      periods: c.periods,
      drivers: c.drivers,
      assumptions: c.assumptions,
      seed: c.seed + 1,
      iterationCount: c.iterationCount,
      currencyScale: c.currencyScale,
      targetAccountCode: c.targetAccountCode,
    });
    expect(shiftedSeed.resultChecksum).not.toBe(first.resultChecksum);
  });

  it('evaluates JPY 0-decimal normal Irwin-Hall and triangular downstream percent_of_account propagation to exact oracle', () => {
    const jpy = oracle.jpyNormalZeroDecimal;
    const jpyOut = runMonteCarloSimulation({
      periods: jpy.periods,
      drivers: jpy.drivers,
      assumptions: jpy.assumptions,
      seed: jpy.seed,
      iterationCount: jpy.iterationCount,
      currencyScale: jpy.currencyScale,
      targetAccountCode: jpy.targetAccountCode,
    });
    expect(jpyOut.baseOutcome).toBe(jpy.expected.baseOutcome);
    expect(jpyOut.percentiles).toEqual(jpy.expected.percentiles);
    expect(jpyOut.tornadoRows).toEqual(jpy.expected.tornadoRows);

    const tri = oracle.triangularWithDependentDriver;
    const triOut = runMonteCarloSimulation({
      periods: tri.periods,
      drivers: tri.drivers,
      assumptions: tri.assumptions,
      seed: tri.seed,
      iterationCount: tri.iterationCount,
      currencyScale: tri.currencyScale,
      targetAccountCode: tri.targetAccountCode,
    });
    expect(triOut.baseOutcome).toBe(tri.expected.baseOutcome);
    expect(triOut.percentiles).toEqual(tri.expected.percentiles);
    expect(triOut.tornadoRows).toEqual(tri.expected.tornadoRows);
  });

  it('collapses zero-volatility distributions cleanly to a single deterministic outcome with zero spread', () => {
    const out = runMonteCarloSimulation({
      periods: ['2026-01'],
      drivers: [
        {
          kind: 'fixed',
          driverKey: 'rev.flat',
          accountCode: 'pl.revenue.flat',
          assumptionLabel: 'Flat Revenue',
          amount: '1200.00',
        },
      ],
      assumptions: [
        {
          driverKey: 'rev.flat',
          parameter: 'amount',
          distribution: 'triangular',
          minFactor: '1.000000',
          modeFactor: '1.000000',
          maxFactor: '1.000000',
          stdDevFactor: '0.000000',
        },
      ],
      seed: 0,
      iterationCount: 25,
      currencyScale: 2,
    });

    expect(out.baseOutcome).toBe('1200.00');
    expect(out.percentiles).toEqual({
      min: '1200.00',
      p10: '1200.00',
      p50: '1200.00',
      p90: '1200.00',
      max: '1200.00',
      mean: '1200.00',
      spreadP90P10: '0.00',
    });
    expect(out.histogramBuckets).toEqual([
      { bucketIndex: 0, fromInclusive: '1200.00', toInclusive: '1200.00', count: 25 },
    ]);
    expect(out.tornadoRows[0]?.swingRange).toBe('0.00');
  });

  it('rejects invalid seeds, iteration bounds, inverted assumption bounds, unknown drivers, incompatible params, and planning cycles', () => {
    const validDriver: DriverDefinition = {
      kind: 'fixed',
      driverKey: 'rev.product',
      accountCode: 'pl.revenue.product',
      assumptionLabel: 'Product Revenue',
      amount: '1000.00',
    };
    const validAssumption: AssumptionRangeInput = {
      driverKey: 'rev.product',
      parameter: 'amount',
      distribution: 'uniform',
      minFactor: '0.900000',
      modeFactor: '1.000000',
      maxFactor: '1.100000',
      stdDevFactor: '0.050000',
    };

    expect(() =>
      runMonteCarloSimulation({
        periods: ['2026-01'],
        drivers: [validDriver],
        assumptions: [validAssumption],
        seed: -1,
        iterationCount: 10,
      }),
    ).toThrow(MonteCarloCoreError);

    expect(() =>
      runMonteCarloSimulation({
        periods: ['2026-01'],
        drivers: [validDriver],
        assumptions: [validAssumption],
        seed: 42,
        iterationCount: 10001,
      }),
    ).toThrow(/INVALID_ITERATION_COUNT/);

    expect(() =>
      runMonteCarloSimulation({
        periods: [],
        drivers: [validDriver],
        assumptions: [validAssumption],
        seed: 42,
        iterationCount: 10,
      }),
    ).toThrow(/EMPTY_PERIODS/);

    expect(() =>
      runMonteCarloSimulation({
        periods: ['2026-01'],
        drivers: [validDriver],
        assumptions: [{ ...validAssumption, driverKey: 'missing.key' }],
        seed: 42,
        iterationCount: 10,
      }),
    ).toThrow(/UNKNOWN_ASSUMPTION_DRIVER/);

    expect(() =>
      runMonteCarloSimulation({
        periods: ['2026-01'],
        drivers: [validDriver],
        assumptions: [{ ...validAssumption, minFactor: '1.300000', maxFactor: '1.100000' }],
        seed: 42,
        iterationCount: 10,
      }),
    ).toThrow(/INVERTED_BOUNDS/);

    expect(() =>
      runMonteCarloSimulation({
        periods: ['2026-01'],
        drivers: [validDriver],
        assumptions: [{ ...validAssumption, modeFactor: '1.500000' }],
        seed: 42,
        iterationCount: 10,
      }),
    ).toThrow(/MODE_OUT_OF_BOUNDS/);

    expect(() =>
      runMonteCarloSimulation({
        periods: ['2026-01'],
        drivers: [validDriver],
        assumptions: [{ ...validAssumption, stdDevFactor: '-0.050000' }],
        seed: 42,
        iterationCount: 10,
      }),
    ).toThrow(/NEGATIVE_STDDEV/);

    expect(() =>
      runMonteCarloSimulation({
        periods: ['2026-01'],
        drivers: [validDriver],
        assumptions: [{ ...validAssumption, parameter: 'ratio' }],
        seed: 42,
        iterationCount: 10,
      }),
    ).toThrow(/INCOMPATIBLE_ASSUMPTION_PARAMETER/);

    expect(() =>
      runMonteCarloSimulation({
        periods: ['2026-01'],
        drivers: [
          validDriver,
          {
            kind: 'percent_of_account',
            driverKey: 'cycle.a',
            accountCode: 'acc.a',
            assumptionLabel: 'Cycle A',
            sourceAccountCode: 'acc.b',
            ratio: '0.50',
          },
          {
            kind: 'percent_of_account',
            driverKey: 'cycle.b',
            accountCode: 'acc.b',
            assumptionLabel: 'Cycle B',
            sourceAccountCode: 'acc.a',
            ratio: '0.50',
          },
        ],
        assumptions: [validAssumption],
        seed: 42,
        iterationCount: 10,
      }),
    ).toThrow(/PLANNING_ENGINE_FAILED/);
  });
});
