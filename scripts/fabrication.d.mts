export function runFabricationScan(rootDir?: string): {
  readonly scanned: number;
  readonly violations: readonly string[];
};
