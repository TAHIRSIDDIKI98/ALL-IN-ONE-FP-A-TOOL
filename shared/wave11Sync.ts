import { z } from 'zod';

export const AccountLineSchema = z.object({
  code: z.string().min(1),
  amount: z.string(),
});

export const WorkspaceEnvelopeSchema = z.object({
  companyId: z.string().min(1),
  schemaVersion: z.number().int().min(1),
  currency: z.string().min(1),
  periodCount: z.number().int().min(1),
  accounts: z.array(AccountLineSchema),
});

export type WorkspaceEnvelope = z.infer<typeof WorkspaceEnvelopeSchema>;

export const SyncLayerStateSchema = z.object({
  baseSha256: z.string().regex(/^[0-9a-f]{64}$/),
  localSha256: z.string().regex(/^[0-9a-f]{64}$/),
  cloudSha256: z.string().regex(/^[0-9a-f]{64}$/),
  driveSha256: z.string().regex(/^[0-9a-f]{64}$/),
  auditChainValid: z.boolean(),
});

export type SyncLayerState = z.infer<typeof SyncLayerStateSchema>;

export const SyncConflictStatusSchema = z.enum(['in_sync', 'local_ahead', 'remote_ahead', 'conflict', 'blocked']);
export type SyncConflictStatus = z.infer<typeof SyncConflictStatusSchema>;

export const SyncActionSchema = z.enum(['noop', 'push_ready', 'pull_ready', 'manual_review', 'AUDIT_CHAIN_BROKEN']);
export type SyncAction = z.infer<typeof SyncActionSchema>;

export const ConflictResolutionChoiceSchema = z.enum(['keep_local', 'pull_cloud', 'pull_drive', 'manual_review']);
export type ConflictResolutionChoice = z.infer<typeof ConflictResolutionChoiceSchema>;

export const RollingBackupSnapshotMetaSchema = z.object({
  id: z.string().min(1),
  createdAt: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

export type RollingBackupSnapshotMeta = z.infer<typeof RollingBackupSnapshotMetaSchema>;

export const RollingBackupRetentionResultSchema = z.object({
  keptIds: z.array(z.string()),
  evictedIds: z.array(z.string()),
});

export type RollingBackupRetentionResult = z.infer<typeof RollingBackupRetentionResultSchema>;

export const SheetsTabMetadataSchema = z.object({
  sheetId: z.number().int(),
  title: z.string().min(1),
  index: z.number().int(),
});

export type SheetsTabMetadata = z.infer<typeof SheetsTabMetadataSchema>;

export const SheetsTabPayloadSchema = z.object({
  title: z.string().min(1),
  headers: z.array(z.string()),
  rows: z.array(z.array(z.string())),
});

export type SheetsTabPayload = z.infer<typeof SheetsTabPayloadSchema>;

export const AiChatThreadSchema = z.object({
  threadId: z.string().min(1),
  companyId: z.string().min(1),
  messages: z.array(z.object({
    role: z.enum(['user', 'model']),
    text: z.string(),
  })),
  updatedAt: z.string().min(1),
});

export type AiChatThread = z.infer<typeof AiChatThreadSchema>;
