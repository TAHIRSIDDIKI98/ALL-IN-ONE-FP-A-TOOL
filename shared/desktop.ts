import { z } from 'zod';

/**
 * Desktop edition contracts (`WI-0095A`, `DESK1`, `SEC1`–`SEC4`, `RES1`).
 *
 * A local backup is a workspace metadata envelope plus the audit-chain tip. It deliberately carries
 * **no** credentials, no `secret_hash`, and no raw ledger rows (`SEC4`): the envelope is a portable
 * integrity artefact, not a database dump.
 */

export const DesktopBackupEnvelopeSchema = z.object({
  formatVersion: z.literal('onefpa.desktop.backup.v1'),
  companyId: z.string().uuid(),
  companyName: z.string().min(1),
  baseCurrency: z.string().min(1),
  exportedAt: z.string().min(1),
  auditTipHash: z.string().nullable(),
  auditEntryCount: z.number().int().nonnegative(),
  snapshotSha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type DesktopBackupEnvelope = z.infer<typeof DesktopBackupEnvelopeSchema>;

export const DesktopRestoreRequestSchema = z.object({
  envelope: DesktopBackupEnvelopeSchema,
  acknowledgeOverwrite: z.literal(true),
});
export type DesktopRestoreRequest = z.infer<typeof DesktopRestoreRequestSchema>;

export const DesktopBackupResponseSchema = z.object({
  envelope: DesktopBackupEnvelopeSchema,
  fileSuggestedName: z.string().min(1),
});
export type DesktopBackupResponse = z.infer<typeof DesktopBackupResponseSchema>;

export const DesktopRestoreResponseSchema = z.object({
  restored: z.literal(true),
  companyId: z.string().uuid(),
  auditTipHash: z.string().nullable(),
  snapshotSha256: z.string(),
});
export type DesktopRestoreResponse = z.infer<typeof DesktopRestoreResponseSchema>;
