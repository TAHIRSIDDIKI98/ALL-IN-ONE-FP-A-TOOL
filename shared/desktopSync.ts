import { z } from 'zod';

/**
 * Desktop local↔cloud synchronization contracts (`WI-0098A`, `DESK1`, `D7`).
 *
 * The desktop edition works offline against its own PGlite store. When an operator turns on optional
 * cloud sync, the two stores are compared by **snapshot hash**, never by which side wrote last: a
 * conflict is reported for human review and is never resolved automatically.
 */

export const DESKTOP_SYNC_DIRECTIONS = ['push', 'pull', 'bidirectional'] as const;
export const DesktopSyncDirectionSchema = z.enum(DESKTOP_SYNC_DIRECTIONS);
export type DesktopSyncDirection = z.infer<typeof DesktopSyncDirectionSchema>;

export const DESKTOP_SYNC_STATES = [
  'in_sync',
  'local_ahead',
  'remote_ahead',
  'conflict',
  'blocked',
] as const;
export const DesktopSyncStateSchema = z.enum(DESKTOP_SYNC_STATES);
export type DesktopSyncState = z.infer<typeof DesktopSyncStateSchema>;

export const DESKTOP_SYNC_ACTIONS = [
  'noop',
  'push_ready',
  'pull_ready',
  'manual_review',
  'AUDIT_CHAIN_BROKEN',
] as const;
export const DesktopSyncActionSchema = z.enum(DESKTOP_SYNC_ACTIONS);
export type DesktopSyncAction = z.infer<typeof DesktopSyncActionSchema>;

export const DesktopConflictPolicySchema = z.enum([
  'manual_review',
  'prefer_local',
  'prefer_remote',
]);
export type DesktopConflictPolicy = z.infer<typeof DesktopConflictPolicySchema>;

/** One recorded checkpoint: the last agreed snapshot pair for a company/remote. */
export const DesktopSyncCheckpointSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  remoteLabel: z.string().min(1),
  direction: DesktopSyncDirectionSchema,
  lastAuditHash: z.string().min(1),
  localSnapshotSha256: z.string().min(1),
  remoteSnapshotSha256: z.string().min(1),
  conflictPolicy: DesktopConflictPolicySchema,
  status: DesktopSyncStateSchema,
  syncedAt: z.string().min(1),
});
export type DesktopSyncCheckpoint = z.infer<typeof DesktopSyncCheckpointSchema>;

export const DesktopSyncStatusResponseSchema = z.object({
  companyId: z.string().uuid(),
  /** `true` when no checkpoint exists yet: a brand-new local workspace. */
  firstSync: z.boolean(),
  checkpoint: DesktopSyncCheckpointSchema.nullable(),
  /** The evaluated state for the current hashes, independent of what is stored. */
  evaluation: z.object({
    state: DesktopSyncStateSchema,
    action: DesktopSyncActionSchema,
  }),
  conflictNotice: z.string().nullable(),
});
export type DesktopSyncStatusResponse = z.infer<typeof DesktopSyncStatusResponseSchema>;

export const DesktopSyncPushRequestSchema = z.object({
  remoteLabel: z.string().min(1).max(120),
  localSnapshotSha256: z.string().min(1).max(128),
  remoteSnapshotSha256: z.string().min(1).max(128),
});
export type DesktopSyncPushRequest = z.infer<typeof DesktopSyncPushRequestSchema>;

export const DesktopSyncPullRequestSchema = DesktopSyncPushRequestSchema.extend({
  resolution: z.enum(['prefer_local', 'prefer_remote']).optional(),
});
export type DesktopSyncPullRequest = z.infer<typeof DesktopSyncPullRequestSchema>;

export const DesktopSyncMutationResponseSchema = z.object({
  checkpoint: DesktopSyncCheckpointSchema,
  state: DesktopSyncStateSchema,
  action: DesktopSyncActionSchema,
  replayed: z.boolean(),
});
export type DesktopSyncMutationResponse = z.infer<typeof DesktopSyncMutationResponseSchema>;
