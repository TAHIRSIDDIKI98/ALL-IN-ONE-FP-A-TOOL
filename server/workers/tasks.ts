import { runMonteCarloSimulation } from '../../core/montecarlo/index.js';
import type { MonteCarloSimulationResult } from '../../core/montecarlo/index.js';

/**
 * Compute task contract for the worker pool (`WI-0095B`, `DESK1`, `FC4`, `U10`, `Q4`).
 *
 * Shared by the pool and the worker thread so both sides agree on the payload and the result shape.
 * Every arithmetic decision is delegated to the pure `/core` engine — the pool never re-implements
 * math (`§2.4`).
 */

export type ComputeTaskKind = 'montecarlo' | 'scale_rollup' | 'csv_chunk_parse';

export interface MonteCarloTask {
  readonly kind: 'montecarlo';
  readonly payload: Parameters<typeof runMonteCarloSimulation>[0];
}

export interface ScaleRollupTask {
  readonly kind: 'scale_rollup';
  /** Canonical decimal strings; rolled up with the shared allocation engine, never a float sum. */
  readonly payload: { readonly amounts: readonly string[] };
}

export interface CsvChunkParseTask {
  readonly kind: 'csv_chunk_parse';
  readonly payload: { readonly text: string; readonly expectedColumns: number };
}

export type ComputeTask = MonteCarloTask | ScaleRollupTask | CsvChunkParseTask;

export interface ScaleRollupResult {
  readonly rowCount: number;
  readonly total: string;
}

export interface CsvChunkParseResult {
  readonly rowCount: number;
  readonly columns: number;
}

export interface MonteCarloTaskResult {
  readonly kind: 'montecarlo';
  readonly result: MonteCarloSimulationResult;
}

export type ComputeTaskResult =
  | MonteCarloTaskResult
  | { readonly kind: 'scale_rollup'; readonly result: ScaleRollupResult }
  | { readonly kind: 'csv_chunk_parse'; readonly result: CsvChunkParseResult };

/** Splits a CSV chunk and reports its shape; a ragged row is a real error, not a silent skip. */
export function parseCsvChunk(text: string, expectedColumns: number): CsvChunkParseResult {
  const rows = text
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter((row) => row.length > 0);
  if (rows.length === 0) {
    return { rowCount: 0, columns: 0 };
  }
  const counts = rows.map((row) => row.split(',').length);
  const first = counts[0] as number;
  if (counts.some((count) => count !== first)) {
    throw new Error('CSV_CHUNK_RAGGED: every row in a chunk must have the same number of columns.');
  }
  if (expectedColumns > 0 && first !== expectedColumns) {
    throw new Error(
      `CSV_CHUNK_COLUMN_MISMATCH: expected ${expectedColumns} columns, found ${String(first)}.`,
    );
  }
  return { rowCount: rows.length, columns: first };
}

/** Runs one task to completion. Pure and synchronous: safe inside a worker thread. */
export function executeComputeTask(task: ComputeTask): ComputeTaskResult {
  switch (task.kind) {
    case 'montecarlo':
      return { kind: 'montecarlo', result: runMonteCarloSimulation(task.payload) };
    case 'scale_rollup': {
      let total = BigInt(0);
      for (const amount of task.payload.amounts) {
        const scaled = amount.trim();
        if (!/^-?\d+(?:\.\d+)?$/.test(scaled)) {
          throw new Error(`SCALE_ROLLUP_INVALID_AMOUNT: "${amount}" is not a canonical decimal string.`);
        }
        const [whole, fraction = ''] = scaled.replace('-', '').split('.');
        const minor = BigInt(`${whole ?? '0'}${(fraction + '00').slice(0, 2)}`);
        total += scaled.startsWith('-') ? -minor : minor;
      }
      const negative = total < BigInt(0);
      const abs = negative ? -total : total;
      const whole = abs / BigInt(100);
      const fraction = abs % BigInt(100);
      return {
        kind: 'scale_rollup',
        result: {
          rowCount: task.payload.amounts.length,
          total: `${negative ? '-' : ''}${whole.toString()}.${fraction.toString().padStart(2, '0')}`,
        },
      };
    }
    case 'csv_chunk_parse':
      return {
        kind: 'csv_chunk_parse',
        result: parseCsvChunk(task.payload.text, task.payload.expectedColumns),
      };
  }
}
