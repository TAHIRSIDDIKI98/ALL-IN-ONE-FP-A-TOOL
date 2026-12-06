import { useCallback, useEffect, useState, type ReactElement } from 'react';
import type { ApiClient } from '../api/client.js';
import type {
  DesktopSyncCheckpoint,
  DesktopSyncMutationResponse,
  DesktopSyncStatusResponse,
} from '../../shared/desktopSync.js';

export interface DesktopSyncPanelProps {
  readonly client: ApiClient;
  readonly companyId: string;
  readonly isOwner: boolean;
  /** Bypasses the fetch for deterministic rendering and tests: `loading` | `error` | `empty`. */
  readonly forcedState?: 'loading' | 'error' | 'empty';
  readonly initialStatus?: DesktopSyncStatusResponse | null;
}

const ACTION_LABELS: Readonly<Record<string, string>> = {
  noop: 'Nothing to sync — local and cloud snapshots agree.',
  push_ready: 'This desktop has newer data. Push it to the cloud.',
  pull_ready: 'The cloud has newer data. Pull it into this desktop.',
  manual_review: 'Both sides changed. Choose which one to keep before syncing.',
  AUDIT_CHAIN_BROKEN: 'The audit chain does not verify, so syncing is blocked.',
};

function shortHash(hash: string): string {
  return hash.length > 12 ? `${hash.slice(0, 12)}…` : hash;
}

/**
 * Optional local↔cloud desktop sync panel (`WI-0098A`, `DESK1`, `D7`).
 *
 * Mounted on `/setup` (DEC-015): the operator can see whether this desktop is ahead, behind, in
 * agreement, or in conflict, and may push/pull only when the server says it is safe. A conflict
 * always requires an explicit choice — the panel never picks a side for the user.
 * Zero client money arithmetic, zero `.rounded-full` pills, no extra `<h1>`.
 */
export function DesktopSyncPanel({
  client,
  companyId,
  isOwner,
  forcedState,
  initialStatus = null,
}: DesktopSyncPanelProps): ReactElement {
  const [status, setStatus] = useState<DesktopSyncStatusResponse | null>(initialStatus);
  const [loadState, setLoadState] = useState<'loading' | 'idle' | 'error'>(
    forcedState === 'error' ? 'error' : forcedState === 'loading' ? 'loading' : initialStatus === null ? 'loading' : 'idle',
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(
    forcedState === 'error' ? 'Unable to load the desktop sync status from the server.' : null,
  );
  const [busy, setBusy] = useState<'push' | 'pull' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [resolution, setResolution] = useState<'prefer_local' | 'prefer_remote'>('prefer_local');
  const [lastCheckpoint, setLastCheckpoint] = useState<DesktopSyncCheckpoint | null>(
    initialStatus?.checkpoint ?? null,
  );

  const load = useCallback(async (): Promise<void> => {
    try {
      setLoadState('loading');
      setErrorMessage(null);
      const result = await client.getDesktopSyncStatus(companyId);
      setStatus(result);
      setLastCheckpoint(result.checkpoint);
      setLoadState('idle');
    } catch (error) {
      setLoadState('error');
      setErrorMessage(
        error instanceof Error ? error.message : 'Unable to load the desktop sync status.',
      );
    }
  }, [client, companyId]);

  useEffect(() => {
    if (forcedState !== undefined || initialStatus !== null) return;
    void load();
  }, [forcedState, initialStatus, load]);

  const applyMutation = (result: DesktopSyncMutationResponse, verb: string): void => {
    setLastCheckpoint(result.checkpoint);
    setStatus((previous) =>
      previous === null
        ? previous
        : {
            ...previous,
            firstSync: false,
            checkpoint: result.checkpoint,
            evaluation: { state: result.state, action: result.action },
            conflictNotice: null,
          },
    );
    setNotice(`${verb} succeeded. Checkpoint recorded at ${result.checkpoint.syncedAt}.`);
  };

  const handlePush = async (): Promise<void> => {
    if (!isOwner || lastCheckpoint === null) return;
    setBusy('push');
    setNotice(null);
    try {
      const result = await client.pushDesktopSync(companyId, {
        remoteLabel: lastCheckpoint.remoteLabel,
        localSnapshotSha256: lastCheckpoint.localSnapshotSha256,
        remoteSnapshotSha256: lastCheckpoint.remoteSnapshotSha256,
      });
      applyMutation(result, 'Push');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Push failed.');
    } finally {
      setBusy(null);
    }
  };

  const handlePull = async (): Promise<void> => {
    if (!isOwner || lastCheckpoint === null) return;
    setBusy('pull');
    setNotice(null);
    try {
      const conflict = status?.evaluation.state === 'conflict';
      const result = await client.pullDesktopSync(companyId, {
        remoteLabel: lastCheckpoint.remoteLabel,
        localSnapshotSha256: lastCheckpoint.localSnapshotSha256,
        remoteSnapshotSha256: lastCheckpoint.remoteSnapshotSha256,
        ...(conflict ? { resolution } : {}),
      });
      applyMutation(result, 'Pull');
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : 'Pull failed. Diverged snapshots need an explicit resolution.',
      );
    } finally {
      setBusy(null);
    }
  };

  if (loadState === 'loading') {
    return (
      <section className="rounded-lg border border-slate-200 bg-white p-6" data-testid="desktop-sync-panel">
        <h2 className="text-base font-semibold text-slate-900">Desktop Sync</h2>
        <p role="status" className="mt-2 text-xs text-slate-600">
          Loading local desktop sync status from the server…
        </p>
      </section>
    );
  }

  if (loadState === 'error') {
    return (
      <section className="rounded-lg border border-slate-200 bg-white p-6" data-testid="desktop-sync-panel">
        <h2 className="text-base font-semibold text-slate-900">Desktop Sync</h2>
        <p role="alert" className="mt-2 text-xs text-red-800">
          {errorMessage ?? 'Unable to load the desktop sync status.'}
        </p>
        <button
          type="button"
          onClick={() => {
            void load();
          }}
          className="mt-3 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          Retry
        </button>
      </section>
    );
  }

  const evaluation = status?.evaluation ?? { state: 'in_sync' as const, action: 'noop' };
  const conflict = evaluation.state === 'conflict';

  return (
    <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-6" data-testid="desktop-sync-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Desktop Sync</h2>
          <p className="text-xs text-slate-600">
            Offline-first workspace: this desktop keeps its own local store. Cloud sync is optional
            and never resolves a divergence on its own.
          </p>
        </div>
        <span className="rounded border border-slate-300 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700">
          Local offline workspace mode
        </span>
      </div>

      {status?.firstSync === true || lastCheckpoint === null ? (
        <p role="status" className="text-xs text-slate-700">
          No sync checkpoint yet. Create one from the desktop app after your first confirmed cloud
          push.
        </p>
      ) : (
        <dl className="grid gap-2 text-xs text-slate-700 sm:grid-cols-2">
          <div>
            <dt className="font-medium text-slate-900">Last checkpoint</dt>
            <dd className="font-mono text-[11px]">{shortHash(lastCheckpoint.localSnapshotSha256)}</dd>
          </div>
          <div>
            <dt className="font-medium text-slate-900">Recorded</dt>
            <dd className="font-mono text-[11px]">{lastCheckpoint.syncedAt}</dd>
          </div>
          <div>
            <dt className="font-medium text-slate-900">Remote</dt>
            <dd>{lastCheckpoint.remoteLabel}</dd>
          </div>
          <div>
            <dt className="font-medium text-slate-900">State</dt>
            <dd>{evaluation.state}</dd>
          </div>
        </dl>
      )}

      <p role="status" className="text-xs text-slate-700">
        {ACTION_LABELS[evaluation.action] ?? evaluation.action}
      </p>

      {conflict && (
        <div className="space-y-2 rounded border border-amber-300 bg-amber-50 p-3">
          <p className="text-xs font-medium text-amber-900">
            {status?.conflictNotice ?? 'Both sides changed. Choose which snapshot to keep.'}
          </p>
          <label className="flex items-center gap-2 text-xs text-amber-900">
            <span>Resolution</span>
            <select
              value={resolution}
              onChange={(event) => {
                setResolution(event.target.value === 'prefer_remote' ? 'prefer_remote' : 'prefer_local');
              }}
              className="rounded border border-amber-300 bg-white px-2 py-1 text-xs"
            >
              <option value="prefer_local">Keep this desktop (prefer_local)</option>
              <option value="prefer_remote">Keep the cloud copy (prefer_remote)</option>
            </select>
          </label>
        </div>
      )}

      {errorMessage !== null && (
        <p role="alert" className="text-xs text-red-800">
          {errorMessage}
        </p>
      )}
      {notice !== null && (
        <p role="status" className="text-xs text-emerald-800">
          {notice}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!isOwner || busy !== null || lastCheckpoint === null}
          onClick={() => {
            void handlePush();
          }}
          className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {busy === 'push' ? 'Pushing…' : 'Push to cloud'}
        </button>
        <button
          type="button"
          disabled={!isOwner || busy !== null || lastCheckpoint === null}
          onClick={() => {
            void handlePull();
          }}
          className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {busy === 'pull' ? 'Pulling…' : 'Pull from cloud'}
        </button>
        {!isOwner && (
          <span className="text-[11px] text-slate-600">
            Read-only: only owners and editors may run a sync.
          </span>
        )}
      </div>
    </section>
  );
}
