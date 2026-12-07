import { saveLocalEnvelope, enqueueLocalMutation, listPendingMutations, clearPendingMutation } from './localWorkspaceStore.js';
import { createApiClient } from '../api/client.js';
import { getFirebaseIdToken } from './firebaseAuth.js';
import { firestoreDb, handleFirestoreError, FirestoreOperationType } from '../lib/firebase.js';
import { doc, setDoc } from 'firebase/firestore';
import type { WorkspaceEnvelope } from '../../shared/wave11Sync.js';

export async function syncWorkspaceLifecycle(companyId: string, envelope: WorkspaceEnvelope, sha256: string): Promise<void> {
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
        const userUid = 'current-user';
        await setDoc(doc(firestoreDb, 'users', userUid, 'workspaces', companyId), {
          companyId,
          lastSyncSha256: sha256,
          updatedAt: new Date().toISOString(),
        }, { merge: true });
      } catch (fbErr) {
        handleFirestoreError(fbErr, FirestoreOperationType.WRITE, `users/current-user/workspaces/${companyId}`);
      }
    }

    // Process pending outbox mutations
    const pending = await listPendingMutations(companyId);
    for (const mut of pending) {
      try {
        await clearPendingMutation(mut.id);
      } catch {
        // retain in outbox if failed offline
      }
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
