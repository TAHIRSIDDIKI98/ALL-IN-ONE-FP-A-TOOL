import { buildVirtualScaleSlice, computeVirtualScaleRollup } from '../../core/archiving/index.js';
import type { ScaleBenchmarkMetrics } from '../../shared/archiving.js';

/**
 * M4 10M-Cell Scale Benchmark Corpus (`WI-0061A`, `U10`, `Q4`, `RETN3`).
 *
 * Represents `100,000` accounts × `100` period/scenario columns (`10,000,000` cells) evaluated
 * purely through server-side O(limit) viewport slicing + deterministic minor-unit Decimal rollups
 * so browser clients never pull or sum 10M cells into memory.
 */
export const M4_SCALE_BASELINE = {
  accountCount: 100_000,
  columnCount: 100,
  totalCells: 10_000_000,
  pageSize: 50,
  sampleStride: 20,
  latencyBudgetMs: 300,
  expectedTailPageSubtotal: '27481.20',
  expectedSampledGrandTotal: '27477500.00',
  expectedChecksum: '05f8c39b0f82e39a83459e169447311092a35cf0eb8bf6769c0ccae24fc04952',
} as const;

export function buildScaleWindowPage(offset: number, limit: number = M4_SCALE_BASELINE.pageSize) {
  return buildVirtualScaleSlice({
    accountCount: M4_SCALE_BASELINE.accountCount,
    columnCount: M4_SCALE_BASELINE.columnCount,
    offset,
    limit,
    currencyScale: 2,
  });
}

export function runM4ScaleBenchmark(): ScaleBenchmarkMetrics {
  const sliceStart = performance.now();
  const tailSlice = buildScaleWindowPage(99_950, M4_SCALE_BASELINE.pageSize);
  const pageSliceDurationMs = Number((performance.now() - sliceStart).toFixed(2));

  const rollupStart = performance.now();
  const rollup = computeVirtualScaleRollup({
    accountCount: M4_SCALE_BASELINE.accountCount,
    columnCount: M4_SCALE_BASELINE.columnCount,
    sampleStride: M4_SCALE_BASELINE.sampleStride,
    currencyScale: 2,
  });
  const rollupDurationMs = Number((performance.now() - rollupStart).toFixed(2));

  return {
    accountCount: M4_SCALE_BASELINE.accountCount,
    columnCount: M4_SCALE_BASELINE.columnCount,
    totalCells: M4_SCALE_BASELINE.totalCells,
    pageSize: M4_SCALE_BASELINE.pageSize,
    sampledRollupCells: rollup.sampledCellCount,
    pageSliceDurationMs,
    rollupDurationMs,
    pageSubtotal: tailSlice.sliceTotal,
    sampledGrandTotal: rollup.grandTotal,
    deterministicChecksum: rollup.checksum,
  };
}
