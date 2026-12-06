export type DataRegion = 'us' | 'eu' | 'ap';

export interface EvaluateRegionEgressInput {
  readonly companyRegion: DataRegion;
  readonly targetRegion: DataRegion;
  readonly explicitOverrideReason?: string | null;
}

export interface RegionEgressResult {
  readonly allowed: boolean;
  readonly code: string | null;
  readonly requiresAuditOverride: boolean;
}

export function evaluateRegionEgress(input: EvaluateRegionEgressInput): RegionEgressResult {
  const { companyRegion, targetRegion, explicitOverrideReason } = input;
  if (companyRegion === targetRegion) {
    return {
      allowed: true,
      code: null,
      requiresAuditOverride: false,
    };
  }

  const hasReason = typeof explicitOverrideReason === 'string' && explicitOverrideReason.trim().length > 0;
  if (!hasReason) {
    return {
      allowed: false,
      code: 'RESIDENCY_EGRESS_BLOCKED',
      requiresAuditOverride: true,
    };
  }

  return {
    allowed: true,
    code: 'RESIDENCY_OVERRIDE_LOGGED',
    requiresAuditOverride: true,
  };
}

export function verifyBackupRegionParity(companyRegion: DataRegion, backupManifestRegion: DataRegion): { readonly valid: boolean; readonly code: string | null } {
  const valid = companyRegion === backupManifestRegion;
  return {
    valid,
    code: valid ? null : 'BACKUP_REGION_MISMATCH',
  };
}
