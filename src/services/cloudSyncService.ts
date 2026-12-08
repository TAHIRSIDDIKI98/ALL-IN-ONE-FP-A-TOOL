import {
  saveLocalEnvelope,
  loadLocalEnvelope,
  enqueueLocalMutation,
  listPendingMutations,
  clearPendingMutation,
} from './localWorkspaceStore.js';
import { createApiClient, ApiClientError, type ApiClient } from '../api/client.js';
import { auth, getFirebaseIdToken } from './firebaseAuth.js';
import { firestoreDb } from '../lib/firebase.js';
import { doc, setDoc } from 'firebase/firestore';
import type { WorkspaceEnvelope } from '../../shared/wave11Sync.js';

export const ZERO_SHA256 = '0'.repeat(64);
export const SYNC_CONFLICT_CODE = 'SYNC_CONFLICT_MANUAL_REVIEW';
const OUTBOX_KIND = 'sync_envelope';

/**
 * Raised whenever the local copy and the cloud (or Drive mirror) have diverged. It is never
 * retried automatically: a push from a stale base would destroy the other side's work.
 */
export class SyncConflictError extends Error {
  readonly code = SYNC_CONFLICT_CODE;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(message: string = SYNC_CONFLICT_CODE, details: Readonly<Record<string, unknown>> = {}) {
    super(message);
    this.name = 'SyncConflictError';
    this.details = details;
  }
}

export interface SyncStatusResponse {
  readonly status?: string;
  readonly action?: string;
  readonly requiresManualChoice?: boolean;
  readonly baseSha256?: string;
  readonly localSha256?: string;
  readonly cloudSha256?: string;
  readonly driveSha256?: string;
}

export interface SyncPushResponse {
  readonly status?: string;
  readonly pushed?: boolean;
  readonly baseSha256?: string;
  readonly previousCloudSha256?: string;
  readonly resolution?: string | null;
}

export type SyncApi = Pick<ApiClient, 'getWorkspaceSyncStatus' | 'pushWorkspaceSync'>;

export type ConflictResolution = 'keep_local' | 'pull_cloud' | 'pull_drive' | 'manual_review';

interface OutboxPayload {
  readonly envelope?: WorkspaceEnvelope;
  readonly sha256?: string;
  readonly baseSha256?: string;
}

function isRetryableSyncError(error: unknown): boolean {
  if (error instanceof SyncConflictError) return false;
  if (error instanceof ApiClientError) {
    return error.httpStatus >= 500 || error.httpStatus === 408 || error.httpStatus === 429;
  }
  // Network failures and transport errors have no typed envelope: queue them for a later replay.
  return true;
}

function assertStatusAllowsPush(status: SyncStatusResponse): void {
  if (status?.status === 'blocked') {
    throw new Error('AUDIT_CHAIN_BROKEN');
  }
  if (status?.status === 'conflict' || status?.status === 'remote_ahead') {
    throw new SyncConflictError(SYNC_CONFLICT_CODE, {
      status: status.status,
      action: status.action ?? null,
      requiresManualChoice: status.requiresManualChoice ?? true,
      baseSha256: status.baseSha256 ?? null,
      localSha256: status.localSha256 ?? null,
      cloudSha256: status.cloudSha256 ?? null,
      driveSha256: status.driveSha256 ?? null,
    });
  }
}

/**
 * Resolves the digest the local copy descends from. A first sync has no recorded ancestor, so the
 * server states which base it compared against; that value is then persisted with the envelope.
 */
export async function resolveSyncBase(
  client: SyncApi,
  companyId: string,
  localSha256: string,
  knownBase: string | null,
): Promise<string> {
  if (knownBase !== null) return knownBase;
  const status = (await client.getWorkspaceSyncStatus(companyId, { localSha256 })) as SyncStatusResponse;
  if (status?.status === 'blocked') {
    throw new Error('AUDIT_CHAIN_BROKEN');
  }
  return typeof status?.baseSha256 === 'string' && /^[0-9a-f]{64}$/.test(status.baseSha256)
    ? status.baseSha256
    : ZERO_SHA256;
}

/**
 * Pushes only when the server agrees the local copy is ahead, or when the caller passes the
 * explicit destructive resolution. Every other divergence surfaces as `SyncConflictError`.
 */
export async function pushEnvelopeWithConflictGuard(
  client: SyncApi,
  companyId: string,
  envelope: WorkspaceEnvelope,
  sha256: string,
  baseSha256: string,
  resolution?: ConflictResolution,
): Promise<SyncPushResponse> {
  const status = (await client.getWorkspaceSyncStatus(companyId, {
    localSha256: sha256,
    baseSha256,
  })) as SyncStatusResponse;
  if (resolution !== 'keep_local') {
    assertStatusAllowsPush(status);
  } else if (status?.status === 'blocked') {
    throw new Error('AUDIT_CHAIN_BROKEN');
  }
  try {
    return (await client.pushWorkspaceSync(companyId, {
      envelope,
      baseSha256,
      ...(resolution ? { resolution } : {}),
    })) as SyncPushResponse;
  } catch (error) {
    // The cloud can move between the status probe and the write; the server is authoritative.
    if (error instanceof ApiClientError && error.code === SYNC_CONFLICT_CODE) {
      throw new SyncConflictError(SYNC_CONFLICT_CODE, error.details);
    }
    throw error;
  }
}

/**
 * Replays queued envelopes in order. An entry is cleared only after the server accepted it (or it
 * is already the cloud head); a conflict stops the replay and keeps the remaining entries for a
 * manual decision.
 */
export async function flushSyncOutbox(
  client: SyncApi,
  companyId: string,
  currentHeadSha256?: string,
): Promise<number> {
  const pending = await listPendingMutations(companyId);
  let flushed = 0;
  for (const mutation of pending) {
    // Unknown kinds are retained, never silently dropped: only this service enqueues in production.
    if (mutation.kind !== OUTBOX_KIND) continue;
    let payload: OutboxPayload;
    try {
      payload = JSON.parse(mutation.payloadJson) as OutboxPayload;
    } catch {
      continue;
    }
    if (!payload.envelope || !payload.sha256 || !payload.baseSha256) continue;
    if (currentHeadSha256 !== undefined && payload.sha256 === currentHeadSha256) {
      // The live push just carried this exact envelope: replaying it from its old base would only
      // raise a conflict against the head we wrote.
      await clearPendingMutation(mutation.id);
      flushed += 1;
      continue;
    }
    const response = await pushEnvelopeWithConflictGuard(
      client,
      companyId,
      payload.envelope,
      payload.sha256,
      payload.baseSha256,
    );
    await saveLocalEnvelope(companyId, payload.envelope, payload.sha256, response.baseSha256 ?? payload.sha256);
    await clearPendingMutation(mutation.id);
    flushed += 1;
  }
  return flushed;
}

export interface FirestoreMirrorInput {
  readonly uid: string;
  readonly companyId: string;
  readonly sha256: string;
}

export interface SyncLifecycleOptions {
  /** Cloud digest the local copy descends from; `undefined` reads the stored one. */
  readonly baseSha256?: string | null;
  /**
   * Best-effort write of the user-metadata mirror. Injectable so the lifecycle can be proven
   * without a live Firestore; the default is the real `users/{uid}/workspaces/{companyId}` write.
   */
  readonly writeFirestoreMetadata?: (input: FirestoreMirrorInput) => Promise<void>;
}

async function writeFirestoreMetadataDefault(input: FirestoreMirrorInput): Promise<void> {
  if (!firestoreDb) return;
  await setDoc(doc(firestoreDb, 'users', input.uid, 'workspaces', input.companyId), {
    companyId: input.companyId,
    lastSyncSha256: input.sha256,
    updatedAt: new Date().toISOString(),
  }, { merge: true });
}

export interface SyncLifecycleResult {
  /** `false` when the caller's own copy was not written (it is already the cloud head). */
  readonly pushed: boolean;
  /** Cloud digest the local copy is now based on. */
  readonly baseSha256: string;
  /** Queued envelopes accepted (or already applied) during this run. */
  readonly replayed: number;
  /** The Firestore user-metadata mirror is best effort; the server copy is authoritative. */
  readonly firestoreMetadataSynced: boolean;
  /** Error class of a failed mirror write, or `null` when it succeeded or was not configured. */
  readonly firestoreMirrorError: string | null;
}

export async function syncWorkspaceLifecycle(
  companyId: string,
  envelope: WorkspaceEnvelope,
  sha256: string,
  uid?: string,
  options: SyncLifecycleOptions = {},
): Promise<SyncLifecycleResult> {
  const resolvedUid = (uid ?? auth.currentUser?.uid ?? '').trim();
  if (resolvedUid.length === 0) {
    throw new Error('AUTH_UID_REQUIRED');
  }

  const previous = await loadLocalEnvelope(companyId);
  const knownBase = options.baseSha256 ?? previous?.baseSha256 ?? null;

  // Layer 1: Save local IndexedDB envelope together with the ancestor it descends from.
  await saveLocalEnvelope(companyId, envelope, sha256, knownBase);

  // Layer 2: Attempt cloud push via API client
  const token = await getFirebaseIdToken();
  const client = createApiClient({ getToken: () => token });

  try {
    const base = await resolveSyncBase(client, companyId, sha256, knownBase);
    if (base !== knownBase) {
      await saveLocalEnvelope(companyId, envelope, sha256, base);
    }

    const response = await pushEnvelopeWithConflictGuard(client, companyId, envelope, sha256, base);
    const head = response.baseSha256 ?? sha256;
    await saveLocalEnvelope(companyId, envelope, sha256, head);

    // Layer 2b: Firestore user metadata mirror. The authoritative copy is already in the cloud
    // database at this point, so a mirror failure is reported in the result instead of failing
    // the sync and re-queueing an envelope the server has accepted.
    let firestoreMetadataSynced = false;
    let firestoreMirrorError: string | null = null;
    const writeMirror = options.writeFirestoreMetadata ?? writeFirestoreMetadataDefault;
    try {
      await writeMirror({ uid: resolvedUid, companyId, sha256 });
      firestoreMetadataSynced = true;
    } catch (fbErr) {
      // Only the error class is surfaced; the wrapped diagnostic (uid, email, providers) stays
      // in the console path of the caller and never travels in the sync result.
      firestoreMirrorError = fbErr instanceof Error ? fbErr.name : 'UNKNOWN_FIRESTORE_ERROR';
    }

    // Replay anything queued while offline; entries stay until the server accepts them.
    const replayed = await flushSyncOutbox(client, companyId, head);
    return {
      pushed: response.pushed !== false,
      baseSha256: head,
      replayed,
      firestoreMetadataSynced,
      firestoreMirrorError,
    };
  } catch (error) {
    if (isRetryableSyncError(error)) {
      // Offline degradation: enqueue the full envelope (not just its digest) for a later replay.
      await enqueueLocalMutation({
        id: crypto.randomUUID(),
        companyId,
        kind: OUTBOX_KIND,
        payloadJson: JSON.stringify({ envelope, sha256, baseSha256: knownBase ?? ZERO_SHA256 }),
        createdAt: new Date().toISOString(),
      });
    }
    throw error;
  }
}
