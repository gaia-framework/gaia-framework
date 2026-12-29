import { setTimeout as delay } from 'node:timers/promises';
import type { Run } from '../../../core/domain/models/runs/Run.js';
import type { RunCancellationResult } from '../../../core/domain/services/runs/RunEngine.js';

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

// A slow status read must not pin the workspace after Stop. Always remove
// the listener when the read wins, even during a multi-day run.
async function observe<T>(read: () => Promise<T>, signal: AbortSignal) {
  signal.throwIfAborted();
  let interrupt: () => void;
  const cancellation = new Promise<never>((_, reject) => {
    interrupt = () => reject(signal.reason);
    signal.addEventListener('abort', interrupt, { once: true });
  });
  try {
    return await Promise.race([cancellation, read()]);
  } finally {
    signal.removeEventListener('abort', interrupt!);
  }
}

/** A cancellation request can be accepted before the durable worker has stopped. */
export async function cancelCodeRun(
  runId: string,
  cancel: () => Promise<RunCancellationResult>,
  read: () => Promise<Pick<Run, 'id' | 'status'> | null>,
  confirmation = AbortSignal.timeout(15_000),
) {
  try {
    // Retrying cancellation is safe only for the same immutable run.
    const receipt = await observe(cancel, confirmation)
      .catch(() => observe(cancel, confirmation))
      .catch(() => undefined);
    if (receipt?.runId === runId && receipt.status === 'cancelled') return true;

    let pause = 100;
    while (!confirmation.aborted) {
      const run = await observe(read, confirmation).catch((error) => {
        if (!transient(error)) throw error;
        return undefined;
      });
      if (run === null || (run && run.id !== runId)) return false;
      if (run && ['completed', 'failed', 'cancelled'].includes(run.status)) return true;
      await delay(pause, undefined, { signal: confirmation });
      pause = Math.min(1000, pause * 2);
    }
  } catch {
    // A timeout or unavailable status leaves the operation unconfirmed.
  }
  return false;
}

/** Observe one accepted durable run. Only reads may be retried, never the original submission. */
export async function waitForCodeRun(
  read: () => Promise<Pick<Run, 'status' | 'statusDetail' | 'errorCode'> | null>,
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
      const run = await observe(read, signal);
      signal.throwIfAborted();
      failures = 0;
      if (run?.status === 'completed') return;
      checkRunState(run);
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

function checkRunState(run: Pick<Run, 'status' | 'statusDetail' | 'errorCode'> | null) {
  if (run?.status === 'failed' && run.errorCode === 'team_decision_required') {
    throw new RunPausedError(
      'The lead did not finish reviewing the team’s work. Check agent activity and any changes before retrying.',
    );
  }
  if (run?.statusDetail === 'waiting_for_recovery' || run?.statusDetail === 'waiting_for_budget') {
    throw new RunPausedError();
  }
  if (!run || ['failed', 'timeout', 'interrupted', 'cancelled'].includes(run.status)) {
    throw new Error('Model run failed');
  }
}
