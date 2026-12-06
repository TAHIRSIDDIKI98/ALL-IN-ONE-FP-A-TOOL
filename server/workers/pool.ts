import { cpus } from 'node:os';
import { Worker } from 'node:worker_threads';
import {
  executeComputeTask,
  type ComputeTask,
  type ComputeTaskResult,
} from './tasks.js';

/**
 * Bounded compute worker pool (`WI-0095B`, `DESK1`, `FC4`, `U10`, `Q4`).
 *
 * Shapes:
 * - **`threads`** — real `node:worker_threads` workers, capped at `maxWorkers` concurrently active.
 *   Used by the packaged desktop build so a Monte Carlo or a scale rollup never blocks the API event
 *   loop.
 * - **`inline`** — the same task contract executed in-process. This is the default under `tsx` /
 *   Vitest, where worker entry points are TypeScript rather than pre-compiled `.js`, and it is
 *   byte-identical because both paths call `executeComputeTask`.
 *
 * Two invariants: concurrency never exceeds `maxWorkers`, and a failed task rejects the caller's
 * promise with the real error (never a swallowed `undefined`).
 */

export type PoolMode = 'threads' | 'inline';

export interface ComputeWorkerPoolOptions {
  readonly maxWorkers?: number;
  readonly enableThreads?: boolean;
  /** Test seam: override the worker entry point so a real thread can be exercised in-suite. */
  readonly workerUrl?: URL;
}

export interface ComputeWorkerPool {
  readonly mode: PoolMode;
  readonly maxWorkers: number;
  readonly activeCount: number;
  readonly pendingCount: number;
  run<T extends ComputeTaskResult>(task: ComputeTask): Promise<T>;
  shutdown(): Promise<void>;
}

export function defaultMaxWorkers(): number {
  return Math.min(4, Math.max(1, cpus().length - 1));
}

interface PendingJob {
  readonly id: number;
  readonly task: ComputeTask;
  readonly resolve: (value: ComputeTaskResult) => void;
  readonly reject: (error: Error) => void;
}

interface PoolInternals {
  readonly mode: PoolMode;
  readonly maxWorkers: number;
  readonly queue: PendingJob[];
  readonly active: Map<number, PendingJob>;
  readonly workers: Worker[];
  shuttingDown: boolean;
  nextId: number;
}

function drain(internals: PoolInternals, workerUrl: URL | undefined, onError: (error: Error) => void): void {
  while (internals.active.size < internals.maxWorkers && internals.queue.length > 0) {
    const job = internals.queue.shift();
    if (job === undefined) return;
    internals.active.set(job.id, job);

    if (internals.mode === 'inline') {
      // Deterministic in-process execution: identical task contract, zero thread overhead.
      Promise.resolve()
        .then(() => executeComputeTask(job.task) as ComputeTaskResult)
        .then((result) => {
          internals.active.delete(job.id);
          job.resolve(result);
          drain(internals, workerUrl, onError);
        })
        .catch((error: unknown) => {
          internals.active.delete(job.id);
          onError(error instanceof Error ? error : new Error(String(error)));
          job.reject(error instanceof Error ? error : new Error(String(error)));
          drain(internals, workerUrl, onError);
        });
      continue;
    }

    if (workerUrl === undefined) {
      internals.active.delete(job.id);
      const error = new Error('COMPUTE_POOL_NO_WORKER_ENTRY: thread mode needs a worker entry point.');
      onError(error);
      job.reject(error);
      continue;
    }

    const worker = new Worker(workerUrl);
    internals.workers.push(worker);
    const finish = (): void => {
      internals.active.delete(job.id);
      const index = internals.workers.indexOf(worker);
      if (index >= 0) internals.workers.splice(index, 1);
      void worker.terminate();
      drain(internals, workerUrl, onError);
    };

    worker.once('message', (message: { id: number; ok: boolean; result?: unknown; error?: string }) => {
      if (message.ok) {
        job.resolve(message.result as ComputeTaskResult);
      } else {
        const error = new Error(message.error ?? 'COMPUTE_TASK_FAILED');
        onError(error);
        job.reject(error);
      }
      finish();
    });
    worker.once('error', (error: Error) => {
      onError(error);
      job.reject(error);
      finish();
    });
    worker.once('exit', (code) => {
      if (code !== 0 && internals.active.has(job.id)) {
        const error = new Error(`COMPUTE_WORKER_EXIT: worker exited with code ${String(code)}.`);
        onError(error);
        job.reject(error);
        finish();
      }
    });
    worker.postMessage({ id: job.id, task: job.task });
  }
}

export function createComputeWorkerPool(options: ComputeWorkerPoolOptions = {}): ComputeWorkerPool {
  const maxWorkers = Math.max(1, options.maxWorkers ?? defaultMaxWorkers());
  const mode: PoolMode = options.enableThreads === true ? 'threads' : 'inline';
  const internals: PoolInternals = {
    mode,
    maxWorkers,
    queue: [],
    active: new Map(),
    workers: [],
    shuttingDown: false,
    nextId: 1,
  };

  return {
    mode,
    maxWorkers,
    get activeCount() {
      return internals.active.size;
    },
    get pendingCount() {
      return internals.queue.length;
    },
    run<T extends ComputeTaskResult>(task: ComputeTask): Promise<T> {
      if (internals.shuttingDown) {
        return Promise.reject(new Error('COMPUTE_POOL_SHUTDOWN: the pool no longer accepts tasks.'));
      }
      return new Promise<T>((resolve, reject) => {
        const id = internals.nextId++;
        internals.queue.push({
          id,
          task,
          resolve: (value) => resolve(value as T),
          reject,
        });
        // Task failures reject the caller's promise; this hook exists so a worker-level error is
        // observed even when a listener order would otherwise leave it unhandled.
        drain(internals, options.workerUrl, () => undefined);
      });
    },
    async shutdown(): Promise<void> {
      internals.shuttingDown = true;
      for (const job of internals.queue.splice(0)) {
        job.reject(new Error('COMPUTE_POOL_SHUTDOWN: the pool was shut down before this task ran.'));
      }
      const workers = internals.workers.splice(0);
      await Promise.all(workers.map((worker) => worker.terminate()));
      internals.active.clear();
    },
  };
}

/**
 * Module-level pool used by the API (`WI-0095B`). Threads are off by default because the sandbox runs
 * TypeScript directly; the desktop build sets `enableThreads` once compiled `.js` workers exist.
 */
let sharedPool: ComputeWorkerPool | null = null;

export function getSharedComputePool(): ComputeWorkerPool {
  if (sharedPool === null) {
    sharedPool = createComputeWorkerPool({ enableThreads: false });
  }
  return sharedPool;
}

export async function shutdownSharedComputePool(): Promise<void> {
  if (sharedPool !== null) {
    await sharedPool.shutdown();
    sharedPool = null;
  }
}
