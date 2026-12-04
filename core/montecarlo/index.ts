import {
  add,
  compare,
  div,
  eq,
  fromMinorUnits,
  money,
  mul,
  round,
  serialize,
  STORAGE_SCALE,
  sub,
  sum,
  type Money,
} from '../money/index.js';
import {
  computeDriverPlan,
  type DriverDefinition,
  type DriverPlanResult,
} from '../planning/index.js';
import { canonicalJson, sha256Hex } from '../audit/index.js';

export type DistributionKind = 'uniform' | 'triangular' | 'normal';
export type AssumptionParameter = 'amount' | 'baseAmount' | 'ratePerPeriod' | 'ratio';

export interface AssumptionRangeInput {
  readonly driverKey: string;
  readonly parameter: AssumptionParameter;
  readonly distribution: DistributionKind;
  readonly minFactor: string;
  readonly modeFactor: string;
  readonly maxFactor: string;
  readonly stdDevFactor: string;
}

export interface SimulationPercentiles {
  readonly min: string;
  readonly p10: string;
  readonly p50: string;
  readonly p90: string;
  readonly max: string;
  readonly mean: string;
  readonly spreadP90P10: string;
}

export interface TornadoSensitivityRow {
  readonly driverKey: string;
  readonly accountCode: string;
  readonly assumptionLabel: string;
  readonly parameter: AssumptionParameter;
  readonly lowFactor: string;
  readonly highFactor: string;
  readonly lowOutput: string;
  readonly baseOutput: string;
  readonly highOutput: string;
  readonly swingRange: string;
}

export interface HistogramBucket {
  readonly bucketIndex: number;
  readonly fromInclusive: string;
  readonly toInclusive: string;
  readonly count: number;
}

export interface MonteCarloSimulationResult {
  readonly disclosure: 'Simulated Assumption Distribution';
  readonly seed: number;
  readonly iterationCount: number;
  readonly currencyScale: 0 | 2 | 3;
  readonly targetAccountCode: string | null;
  readonly baseOutcome: string;
  readonly percentiles: SimulationPercentiles;
  readonly tornadoRows: readonly TornadoSensitivityRow[];
  readonly histogramBuckets: readonly HistogramBucket[];
  readonly resultChecksum: string;
}

export class MonteCarloCoreError extends Error {
  readonly code = 'VALIDATION_FAILED';
  constructor(message: string) {
    super(message);
    this.name = 'MonteCarloCoreError';
  }
}

const MAX_ITERATIONS = 10000;
const MAX_SEED = 4294967295;
const TWO_POW_32 = fromMinorUnits(4294967296n, 0);
const UNIT_SCALE = 9;
const FACTOR_ONE = money('1');
const ZERO_MONEY = money('0');

/**
 * Deterministic 32-bit unsigned integer Mulberry32 PRNG (integer state arithmetic only).
 */
function createMulberry32(seedInt: number): () => number {
  let state = seedInt >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return (mixed ^ (mixed >>> 14)) >>> 0;
  };
}

function nextUnitDecimal(nextU32: () => number): Money {
  const uInt = BigInt(nextU32());
  const q = div(fromMinorUnits(uInt, 0), TWO_POW_32, UNIT_SCALE, 'DOWN');
  return q ?? ZERO_MONEY;
}

function sqrtDecimal(value: Money): Money {
  if (compare(value, ZERO_MONEY) <= 0) {
    return ZERO_MONEY;
  }
  const half = money('0.5');
  let guess = compare(value, FACTOR_ONE) >= 0 ? mul(value, half) : FACTOR_ONE;
  for (let step = 0; step < 16; step += 1) {
    const ratio = div(value, guess, 14, 'HALF_UP');
    if (ratio === null) break;
    const nextGuess = mul(add(guess, ratio), half);
    if (eq(nextGuess, guess)) break;
    guess = nextGuess;
  }
  return round(guess, 12, 'HALF_UP');
}

interface ParsedAssumption {
  readonly driverKey: string;
  readonly accountCode: string;
  readonly assumptionLabel: string;
  readonly parameter: AssumptionParameter;
  readonly distribution: DistributionKind;
  readonly minF: Money;
  readonly modeF: Money;
  readonly maxF: Money;
  readonly stdDevF: Money;
  readonly minFactorStr: string;
  readonly maxFactorStr: string;
}

function parseMoneyStrict(raw: string, field: string): Money {
  try {
    return money(raw);
  } catch {
    throw new MonteCarloCoreError(`INVALID_DECIMAL:${field}`);
  }
}

function validateParameterForDriver(driver: DriverDefinition, param: AssumptionParameter): void {
  if (driver.kind === 'fixed' && param === 'amount') return;
  if (driver.kind === 'growth_rate' && (param === 'baseAmount' || param === 'ratePerPeriod')) return;
  if (driver.kind === 'percent_of_account' && param === 'ratio') return;
  throw new MonteCarloCoreError(
    `INCOMPATIBLE_ASSUMPTION_PARAMETER:${driver.driverKey}:${driver.kind}:${param}`,
  );
}

function validateAndParseInputs(params: {
  readonly periods: readonly string[];
  readonly drivers: readonly DriverDefinition[];
  readonly assumptions: readonly AssumptionRangeInput[];
  readonly seed: number;
  readonly iterationCount: number;
  readonly currencyScale: 0 | 2 | 3;
}): {
  readonly driverByKey: ReadonlyMap<string, DriverDefinition>;
  readonly parsedAssumptions: readonly ParsedAssumption[];
} {
  if (!Number.isInteger(params.seed) || params.seed < 0 || params.seed > MAX_SEED) {
    throw new MonteCarloCoreError(`INVALID_SEED:${String(params.seed)}`);
  }
  if (
    !Number.isInteger(params.iterationCount) ||
    params.iterationCount < 1 ||
    params.iterationCount > MAX_ITERATIONS
  ) {
    throw new MonteCarloCoreError(`INVALID_ITERATION_COUNT:${String(params.iterationCount)}`);
  }
  if (params.periods.length === 0) {
    throw new MonteCarloCoreError('EMPTY_PERIODS');
  }
  if (params.drivers.length === 0) {
    throw new MonteCarloCoreError('EMPTY_DRIVERS');
  }
  if (params.assumptions.length === 0) {
    throw new MonteCarloCoreError('EMPTY_ASSUMPTIONS');
  }

  const driverByKey = new Map<string, DriverDefinition>();
  for (const d of params.drivers) {
    const key = d.driverKey.trim();
    if (!key) {
      throw new MonteCarloCoreError('EMPTY_DRIVER_KEY');
    }
    if (driverByKey.has(key)) {
      throw new MonteCarloCoreError(`DUPLICATE_DRIVER_KEY:${key}`);
    }
    driverByKey.set(key, d);
  }

  const seenPairs = new Set<string>();
  const parsedAssumptions: ParsedAssumption[] = [];

  for (const a of params.assumptions) {
    const dKey = a.driverKey.trim();
    const driver = driverByKey.get(dKey);
    if (!driver) {
      throw new MonteCarloCoreError(`UNKNOWN_ASSUMPTION_DRIVER:${dKey}`);
    }
    validateParameterForDriver(driver, a.parameter);

    const pairKey = `${dKey}::${a.parameter}`;
    if (seenPairs.has(pairKey)) {
      throw new MonteCarloCoreError(`DUPLICATE_ASSUMPTION:${pairKey}`);
    }
    seenPairs.add(pairKey);

    const minF = parseMoneyStrict(a.minFactor, `${pairKey}.minFactor`);
    const modeF = parseMoneyStrict(a.modeFactor, `${pairKey}.modeFactor`);
    const maxF = parseMoneyStrict(a.maxFactor, `${pairKey}.maxFactor`);
    const stdDevF = parseMoneyStrict(a.stdDevFactor, `${pairKey}.stdDevFactor`);

    if (compare(minF, maxF) > 0) {
      throw new MonteCarloCoreError(`INVERTED_BOUNDS:${pairKey}`);
    }
    if (compare(modeF, minF) < 0 || compare(modeF, maxF) > 0) {
      throw new MonteCarloCoreError(`MODE_OUT_OF_BOUNDS:${pairKey}`);
    }
    if (compare(stdDevF, ZERO_MONEY) < 0) {
      throw new MonteCarloCoreError(`NEGATIVE_STDDEV:${pairKey}`);
    }

    parsedAssumptions.push({
      driverKey: dKey,
      accountCode: driver.accountCode,
      assumptionLabel: driver.assumptionLabel,
      parameter: a.parameter,
      distribution: a.distribution,
      minF,
      modeF,
      maxF,
      stdDevF,
      minFactorStr: serialize(round(minF, STORAGE_SCALE, 'HALF_UP'), STORAGE_SCALE),
      maxFactorStr: serialize(round(maxF, STORAGE_SCALE, 'HALF_UP'), STORAGE_SCALE),
    });
  }

  return { driverByKey, parsedAssumptions };
}

function drawFactor(a: ParsedAssumption, nextU32: () => number): Money {
  if (eq(a.minF, a.maxF)) {
    return round(a.minF, STORAGE_SCALE, 'HALF_UP');
  }

  if (a.distribution === 'uniform') {
    const u = nextUnitDecimal(nextU32);
    const span = sub(a.maxF, a.minF);
    return round(add(a.minF, mul(u, span)), STORAGE_SCALE, 'HALF_UP');
  }

  if (a.distribution === 'triangular') {
    const u = nextUnitDecimal(nextU32);
    const span = sub(a.maxF, a.minF);
    const leftSpan = sub(a.modeF, a.minF);
    const rightSpan = sub(a.maxF, a.modeF);
    const split = div(leftSpan, span, 12, 'HALF_UP') ?? ZERO_MONEY;

    if (compare(u, split) < 0) {
      const radicand = mul(mul(u, span), leftSpan);
      return round(add(a.minF, sqrtDecimal(radicand)), STORAGE_SCALE, 'HALF_UP');
    }
    const complement = sub(FACTOR_ONE, u);
    const radicand = mul(mul(complement, span), rightSpan);
    return round(sub(a.maxF, sqrtDecimal(radicand)), STORAGE_SCALE, 'HALF_UP');
  }

  // Normal via bounded pure-Decimal Irwin-Hall(12): sum of 12 U[0,1) minus 6 -> mean 0, variance 1
  const draws: Money[] = [];
  for (let k = 0; k < 12; k += 1) {
    draws.push(nextUnitDecimal(nextU32));
  }
  const zScore = sub(sum(draws), money('6'));
  const candidate = add(a.modeF, mul(zScore, a.stdDevF));
  if (compare(candidate, a.minF) < 0) {
    return round(a.minF, STORAGE_SCALE, 'HALF_UP');
  }
  if (compare(candidate, a.maxF) > 0) {
    return round(a.maxF, STORAGE_SCALE, 'HALF_UP');
  }
  return round(candidate, STORAGE_SCALE, 'HALF_UP');
}

function scaleParam(raw: string, factor: Money): string {
  const scaled = round(mul(money(raw), factor), STORAGE_SCALE, 'HALF_UP');
  return serialize(scaled, STORAGE_SCALE);
}

function applyFactorToDriver(
  driver: DriverDefinition,
  parameter: AssumptionParameter,
  factor: Money,
): DriverDefinition {
  const overridesPart =
    driver.periodOverrides !== undefined ? { periodOverrides: driver.periodOverrides } : {};

  if (driver.kind === 'fixed' && parameter === 'amount') {
    return {
      kind: 'fixed',
      driverKey: driver.driverKey,
      accountCode: driver.accountCode,
      assumptionLabel: driver.assumptionLabel,
      amount: scaleParam(driver.amount, factor),
      ...overridesPart,
    };
  }
  if (driver.kind === 'growth_rate' && parameter === 'baseAmount') {
    return {
      kind: 'growth_rate',
      driverKey: driver.driverKey,
      accountCode: driver.accountCode,
      assumptionLabel: driver.assumptionLabel,
      baseAmount: scaleParam(driver.baseAmount, factor),
      ratePerPeriod: driver.ratePerPeriod,
      ...overridesPart,
    };
  }
  if (driver.kind === 'growth_rate' && parameter === 'ratePerPeriod') {
    return {
      kind: 'growth_rate',
      driverKey: driver.driverKey,
      accountCode: driver.accountCode,
      assumptionLabel: driver.assumptionLabel,
      baseAmount: driver.baseAmount,
      ratePerPeriod: scaleParam(driver.ratePerPeriod, factor),
      ...overridesPart,
    };
  }
  if (driver.kind === 'percent_of_account' && parameter === 'ratio') {
    return {
      kind: 'percent_of_account',
      driverKey: driver.driverKey,
      accountCode: driver.accountCode,
      assumptionLabel: driver.assumptionLabel,
      sourceAccountCode: driver.sourceAccountCode,
      ratio: scaleParam(driver.ratio, factor),
      ...overridesPart,
    };
  }
  return driver;
}

function extractOutcome(plan: DriverPlanResult, targetAccountCode: string | null): Money {
  if (targetAccountCode !== null) {
    const val = plan.totalsByAccount[targetAccountCode];
    if (val === undefined) {
      throw new MonteCarloCoreError(`UNKNOWN_TARGET_ACCOUNT:${targetAccountCode}`);
    }
    return money(val);
  }
  return money(plan.grandTotal);
}

function computeLinearPercentile(
  sorted: readonly Money[],
  pct: number,
  currencyScale: 0 | 2 | 3,
): Money {
  const count = sorted.length;
  if (count === 1) {
    return round(sorted[0]!, currencyScale, 'HALF_UP');
  }
  const scaled = (count - 1) * pct;
  const loIdx = Math.trunc(scaled / 100);
  const rem = scaled % 100;
  const hiIdx = rem === 0 ? loIdx : loIdx + 1;
  const loVal = sorted[loIdx]!;
  const hiVal = sorted[hiIdx]!;
  if (rem === 0) {
    return round(loVal, currencyScale, 'HALF_UP');
  }
  const interp = div(mul(sub(hiVal, loVal), String(rem)), money('100'), currencyScale, 'HALF_UP')!;
  return round(add(loVal, interp), currencyScale, 'HALF_UP');
}

function buildHistogramBuckets(
  sorted: readonly Money[],
  currencyScale: 0 | 2 | 3,
): readonly HistogramBucket[] {
  const minVal = round(sorted[0]!, currencyScale, 'HALF_UP');
  const maxVal = round(sorted[sorted.length - 1]!, currencyScale, 'HALF_UP');

  if (eq(minVal, maxVal)) {
    return [
      {
        bucketIndex: 0,
        fromInclusive: serialize(minVal, currencyScale),
        toInclusive: serialize(maxVal, currencyScale),
        count: sorted.length,
      },
    ];
  }

  const bucketCount = 5;
  const span = sub(maxVal, minVal);
  const width = div(span, money(String(bucketCount)), STORAGE_SCALE, 'HALF_UP') ?? span;
  const edges: Money[] = [minVal];
  for (let b = 1; b < bucketCount; b += 1) {
    edges.push(round(add(minVal, mul(width, String(b))), currencyScale, 'HALF_UP'));
  }
  edges.push(maxVal);

  const counts = new Array<number>(bucketCount).fill(0);
  for (const val of sorted) {
    let placed = false;
    for (let b = 0; b < bucketCount - 1; b += 1) {
      if (compare(val, edges[b + 1]!) < 0) {
        counts[b] = (counts[b] ?? 0) + 1;
        placed = true;
        break;
      }
    }
    if (!placed) {
      counts[bucketCount - 1] = (counts[bucketCount - 1] ?? 0) + 1;
    }
  }

  return counts.map((count, idx) => ({
    bucketIndex: idx,
    fromInclusive: serialize(edges[idx]!, currencyScale),
    toInclusive: serialize(edges[idx + 1]!, currencyScale),
    count,
  }));
}

/**
 * Pure seeded deterministic Monte Carlo simulation + Tornado driver sensitivity ranker.
 * All forward projections evaluate through `/core/planning#computeDriverPlan` (§2.4).
 */
export function runMonteCarloSimulation(params: {
  readonly periods: readonly string[];
  readonly drivers: readonly DriverDefinition[];
  readonly assumptions: readonly AssumptionRangeInput[];
  readonly seed: number;
  readonly iterationCount: number;
  readonly currencyScale?: 0 | 2 | 3;
  readonly targetAccountCode?: string | null;
}): MonteCarloSimulationResult {
  const currencyScale: 0 | 2 | 3 = params.currencyScale ?? 2;
  const targetAccountCode =
    params.targetAccountCode !== undefined &&
    params.targetAccountCode !== null &&
    params.targetAccountCode.trim().length > 0
      ? params.targetAccountCode.trim()
      : null;

  const { parsedAssumptions } = validateAndParseInputs({
    periods: params.periods,
    drivers: params.drivers,
    assumptions: params.assumptions,
    seed: params.seed,
    iterationCount: params.iterationCount,
    currencyScale,
  });

  const basePlan = computeDriverPlan({
    periods: params.periods,
    drivers: params.drivers,
    currencyScale,
  });
  if (!basePlan.ok) {
    throw new MonteCarloCoreError(`PLANNING_ENGINE_FAILED:${basePlan.issues.join(';')}`);
  }

  const baseOutcomeMoney = extractOutcome(basePlan, targetAccountCode);
  const baseOutcomeStr = serialize(round(baseOutcomeMoney, currencyScale, 'HALF_UP'), currencyScale);

  const nextU32 = createMulberry32(params.seed);
  const outcomes: Money[] = [];

  for (let iterIdx = 0; iterIdx < params.iterationCount; iterIdx += 1) {
    const factorsByKey = new Map<string, readonly { param: AssumptionParameter; factor: Money }[]>();
    for (const a of parsedAssumptions) {
      const f = drawFactor(a, nextU32);
      const existing = factorsByKey.get(a.driverKey) ?? [];
      factorsByKey.set(a.driverKey, [...existing, { param: a.parameter, factor: f }]);
    }

    const perturbedDrivers = params.drivers.map((drv) => {
      const adjustments = factorsByKey.get(drv.driverKey.trim());
      if (!adjustments) return drv;
      let nextDrv = drv;
      for (const adj of adjustments) {
        nextDrv = applyFactorToDriver(nextDrv, adj.param, adj.factor);
      }
      return nextDrv;
    });

    const iterPlan = computeDriverPlan({
      periods: params.periods,
      drivers: perturbedDrivers,
      currencyScale,
    });
    if (!iterPlan.ok) {
      throw new MonteCarloCoreError(`PLANNING_ENGINE_FAILED:${iterPlan.issues.join(';')}`);
    }
    outcomes.push(extractOutcome(iterPlan, targetAccountCode));
  }

  const sorted = [...outcomes].sort((a, b) => compare(a, b));
  const minMoney = round(sorted[0]!, currencyScale, 'HALF_UP');
  const maxMoney = round(sorted[sorted.length - 1]!, currencyScale, 'HALF_UP');
  const p10Money = computeLinearPercentile(sorted, 10, currencyScale);
  const p50Money = computeLinearPercentile(sorted, 50, currencyScale);
  const p90Money = computeLinearPercentile(sorted, 90, currencyScale);
  const meanMoney =
    div(sum(outcomes), money(String(params.iterationCount)), currencyScale, 'HALF_UP') ??
    ZERO_MONEY;
  const spreadMoney = round(sub(p90Money, p10Money), currencyScale, 'HALF_UP');

  const percentiles: SimulationPercentiles = {
    min: serialize(minMoney, currencyScale),
    p10: serialize(p10Money, currencyScale),
    p50: serialize(p50Money, currencyScale),
    p90: serialize(p90Money, currencyScale),
    max: serialize(maxMoney, currencyScale),
    mean: serialize(meanMoney, currencyScale),
    spreadP90P10: serialize(spreadMoney, currencyScale),
  };

  // Single-driver Tornado sensitivity (each assumption min vs max holding all other drivers at baseline)
  const tornadoWithRange: { readonly row: TornadoSensitivityRow; readonly rangeMoney: Money }[] = [];
  for (const a of parsedAssumptions) {
    const lowDrivers = params.drivers.map((d) =>
      d.driverKey.trim() === a.driverKey ? applyFactorToDriver(d, a.parameter, a.minF) : d,
    );
    const highDrivers = params.drivers.map((d) =>
      d.driverKey.trim() === a.driverKey ? applyFactorToDriver(d, a.parameter, a.maxF) : d,
    );

    const lowPlan = computeDriverPlan({
      periods: params.periods,
      drivers: lowDrivers,
      currencyScale,
    });
    const highPlan = computeDriverPlan({
      periods: params.periods,
      drivers: highDrivers,
      currencyScale,
    });
    if (!lowPlan.ok || !highPlan.ok) {
      throw new MonteCarloCoreError(`TORNADO_EVALUATION_FAILED:${a.driverKey}`);
    }

    const lowOut = round(extractOutcome(lowPlan, targetAccountCode), currencyScale, 'HALF_UP');
    const highOut = round(extractOutcome(highPlan, targetAccountCode), currencyScale, 'HALF_UP');
    const swingMoney =
      compare(highOut, lowOut) >= 0
        ? round(sub(highOut, lowOut), currencyScale, 'HALF_UP')
        : round(sub(lowOut, highOut), currencyScale, 'HALF_UP');

    tornadoWithRange.push({
      rangeMoney: swingMoney,
      row: {
        driverKey: a.driverKey,
        accountCode: a.accountCode,
        assumptionLabel: a.assumptionLabel,
        parameter: a.parameter,
        lowFactor: a.minFactorStr,
        highFactor: a.maxFactorStr,
        lowOutput: serialize(lowOut, currencyScale),
        baseOutput: baseOutcomeStr,
        highOutput: serialize(highOut, currencyScale),
        swingRange: serialize(swingMoney, currencyScale),
      },
    });
  }

  tornadoWithRange.sort((left, right) => {
    const cmp = compare(right.rangeMoney, left.rangeMoney);
    if (cmp !== 0) return cmp;
    if (left.row.driverKey !== right.row.driverKey) {
      return left.row.driverKey < right.row.driverKey ? -1 : 1;
    }
    return left.row.parameter < right.row.parameter ? -1 : left.row.parameter > right.row.parameter ? 1 : 0;
  });

  const tornadoRows = tornadoWithRange.map((item) => item.row);
  const histogramBuckets = buildHistogramBuckets(sorted, currencyScale);

  const checksumPayload = {
    seed: params.seed,
    iterationCount: params.iterationCount,
    currencyScale,
    targetAccountCode,
    baseOutcome: baseOutcomeStr,
    percentiles,
    tornadoRows,
    assumptions: parsedAssumptions.map((a) => ({
      driverKey: a.driverKey,
      parameter: a.parameter,
      distribution: a.distribution,
      minFactor: a.minFactorStr,
      maxFactor: a.maxFactorStr,
    })),
  };

  return {
    disclosure: 'Simulated Assumption Distribution',
    seed: params.seed,
    iterationCount: params.iterationCount,
    currencyScale,
    targetAccountCode,
    baseOutcome: baseOutcomeStr,
    percentiles,
    tornadoRows,
    histogramBuckets,
    resultChecksum: sha256Hex(canonicalJson(checksumPayload)),
  };
}
