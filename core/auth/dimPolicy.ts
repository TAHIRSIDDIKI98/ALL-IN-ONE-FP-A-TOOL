export type DimensionKind = 'department' | 'entity';
export type PolicyEffect = 'allow' | 'deny';

export interface DimensionAccessPolicy {
  readonly id: string;
  readonly companyId: string;
  readonly userId: string;
  readonly dimensionKind: DimensionKind;
  readonly dimensionCode: string;
  readonly effect: PolicyEffect;
  readonly createdBy: string;
  readonly createdAt: string;
}

export interface DimensionPolicyEvaluation {
  readonly allowed: boolean;
  readonly reason: string;
}

export function evaluateDimensionAccess(
  policies: readonly DimensionAccessPolicy[],
  target: { dimensionKind: DimensionKind; dimensionCode: string },
): DimensionPolicyEvaluation {
  const kindPolicies = policies.filter((p) => p.dimensionKind === target.dimensionKind);
  if (kindPolicies.length === 0) {
    return { allowed: true, reason: 'unrestricted' };
  }

  // Check deny rules first
  const denied = kindPolicies.some(
    (p) => p.effect === 'deny' && p.dimensionCode.toLowerCase() === target.dimensionCode.toLowerCase(),
  );
  if (denied) {
    return { allowed: false, reason: `explicitly denied for ${target.dimensionKind} ${target.dimensionCode}` };
  }

  // Check allow rules
  const allowPolicies = kindPolicies.filter((p) => p.effect === 'allow');
  if (allowPolicies.length === 0) {
    // If only deny policies exist and none matched, allowed
    return { allowed: true, reason: 'no allow restrictions violated' };
  }

  const allowed = allowPolicies.some(
    (p) => p.dimensionCode.toLowerCase() === target.dimensionCode.toLowerCase(),
  );
  if (!allowed) {
    return { allowed: false, reason: `not in allowed set for ${target.dimensionKind}` };
  }

  return { allowed: true, reason: 'allowed by policy' };
}

export function filterRowsByDimensionScope<T>(
  rows: readonly T[],
  policies: readonly DimensionAccessPolicy[],
  kind: DimensionKind,
  getCode: (row: T) => string,
): { rows: T[]; restricted: boolean; allowedCodes: string[] } {
  const kindPolicies = policies.filter((p) => p.dimensionKind === kind);
  if (kindPolicies.length === 0) {
    return { rows: [...rows], restricted: false, allowedCodes: [] };
  }

  const allowPolicies = kindPolicies.filter((p) => p.effect === 'allow');
  const denyCodes = new Set(
    kindPolicies.filter((p) => p.effect === 'deny').map((p) => p.dimensionCode.toLowerCase()),
  );
  const allowCodes = new Set(allowPolicies.map((p) => p.dimensionCode.toLowerCase()));

  const filtered = rows.filter((row) => {
    const code = getCode(row).toLowerCase();
    if (denyCodes.has(code)) {
      return false;
    }
    if (allowCodes.size > 0 && !allowCodes.has(code)) {
      return false;
    }
    return true;
  });

  return {
    rows: filtered,
    restricted: true,
    allowedCodes: Array.from(allowCodes),
  };
}
