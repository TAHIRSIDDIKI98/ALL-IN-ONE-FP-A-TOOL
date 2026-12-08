import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { requestGoogleWorkspaceScopes, getCachedGoogleAccessToken } from '../services/firebaseAuth.js';
import { loadLocalEnvelope, saveLocalEnvelope, listPendingMutations } from '../services/localWorkspaceStore.js';
import {
  readAppDataEnvelope,
  writeAppDataEnvelope,
  uploadRollingDriveBackup,
} from '../services/googleDriveSync.js';
import {
  ZERO_SHA256,
  SYNC_CONFLICT_CODE,
  SyncConflictError,
  flushSyncOutbox,
  type ConflictResolution,
  type SyncPushResponse,
} from '../services/cloudSyncService.js';
import { createApiClient, ApiClientError } from '../api/client.js';
import type { WorkspaceEnvelope } from '../../shared/wave11Sync.js';

interface CloudDriveSyncPanelProps {
  companyId: string;
  authToken?: string | null;
  initialError?: string | null;
}

export const CloudDriveSyncPanel: React.FC<CloudDriveSyncPanelProps> = ({
  companyId,
  authToken = null,
  initialError = null,
}) => {
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(initialError);
  const [driveWarning, setDriveWarning] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<string>('idle');
  const [conflictDetected, setConflictDetected] = useState<boolean>(false);
  const [resolutionChoice, setResolutionChoice] = useState<'local' | 'cloud' | 'manual'>('local');
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [backups, setBackups] = useState<Array<{ id: string; label: string; created_at: string }>>([]);
  const [cloudSha256, setCloudSha256] = useState<string | null>(null);
  const [baseSha256, setBaseSha256] = useState<string | null>(null);
  const [localSha256, setLocalSha256] = useState<string | null>(null);

  const shortHash = (hash: string | null): string => (hash ? `${hash.slice(0, 12)}…` : 'unknown');

  const isConflictError = (err: unknown): boolean =>
    err instanceof SyncConflictError ||
    (err instanceof ApiClientError && err.code === SYNC_CONFLICT_CODE);

  const markConflict = (err: unknown): void => {
    setConflictDetected(true);
    setSyncStatus('conflict');
    setError(
      err instanceof Error && err.message.length > 0
        ? `${SYNC_CONFLICT_CODE}: ${err.message}`
        : SYNC_CONFLICT_CODE,
    );
  };

  const apiClient = useMemo(
    () => createApiClient({ getToken: () => authToken ?? getCachedGoogleAccessToken() }),
    [authToken],
  );

  const loadState = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      setDriveWarning(null);
      const mutations = await listPendingMutations(companyId);
      setPendingCount(mutations.length);
      const localEnv = await loadLocalEnvelope(companyId);
      setLocalSha256(localEnv?.sha256 ?? null);
      setBaseSha256(localEnv?.baseSha256 ?? null);
      if (localEnv) {
        setSyncStatus('local_loaded');
      }

      const activeToken = authToken ?? getCachedGoogleAccessToken();
      if (!activeToken) {
        setDriveWarning('Sign in or connect Google Workspace to query remote cloud sync status.');
        return;
      }

      try {
        // The server can only detect a divergence when the client states the ancestor it synced
        // from, so the local digest and its recorded base are always sent.
        const statusRes = (await apiClient.getWorkspaceSyncStatus(companyId, {
          localSha256: localEnv?.sha256 ?? ZERO_SHA256,
          baseSha256: localEnv?.baseSha256 ?? ZERO_SHA256,
        })) as {
          status?: string;
          requiresManualChoice?: boolean;
          cloudSha256?: string;
          baseSha256?: string;
        };
        if (statusRes) {
          setSyncStatus(statusRes.status ?? 'synced');
          setCloudSha256(statusRes.cloudSha256 ?? null);
          setBaseSha256(statusRes.baseSha256 ?? localEnv?.baseSha256 ?? null);
          setConflictDetected(
            statusRes.requiresManualChoice === true ||
              statusRes.status === 'conflict' ||
              statusRes.status === 'remote_ahead',
          );
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? `Cloud sync status unavailable: ${err.message}` : 'CLOUD_STATUS_FAILED');
      }

      try {
        const listB = (await apiClient.listWorkspaceBackups(companyId)) as
          | { backups?: Array<{ id: string; label: string; created_at: string }> }
          | Array<{ id: string; label: string; created_at: string }>;
        if (Array.isArray(listB)) {
          setBackups(listB);
        } else if (listB && Array.isArray(listB.backups)) {
          setBackups(listB.backups);
        }
      } catch (err: unknown) {
        setDriveWarning(
          err instanceof Error ? `Backup history unavailable: ${err.message}` : 'BACKUP_LIST_FAILED',
        );
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'UNKNOWN_SYNC_ERROR');
    } finally {
      setLoading(false);
    }
  }, [apiClient, authToken, companyId]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const handleConnectWorkspace = async () => {
    try {
      setError(null);
      setDriveWarning(null);
      await requestGoogleWorkspaceScopes();
      setSyncStatus('connected_google');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'WORKSPACE_AUTH_FAILED');
    }
  };

  const applyCloudEnvelope = async (): Promise<boolean> => {
    const pullRes = (await apiClient.pullWorkspaceSync(companyId)) as {
      envelope: { encrypted_payload?: string; payload_sha256?: string } | null;
      baseSha256?: string;
    };
    if (!pullRes.envelope) {
      setDriveWarning('No cloud envelope exists yet for this company.');
      return false;
    }
    const parsed = JSON.parse(pullRes.envelope.encrypted_payload ?? '{}') as WorkspaceEnvelope;
    const sha = pullRes.baseSha256 ?? pullRes.envelope.payload_sha256 ?? ZERO_SHA256;
    await saveLocalEnvelope(
      companyId,
      { ...parsed, accounts: (parsed.accounts ?? []).map((a) => ({ code: a.code, amount: a.amount })) },
      sha,
      sha,
    );
    setLocalSha256(sha);
    setBaseSha256(sha);
    setCloudSha256(sha);
    setConflictDetected(false);
    setSyncStatus('cloud_pulled');
    return true;
  };

  const handlePushSync = async () => {
    try {
      setError(null);
      setDriveWarning(null);
      setLoading(true);
      const local = await loadLocalEnvelope(companyId);
      if (!local) {
        throw new Error('NO_LOCAL_ENVELOPE');
      }

      let resolution: ConflictResolution | undefined;
      if (conflictDetected) {
        if (resolutionChoice === 'cloud') {
          await applyCloudEnvelope();
          return;
        }
        if (resolutionChoice === 'manual') {
          setDriveWarning('Manual review selected: nothing was written. Export both copies before deciding.');
          return;
        }
        resolution = 'keep_local';
      }

      const pushRes = (await apiClient.pushWorkspaceSync(companyId, {
        envelope: local.envelope,
        // An unknown ancestor is sent as the empty digest; the server then refuses the write
        // unless the cloud really is empty or the user explicitly chooses "Keep Local".
        baseSha256: local.baseSha256 ?? ZERO_SHA256,
        resolution,
      })) as SyncPushResponse;

      const newBase = pushRes.baseSha256 ?? local.sha256;
      await saveLocalEnvelope(companyId, local.envelope, local.sha256, newBase);
      setBaseSha256(newBase);
      setCloudSha256(newBase);

      if (getCachedGoogleAccessToken()) {
        await writeAppDataEnvelope(companyId, local.envelope, null);
      }

      await flushSyncOutbox(apiClient, companyId);
      setPendingCount((await listPendingMutations(companyId)).length);
      setConflictDetected(false);
      setSyncStatus('synced');
    } catch (err: unknown) {
      if (isConflictError(err)) {
        markConflict(err);
      } else {
        const message = err instanceof Error ? err.message : 'PUSH_FAILED';
        setError(message);
        if (message.includes('CONFLICT')) {
          setConflictDetected(true);
        }
      }
    } finally {
      setLoading(false);
    }
  };

  const handlePullFromCloud = async () => {
    try {
      setError(null);
      setDriveWarning(null);
      setLoading(true);
      await applyCloudEnvelope();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'CLOUD_PULL_FAILED');
    } finally {
      setLoading(false);
    }
  };

  const handleReplayOutbox = async () => {
    try {
      setError(null);
      setDriveWarning(null);
      setLoading(true);
      const flushed = await flushSyncOutbox(apiClient, companyId);
      setPendingCount((await listPendingMutations(companyId)).length);
      setDriveWarning(flushed > 0 ? `Replayed ${flushed} queued envelope(s).` : 'No replayable queued envelopes.');
    } catch (err: unknown) {
      if (isConflictError(err)) {
        markConflict(err);
      } else {
        setError(err instanceof Error ? err.message : 'OUTBOX_REPLAY_FAILED');
      }
    } finally {
      setLoading(false);
    }
  };

  const handlePullFromDrive = async () => {
    try {
      setError(null);
      setDriveWarning(null);
      setLoading(true);
      const driveFile = await readAppDataEnvelope(companyId);
      if (!driveFile) {
        setDriveWarning('No remote Drive AppData envelope exists yet for this company.');
        return;
      }
      await saveLocalEnvelope(
        companyId,
        {
          ...driveFile.envelope,
          accounts: driveFile.envelope.accounts.map((a) => ({ code: a.code, amount: a.amount })),
        },
        driveFile.sha256,
        driveFile.sha256,
      );
      setLocalSha256(driveFile.sha256);
      setBaseSha256(driveFile.sha256);
      setSyncStatus('drive_pulled');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'DRIVE_PULL_FAILED');
    } finally {
      setLoading(false);
    }
  };

  const handleCreateBackup = async () => {
    try {
      setError(null);
      setDriveWarning(null);
      setLoading(true);
      const local = await loadLocalEnvelope(companyId);
      if (!local) {
        throw new Error('NO_LOCAL_ENVELOPE');
      }
      const snapshotJson = JSON.stringify(local.envelope);
      await apiClient.createWorkspaceBackup(companyId, {
        label: `Manual Backup ${new Date().toISOString()}`,
        snapshotJson,
        snapshotSha256: local.sha256,
      });

      try {
        await uploadRollingDriveBackup(companyId, 'Manual Backup', snapshotJson, local.sha256);
      } catch (driveErr: unknown) {
        setDriveWarning(
          driveErr instanceof Error
            ? `Saved server backup, but Drive backup failed: ${driveErr.message}`
            : 'Saved server backup, but Drive upload failed.',
        );
      }

      const listB = (await apiClient.listWorkspaceBackups(companyId)) as
        | { backups?: Array<{ id: string; label: string; created_at: string }> }
        | Array<{ id: string; label: string; created_at: string }>;
      if (Array.isArray(listB)) {
        setBackups(listB);
      } else if (listB && Array.isArray(listB.backups)) {
        setBackups(listB.backups);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'BACKUP_CREATE_FAILED');
    } finally {
      setLoading(false);
    }
  };

  if (loading && backups.length === 0) {
    return (
      <div className="p-6 bg-slate-900 text-slate-100 rounded-lg" data-testid="cloud-drive-sync-panel">
        <h2 className="text-xl font-semibold mb-2">3-Layer Cloud &amp; Drive Sync</h2>
        <p role="status" className="text-slate-400">
          Loading sync status and encrypted vault...
        </p>
      </div>
    );
  }

  return (
    <div
      className="p-6 bg-slate-900 text-slate-100 rounded-lg shadow-xl space-y-6"
      data-testid="cloud-drive-sync-panel"
    >
      <div className="flex items-center justify-between border-b border-slate-800 pb-4">
        <div>
          <h2 className="text-xl font-semibold">3-Layer Cloud &amp; Drive Sync</h2>
          <p className="text-sm text-slate-400">
            IndexedDB local-first store, Cloud SQL / Firestore sync &amp; Google Drive AppData.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleConnectWorkspace()}
          className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white font-medium rounded text-sm transition-colors"
        >
          Connect Google Workspace
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="p-4 bg-red-950/80 border border-red-700 text-red-200 rounded text-sm flex flex-wrap items-center justify-between gap-2"
        >
          <span>{error}</span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => void loadState()}
              className="px-2.5 py-1 bg-red-800 hover:bg-red-700 text-white rounded text-xs font-medium"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => setError(null)}
              className="text-red-300 hover:text-white text-xs underline"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {driveWarning && (
        <div
          role="status"
          className="p-3 bg-amber-950/70 border border-amber-700 text-amber-200 rounded text-xs flex flex-wrap items-center justify-between gap-2"
        >
          <span>{driveWarning}</span>
          <button
            type="button"
            onClick={() => void loadState()}
            className="text-amber-100 underline hover:text-white"
          >
            Refresh Status
          </button>
        </div>
      )}

      {conflictDetected && (
        <div className="p-4 bg-amber-950/80 border border-amber-700 text-amber-200 rounded space-y-3">
          <h3 className="font-semibold text-amber-100">Sync Conflict Detected</h3>
          <p className="text-sm">Remote cloud envelope and local envelope have diverged. Choose a resolution strategy:</p>
          <p className="text-xs font-mono text-amber-100">
            local {shortHash(localSha256)} · base {shortHash(baseSha256)} · cloud {shortHash(cloudSha256)}
          </p>
          <div className="flex gap-4 items-center">
            <label className="text-sm flex items-center gap-2">
              <input
                type="radio"
                name="resolution"
                checked={resolutionChoice === 'local'}
                onChange={() => setResolutionChoice('local')}
              />
              Keep Local
            </label>
            <label className="text-sm flex items-center gap-2">
              <input
                type="radio"
                name="resolution"
                checked={resolutionChoice === 'cloud'}
                onChange={() => setResolutionChoice('cloud')}
              />
              Pull Cloud
            </label>
            <label className="text-sm flex items-center gap-2">
              <input
                type="radio"
                name="resolution"
                checked={resolutionChoice === 'manual'}
                onChange={() => setResolutionChoice('manual')}
              />
              Manual Review
            </label>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="p-4 bg-slate-800/60 rounded border border-slate-700">
          <h3 className="text-sm font-medium text-slate-300 mb-1">Layer 1: IndexedDB Store</h3>
          <p className="text-2xl font-bold font-mono tabular-nums">{pendingCount} pending</p>
          <p className="text-xs text-slate-400 mt-1">Local outbox mutations queued.</p>
        </div>
        <div className="p-4 bg-slate-800/60 rounded border border-slate-700">
          <h3 className="text-sm font-medium text-slate-300 mb-1">Layer 2: Cloud SQL / Firestore</h3>
          <p className="text-lg font-semibold capitalize text-emerald-400">{syncStatus}</p>
          <p className="text-xs text-slate-400 mt-1">Serverless authoritative state.</p>
          <p className="text-xs font-mono text-slate-400 mt-1">base {shortHash(baseSha256)}</p>
          <p className="text-xs font-mono text-slate-400">cloud {shortHash(cloudSha256)}</p>
        </div>
        <div className="p-4 bg-slate-800/60 rounded border border-slate-700">
          <h3 className="text-sm font-medium text-slate-300 mb-1">Layer 3: Google Drive AppData</h3>
          <p className="text-lg font-semibold text-indigo-400">Hidden Envelope &amp; FP&amp;A App</p>
          <p className="text-xs text-slate-400 mt-1">5-snapshot rolling retention active.</p>
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={() => void handlePushSync()}
          disabled={loading}
          className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-medium rounded text-sm transition-colors"
        >
          Push Local Sync
        </button>
        <button
          type="button"
          onClick={() => void handlePullFromCloud()}
          disabled={loading}
          className="px-4 py-2 bg-sky-700 hover:bg-sky-600 disabled:opacity-50 text-white font-medium rounded text-sm transition-colors"
        >
          Pull from Cloud
        </button>
        <button
          type="button"
          onClick={() => void handlePullFromDrive()}
          disabled={loading}
          className="px-4 py-2 bg-indigo-700 hover:bg-indigo-600 disabled:opacity-50 text-white font-medium rounded text-sm transition-colors"
        >
          Pull from Drive AppData
        </button>
        <button
          type="button"
          onClick={() => void handleReplayOutbox()}
          disabled={loading || pendingCount === 0}
          className="px-4 py-2 bg-amber-700 hover:bg-amber-600 disabled:opacity-50 text-white font-medium rounded text-sm transition-colors"
        >
          Replay Queued ({pendingCount})
        </button>
        <button
          type="button"
          onClick={() => void handleCreateBackup()}
          disabled={loading}
          className="px-4 py-2 bg-slate-700 hover:bg-slate-600 disabled:opacity-50 text-white font-medium rounded text-sm transition-colors"
        >
          Create Drive Backup
        </button>
      </div>

      <div className="space-y-3">
        <h3 className="text-lg font-medium">FP&amp;A App Drive Backups (Rolling 5)</h3>
        {backups.length === 0 ? (
          <p className="text-sm text-slate-400">No rolling backups recorded yet.</p>
        ) : (
          <div className="space-y-2">
            {backups.map((b) => (
              <div key={b.id} className="flex items-center justify-between p-3 bg-slate-800/40 rounded border border-slate-700 text-sm">
                <div>
                  <p className="font-medium text-slate-200">{b.label}</p>
                  <p className="text-xs text-slate-400 font-mono">{b.created_at}</p>
                </div>
                <span className="text-xs px-2.5 py-1 bg-slate-700 text-slate-300 rounded">Retained</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
