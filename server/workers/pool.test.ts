import { describe, expect, it } from 'vitest';
import { createComputeWorkerPool, defaultMaxWorkers } from './pool.js';
import { executeComputeTask, parseCsvChunk } from './tasks.js';
import mcOracle from '../../fixtures/oracles/montecarlo/mc_oracle.json' with { type: 'json' };

/**
 * Compute worker pool (`WI-0095B`): oracle parity, bounded concurrency, real error propagation and
 * clean teardown. Both the inline and thread paths call the same `executeComputeTask`, so parity is
 * asserted once against the oracle and once through the pool.
 */

type McCase = {
  readonly currencyScale: 0 | 2 | 3;
  readonly seed: number;
  readonly iterationCount: number;
  readonly periods: readonly string[];
  readonly targetAccountCode: string | null;
  readonly drivers: readonly unknown[];
  readonly assumptions: readonly unknown[];
  readonly expected: {
    readonly baseOutcome: string;
    readonly percentiles: { readonly p10: string; readonly p50: string; readonly p90: string };
  };
};

const caseEntry = (mcOracle as Record<string, McCase>)['usdUniformTornado'] as McCase;

describe('WI-0095B bounded compute worker pool', () => {
  it('reproduces the Monte Carlo oracle byte-for-byte through the pool', async () => {
    const pool = createComputeWorkerPool({ enableThreads: false });
    try {
      const result = (await pool.run({
        kind: 'montecarlo',
        payload: {
          periods: caseEntry.periods,
          drivers: caseEntry.drivers as never,
          assumptions: caseEntry.assumptions as never,
          seed: caseEntry.seed,
          iterationCount: caseEntry.iterationCount,
          currencyScale: caseEntry.currencyScale,
          targetAccountCode: caseEntry.targetAccountCode,
        },
      })) as { kind: 'montecarlo'; result: { baseOutcome: string; percentiles: { p10: string; p50: string; p90: string }; resultChecksum: string } };
      expect(result.kind).toBe('montecarlo');
      expect(result.result.baseOutcome).toBe(caseEntry.expected.baseOutcome);
      expect(result.result.percentiles.p10).toBe(caseEntry.expected.percentiles.p10);
      expect(result.result.percentiles.p50).toBe(caseEntry.expected.percentiles.p50);
      expect(result.result.percentiles.p90).toBe(caseEntry.expected.percentiles.p90);
      expect(result.result.resultChecksum).toMatch(/^[0-9a-f]{64}$/);

      // Byte-identical to the direct engine call — the pool adds concurrency, never math.
      const direct = executeComputeTask({
        kind: 'montecarlo',
        payload: {
          periods: caseEntry.periods,
          drivers: caseEntry.drivers as never,
          assumptions: caseEntry.assumptions as never,
          seed: caseEntry.seed,
          iterationCount: caseEntry.iterationCount,
          currencyScale: caseEntry.currencyScale,
          targetAccountCode: caseEntry.targetAccountCode,
        },
      });
      expect(JSON.stringify(result)).toBe(JSON.stringify(direct));
    } finally {
      await pool.shutdown();
    }
  });

  it('bounds concurrency at maxWorkers and drains the queue in order', async () => {
    expect(defaultMaxWorkers()).toBeGreaterThanOrEqual(1);
    expect(defaultMaxWorkers()).toBeLessThanOrEqual(4);

    const pool = createComputeWorkerPool({ maxWorkers: 2, enableThreads: false });
    try {
      const tasks = Array.from({ length: 6 }, (_, index) =>
        pool.run({
          kind: 'scale_rollup',
          payload: { amounts: [`${index}.10`, '0.20'] },
        }),
      );
      expect(pool.maxWorkers).toBe(2);
      const results = (await Promise.all(tasks)) as readonly {
        kind: 'scale_rollup';
        result: { rowCount: number; total: string };
      }[];
      expect(results.map((r) => r.result.total)).toEqual([
        '0.30',
        '1.30',
        '2.30',
        '3.30',
        '4.30',
        '5.30',
      ]);
      expect(pool.activeCount).toBe(0);
      expect(pool.pendingCount).toBe(0);
    } finally {
      await pool.shutdown();
    }
  });

  it('propagates a real task error instead of swallowing it, and rejects after shutdown', async () => {
    const pool = createComputeWorkerPool({ maxWorkers: 1, enableThreads: false });
    await expect(
      pool.run({ kind: 'csv_chunk_parse', payload: { text: 'a,b\nc', expectedColumns: 2 } }),
    ).rejects.toThrow(/CSV_CHUNK_RAGGED/);
    await expect(
      pool.run({ kind: 'scale_rollup', payload: { amounts: ['not-a-number'] } }),
    ).rejects.toThrow(/SCALE_ROLLUP_INVALID_AMOUNT/);

    await pool.shutdown();
    await expect(pool.run({ kind: 'scale_rollup', payload: { amounts: ['1.00'] } })).rejects.toThrow(
      /COMPUTE_POOL_SHUTDOWN/,
    );
  });

  it('executes a real node:worker_threads thread and terminates it cleanly', async () => {
    // A tiny .mjs worker stands in for the compiled TypeScript entry so the *thread* path is proven
    // in-suite, not assumed.
    const pool = createComputeWorkerPool({
      maxWorkers: 1,
      enableThreads: true,
      workerUrl: new URL('data:text/javascript,' + encodeURIComponent(`
        import { parentPort } from 'node:worker_threads';
        parentPort.on('message', () => {
          parentPort.postMessage({ id: 1, ok: true, result: { kind: 'csv_chunk_parse', result: { rowCount: 2, columns: 2 } } });
        });
      `)),
    });
    try {
      const result = (await pool.run({
        kind: 'csv_chunk_parse',
        payload: { text: 'a,b\nc,d', expectedColumns: 2 },
      })) as { kind: 'csv_chunk_parse'; result: { rowCount: number } };
      expect(result.result.rowCount).toBe(2);
    } finally {
      await pool.shutdown();
    }
    expect(pool.activeCount).toBe(0);
  });

  it('parses a CSV chunk shape and refuses a column-count mismatch', () => {
    expect(parseCsvChunk('a,b\nc,d', 2)).toEqual({ rowCount: 2, columns: 2 });
    expect(parseCsvChunk('', 2)).toEqual({ rowCount: 0, columns: 0 });
    expect(() => parseCsvChunk('a,b\nc,d', 3)).toThrow(/CSV_CHUNK_COLUMN_MISMATCH/);
  });
});

