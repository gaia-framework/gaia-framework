import { setTimeout as delay } from 'node:timers/promises';
import type { Run } from '../../core/domain/models/runs/Run.js';

export class RunPausedError extends Error {
  constructor(message = 'This run paused before finishing. Review any changes before retrying.') {
    super(message);
  }
}

function transient(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const { status, statusCode, code } = error as { status?: number; statusCode?: number; code?: string };
  return (
    [408, 429, 500, 502, 503, 504].includes(status ?? statusCode ?? 0) ||
    ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNREFUSED', 'SQLITE_BUSY', '57P03'].includes(code ?? '')
  );
}

/** Observe one accepted durable run. Only reads may be retried, never the original submission. */
export async function waitForCodeRun(
  read: () => Promise<Pick<Run, 'status' | 'statusDetail'> | null>,
  authorize: () => void,
  signal: AbortSignal,
  timeoutSeconds?: number,
) {
  // Absent an explicit Code policy, the durable engine owns all execution limits.
  const startedAt = Date.now();
  const deadline = timeoutSeconds === undefined ? Infinity : startedAt + timeoutSeconds * 1000;
  let failures = 0;
  while (true) {
    signal.throwIfAborted();
    authorize();
    let wait = Math.min(2500, 500 + Math.floor((Date.now() - startedAt) / 60000) * 500);
    try {
      const run = await read();
      failures = 0;
      if (run?.status === 'completed') return;
      if (run?.statusDetail === 'waiting_for_recovery' || run?.statusDetail === 'waiting_for_budget') {
        throw new RunPausedError();
      }
      if (!run || ['failed', 'timeout', 'interrupted', 'cancelled'].includes(run.status)) {
        throw new Error('Model run failed');
      }
    } catch (error) {
      if (!transient(error)) throw error;
      wait = Math.min(15000, 500 * 2 ** Math.min(5, ++failures));
    }
    const left = deadline - Date.now();
    if (left <= 0) {
      throw new RunPausedError('The run reached its configured time limit. Review the task before retrying.');
    }
    await delay(Math.min(wait, left), undefined, { signal });
  }
}
