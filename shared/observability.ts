import { z } from 'zod';

export const FinOpsStatusSchema = z.enum(['ok', 'warning', 'exceeded']);
export type FinOpsStatus = z.infer<typeof FinOpsStatusSchema>;

export const FinOpsEvalResultSchema = z.object({
  status: FinOpsStatusSchema,
  utilizationPct: z.string(),
  alertTriggered: z.boolean(),
});
export type FinOpsEvalResult = z.infer<typeof FinOpsEvalResultSchema>;
