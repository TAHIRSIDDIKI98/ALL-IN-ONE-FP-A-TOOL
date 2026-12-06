export function scanTautologicalTests(rootDir?: string): {
  readonly scanned: number;
  readonly violations: readonly string[];
};
