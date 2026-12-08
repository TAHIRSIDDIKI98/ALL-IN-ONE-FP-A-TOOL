import { saveLocalEnvelope, enqueueLocalMutation, listPendingMutations, clearPendingMutation } from './localWorkspaceStore.js';
import { createApiClient } from '../api/client.js';
import { auth, getFirebaseIdToken } from './firebaseAuth.js';
import { firestoreDb, handleFirestoreError, FirestoreOperationType } from '../lib/firebase.js';
import { doc, setDoc } from 'firebase/firestore';
import type { WorkspaceEnvelope } from '../../shared/wave11Sync.js';

export async function syncWorkspaceLifecycle(
  companyId: string,
  envelope: WorkspaceEnvelope,
  sha256: string,
  uid?: string,
): Promise<void> {
  const resolvedUid = (uid ?? auth.currentUser?.uid ?? '').trim();
  if (resolvedUid.length === 0) {
    throw new Error('AUTH_UID_REQUIRED');
  }

  // Layer 1: Save local IndexedDB envelope
  await saveLocalEnvelope(companyId, envelope, sha256);

  // Layer 2: Attempt cloud push via API client
  const token = await getFirebaseIdToken();
  const client = createApiClient({ getToken: () => token });

  try {
    const statusRes = (await client.getWorkspaceSyncStatus(companyId, { localSha256: sha256 })) as { status?: string };
    if (statusRes?.status === 'local_ahead' || statusRes?.status === 'conflict') {
      await client.pushWorkspaceSync(companyId, {
        envelope,
        baseSha256: sha256,
      });
    }

    // Layer 2b: Firestore user metadata sync
    if (firestoreDb) {
      try {
        await setDoc(doc(firestoreDb, 'users', resolvedUid, 'workspaces', companyId), {
          companyId,
          lastSyncSha256: sha256,
          updatedAt: new Date().toISOString(),
        }, { merge: true });
      } catch (fbErr) {
        handleFirestoreError(fbErr, FirestoreOperationType.WRITE, `users/${resolvedUid}/workspaces/${companyId}`);
      }
    }

    // Process pending outbox mutations
    const pending = await listPendingMutations(companyId);
    const failedClearIds: string[] = [];
    for (const mut of pending) {
      try {
        await clearPendingMutation(mut.id);
      } catch {
        failedClearIds.push(mut.id);
      }
    }
    if (failedClearIds.length > 0) {
      throw new Error(`OUTBOX_CLEAR_FAILED:${failedClearIds.join(',')}`);
    }
  } catch (netErr) {
    // Offline degradation: enqueue mutation for later sync
    await enqueueLocalMutation({
      id: crypto.randomUUID(),
      companyId,
      kind: 'sync_envelope',
      payloadJson: JSON.stringify({ sha256 }),
      createdAt: new Date().toISOString(),
    });
    throw netErr;
  }
}
