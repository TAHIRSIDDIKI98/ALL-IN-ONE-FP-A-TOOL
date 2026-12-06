export function checkCorePurity(rootDir?: string): {
  readonly scanned: number;
  readonly violations: readonly string[];
};
