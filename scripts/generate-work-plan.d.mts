export function buildWorkPlanArtifacts(rootDir?: string): {
  readonly files: Readonly<Record<string, string>>;
  readonly registerSha: string;
  readonly itemCount: number;
  readonly gateCount: number;
  readonly waveCount: number;
  readonly digests: Readonly<Record<string, string>>;
};

export function checkOrWriteWorkPlan(
  rootDir?: string,
  mode?: 'check' | 'write',
): {
  readonly ok: boolean;
  readonly drifts: readonly string[];
  readonly registerSha: string;
  readonly itemCount: number;
  readonly gateCount: number;
  readonly waveCount: number;
  readonly digests: Readonly<Record<string, string>>;
  readonly written: number;
};
