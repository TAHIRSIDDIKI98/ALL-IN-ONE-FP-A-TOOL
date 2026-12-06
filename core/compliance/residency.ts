import { DataRegion, DataRegionSchema } from '../../shared/residency.js';

export interface EgressEvaluationInput {
  companyRegion: DataRegion;
  targetRegion: DataRegion;
  explicitOverrideReason?: string;
}

export interface EgressEvaluationResult {
  allowed: boolean;
  code: string | null;
  requiresAuditOverride: boolean;
}

export function evaluateRegionEgress(input: EgressEvaluationInput): EgressEvaluationResult {
  const parsedCompany = DataRegionSchema.parse(input.companyRegion);
  const parsedTarget = DataRegionSchema.parse(input.targetRegion);

  if (parsedCompany === parsedTarget) {
    return {
      allowed: true,
      code: null,
      requiresAuditOverride: false,
    };
  }

  const hasOverride = Boolean(input.explicitOverrideReason && input.explicitOverrideReason.trim().length > 0);
  if (!hasOverride) {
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

export interface BackupParityResult {
  valid: boolean;
  code: string | null;
}

export function verifyBackupRegionParity(companyRegion: DataRegion, backupManifestRegion: DataRegion): BackupParityResult {
  const c = DataRegionSchema.parse(companyRegion);
  const b = DataRegionSchema.parse(backupManifestRegion);

  const valid = c === b;
  return {
    valid,
    code: valid ? null : 'BACKUP_REGION_MISMATCH',
  };
}
