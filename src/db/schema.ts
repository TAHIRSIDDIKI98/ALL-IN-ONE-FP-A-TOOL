import { relations } from 'drizzle-orm';
import { integer, pgTable, serial, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const workspaceSyncEnvelopes = pgTable('workspace_sync_envelopes', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: text('company_id').notNull(),
  userUid: text('user_uid')
    .references(() => users.uid)
    .notNull(),
  schemaVersion: integer('schema_version').notNull(),
  payloadSha256: text('payload_sha256').notNull(),
  manifestJson: text('manifest_json').notNull(),
  encryptedPayload: text('encrypted_payload').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const workspaceBackupSnapshots = pgTable('workspace_backup_snapshots', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: text('company_id').notNull(),
  userUid: text('user_uid')
    .references(() => users.uid)
    .notNull(),
  snapshotSha256: text('snapshot_sha256').notNull(),
  snapshotJson: text('snapshot_json').notNull(),
  label: text('label').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const aiChatThreads = pgTable('ai_chat_threads', {
  id: uuid('id').defaultRandom().primaryKey(),
  threadId: text('thread_id').notNull(),
  companyId: text('company_id').notNull(),
  userUid: text('user_uid')
    .references(() => users.uid)
    .notNull(),
  messagesJson: text('messages_json').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const usersRelations = relations(users, ({ many }) => ({
  syncEnvelopes: many(workspaceSyncEnvelopes),
  backups: many(workspaceBackupSnapshots),
  chatThreads: many(aiChatThreads),
}));

export const workspaceSyncEnvelopesRelations = relations(workspaceSyncEnvelopes, ({ one }) => ({
  owner: one(users, {
    fields: [workspaceSyncEnvelopes.userUid],
    references: [users.uid],
  }),
}));

export const workspaceBackupSnapshotsRelations = relations(workspaceBackupSnapshots, ({ one }) => ({
  owner: one(users, {
    fields: [workspaceBackupSnapshots.userUid],
    references: [users.uid],
  }),
}));

export const aiChatThreadsRelations = relations(aiChatThreads, ({ one }) => ({
  owner: one(users, {
    fields: [aiChatThreads.userUid],
    references: [users.uid],
  }),
}));
