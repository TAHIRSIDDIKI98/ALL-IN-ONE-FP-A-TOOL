import { z } from 'zod';

export const UserRoleSchema = z.enum(['viewer', 'editor', 'reviewer', 'approver', 'owner']);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const SoxActionKindSchema = z.enum(['plan_approval', 'period_unlock', 'rectification']);
export type SoxActionKind = z.infer<typeof SoxActionKindSchema>;

export const ApprovalMatrixRuleSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  actionKind: SoxActionKindSchema,
  minAmount: z.string(),
  maxAmount: z.string().nullable(),
  requiredRole: z.enum(['reviewer', 'approver', 'owner']),
  createdBy: z.string().uuid(),
  createdAt: z.string(),
});
export type ApprovalMatrixRule = z.infer<typeof ApprovalMatrixRuleSchema>;

export const CreateApprovalMatrixRuleSchema = z.object({
  actionKind: SoxActionKindSchema,
  minAmount: z.string().min(1),
  maxAmount: z.string().nullable().optional(),
  requiredRole: z.enum(['reviewer', 'approver', 'owner']),
});
export type CreateApprovalMatrixRuleRequest = z.infer<typeof CreateApprovalMatrixRuleSchema>;

export const ControlAttestationSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  fiscalPeriodCode: z.string().min(1),
  controlKey: z.string().min(1),
  statementText: z.string().min(1),
  attestedBy: z.string().uuid(),
  attestedAt: z.string(),
  sha256_digest: z.string(),
  createdAt: z.string(),
});
export type ControlAttestation = z.infer<typeof ControlAttestationSchema>;

export const CreateControlAttestationSchema = z.object({
  fiscalPeriodCode: z.string().min(1),
  controlKey: z.string().min(1),
  statementText: z.string().min(1),
  attestedAt: z.string().min(1),
});
export type CreateControlAttestationRequest = z.infer<typeof CreateControlAttestationSchema>;
