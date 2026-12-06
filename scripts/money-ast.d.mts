export function runMoneyAstScan(rootDir?: string): {
  readonly scanned: number;
  readonly violations: readonly string[];
};
