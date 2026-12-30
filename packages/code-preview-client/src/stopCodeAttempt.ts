import type { CodeSession } from './CodeClient';

type Snapshot = (signal: AbortSignal) => Promise<CodeSession>;

function retryable(error: unknown) {
  const status = (error as { status?: number } | null)?.status;
  return !status || status === 408 || status >= 500;
}

function canRepeatStop(error: unknown) {
  if (retryable(error)) return true;
  if ((error as { status?: number }).status === 409) return false;
  throw error;
}

/** Reconcile an ambiguous receipt against the same turn before repeating anything. */
export async function stopCodeAttempt(
  id: string,
  target: { attempt?: string; version: number },
  send: Snapshot,
  refresh: Snapshot,
  signal?: AbortSignal | null,
) {
  function request(operation: Snapshot) {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(12000);
    return operation(signal ? AbortSignal.any([signal, timeout]) : timeout);
  }

  function matches(snapshot: CodeSession) {
    return (
      snapshot.id === id &&
      snapshot.version >= target.version &&
      (target.attempt === undefined || snapshot.attempt === target.attempt)
    );
  }

  function settled(snapshot: CodeSession) {
    return matches(snapshot) && ['stopping', 'stopped', 'failed', 'review'].includes(snapshot.state);
  }

  for (let write = 0; write < 2; write++) {
    let retry = write === 0 && !!target.attempt;
    try {
      const receipt = await request(send);
      if (settled(receipt)) return receipt;
    } catch (error) {
      signal?.throwIfAborted();
      if (!canRepeatStop(error)) retry = false;
    }

    const current = await request(refresh);
    if (settled(current)) return current;
    if (!matches(current)) {
      throw new Error('The task changed. Check the current turn before stopping it.');
    }
    if (!retry || !['running', 'queued'].includes(current.state)) break;
  }
  throw new Error('The task is still active. Try Stop again.');
}
