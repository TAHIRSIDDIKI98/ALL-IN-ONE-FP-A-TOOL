import { z } from 'zod';

export const BiDatasetNameSchema = z.enum([
  'dim_account',
  'dim_period',
  'dim_entity',
  'fact_gl_actuals',
  'fact_plan',
]);
export type BiDatasetName = z.infer<typeof BiDatasetNameSchema>;

export const BiManifestSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  datasetName: BiDatasetNameSchema,
  rowCount: z.number().int().nonnegative(),
  payloadSha256: z.string(),
  totalDebit: z.string(),
  totalCredit: z.string(),
  createdAt: z.string(),
});
export type BiManifest = z.infer<typeof BiManifestSchema>;
