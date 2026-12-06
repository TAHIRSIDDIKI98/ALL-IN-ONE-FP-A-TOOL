import { parentPort } from 'node:worker_threads';
import { executeComputeTask, type ComputeTask } from './tasks.js';

/**
 * Worker-thread entry point (`WI-0095B`).
 *
 * The thread owns exactly one task and reports either the exact task result or the error message —
 * failures are propagated, never swallowed (`S-SWALLOW`). All math stays inside the pure `/core`
 * engines that `executeComputeTask` calls.
 */

interface WorkerRequest {
  readonly id: number;
  readonly task: ComputeTask;
}

interface WorkerReply {
  readonly id: number;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: string;
}

if (parentPort === null) {
  throw new Error('COMPUTE_WORKER_NO_PORT: this module only runs inside a worker thread.');
}

const port = parentPort;
port.on('message', (message: WorkerRequest) => {
  try {
    const result = executeComputeTask(message.task);
    const reply: WorkerReply = { id: message.id, ok: true, result };
    port.postMessage(reply);
  } catch (error) {
    const reply: WorkerReply = {
      id: message.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
    port.postMessage(reply);
  }
});
