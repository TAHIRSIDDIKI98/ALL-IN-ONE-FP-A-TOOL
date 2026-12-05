import { z } from 'zod';
import type { DimensionAccessPolicy, DimensionKind, PolicyEffect, DimensionPolicyEvaluation } from '../core/index.js';

export type { DimensionAccessPolicy, DimensionKind, PolicyEffect, DimensionPolicyEvaluation };

export const DimensionAccessPolicySchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  userId: z.string().uuid(),
  dimensionKind: z.enum(['department', 'entity']),
  dimensionCode: z.string().min(1),
  effect: z.enum(['allow', 'deny']),
  createdBy: z.string().uuid(),
  createdAt: z.string(),
});

export const CreateDimensionPolicyRequestSchema = z.object({
  userId: z.string().uuid(),
  dimensionKind: z.enum(['department', 'entity']),
  dimensionCode: z.string().min(1),
  effect: z.enum(['allow', 'deny']),
});

export type CreateDimensionPolicyRequest = z.infer<typeof CreateDimensionPolicyRequestSchema>;

