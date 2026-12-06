import { z } from 'zod';

export const DataRegionSchema = z.enum(['us', 'eu', 'ap']);
export type DataRegion = z.infer<typeof DataRegionSchema>;

export const ResidencyEventKindSchema = z.enum(['egress_check', 'backup_verify', 'override_approved']);
export type ResidencyEventKind = z.infer<typeof ResidencyEventKindSchema>;

export const ResidencyPolicyEventSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  eventKind: ResidencyEventKindSchema,
  sourceRegion: DataRegionSchema,
  targetRegion: DataRegionSchema,
  allowed: z.boolean(),
  reason: z.string(),
  actorId: z.string().uuid(),
  createdAt: z.string(),
});
export type ResidencyPolicyEvent = z.infer<typeof ResidencyPolicyEventSchema>;

export const CheckResidencyEgressRequestSchema = z.object({
  targetRegion: DataRegionSchema,
  explicitOverrideReason: z.string().optional(),
});
export type CheckResidencyEgressRequest = z.infer<typeof CheckResidencyEgressRequestSchema>;
