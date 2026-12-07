import { money } from '../money/index.js';

export type UserRole = 'viewer' | 'editor' | 'reviewer' | 'approver' | 'owner';

export interface SoxRule {
  readonly actionKind: string;
  readonly minAmount: string;
  readonly maxAmount: string | null;
  readonly requiredRole: UserRole;
}

export interface EvaluateSoxInput {
  readonly preparerId: string;
  readonly approverId: string;
  readonly approverRole: UserRole;
  readonly actionKind: string;
  readonly amount: string;
  readonly rules: readonly SoxRule[];
}

export interface SoxEvaluationResult {
  readonly allowed: boolean;
  readonly code: 'SOX_SOD_VIOLATION' | 'SOX_THRESHOLD_ROLE_INSUFFICIENT' | null;
  readonly requiredRole: UserRole | null;
}

const ROLE_RANKS: Record<UserRole, number> = {
  viewer: 1,
  editor: 2,
  reviewer: 3,
  approver: 3,
  owner: 4,
};

export function evaluateSoxApproval(input: EvaluateSoxInput): SoxEvaluationResult {
  if (
    !input.preparerId ||
    typeof input.preparerId !== 'string' ||
    !input.preparerId.trim() ||
    !input.approverId ||
    typeof input.approverId !== 'string' ||
    !input.approverId.trim()
  ) {
    throw new Error('SOX_INVALID_ACTOR');
  }

  let amt: ReturnType<typeof money>;
  try {
    amt = money(input.amount);
  } catch {
    throw new Error('SOX_INVALID_AMOUNT');
  }
  if (amt.isNegative()) {
    throw new Error('SOX_INVALID_AMOUNT');
  }

  if (input.preparerId.trim() === input.approverId.trim()) {
    return { allowed: false, code: 'SOX_SOD_VIOLATION', requiredRole: null };
  }

  const matchingRule = input.rules.find((r) => {
    if (r.actionKind !== input.actionKind) return false;
    const min = money(r.minAmount);
    const max = r.maxAmount !== null ? money(r.maxAmount) : null;
    if (amt.lt(min)) return false;
    if (max !== null && amt.gt(max)) return false;
    return true;
  });

  const requiredRole = matchingRule?.requiredRole ?? 'approver';
  const approverRank = ROLE_RANKS[input.approverRole] ?? 1;
  const requiredRank = ROLE_RANKS[requiredRole] ?? 3;

  if (approverRank < requiredRank) {
    return { allowed: false, code: 'SOX_THRESHOLD_ROLE_INSUFFICIENT', requiredRole };
  }

  return { allowed: true, code: null, requiredRole };
}
