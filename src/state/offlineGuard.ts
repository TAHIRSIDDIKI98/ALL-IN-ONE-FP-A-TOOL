export interface OfflineMutationGuardResult {
  readonly allowed: boolean;
  readonly message?: string;
}

export function resolveOfflineMutationGuard(isOnline: boolean): OfflineMutationGuardResult {
  if (!isOnline) {
    return {
      allowed: false,
      message: 'Offline — read-only cached view; edits disabled',
    };
  }
  return { allowed: true };
}

export interface ConflictRollbackInput<T> {
  readonly draftValue: T;
  readonly serverValue: T;
  readonly errorCode: string;
}

export interface ConflictRollbackResult<T> {
  readonly value: T;
  readonly conflictDetected: boolean;
  readonly notice?: string;
}

export function resolveOptimisticConflictRollback<T>(input: ConflictRollbackInput<T>): ConflictRollbackResult<T> {
  if (input.errorCode === 'MODEL_VERSION_LOCKED') {
    return {
      value: input.serverValue,
      conflictDetected: true,
      notice: 'Conflict detected (MODEL_VERSION_LOCKED). Draft value rolled back to latest server state.',
    };
  }
  return {
    value: input.draftValue,
    conflictDetected: false,
  };
}
