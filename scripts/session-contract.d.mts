export declare const SIZE_LIMITS: {
  SESSION_START_BYTES: number;
  TASKBOARD_BYTES: number;
  HANDOVER_BYTES: number;
  CONTRACT_FILE_BYTES: number;
};

export declare const LEASE_MAX_TTL_MS: number;

export declare function isExecutorForbiddenFile(relPath: string): boolean;

export declare function computeSessionStartHash(markdown: string): string;

export interface SessionContractOptions {
  role?: string | undefined;
  activeWi?: string | undefined;
  changedFiles?: string[] | undefined;
  allCommits?: boolean | undefined;
  nowMs?: number | undefined;
  requireNeonAuditForAllVerified?: boolean | undefined;
}

export declare function checkSessionContract(
  rootDir?: string,
  opts?: SessionContractOptions,
): { violations: string[]; sessionCount: number };
