import { setTimeout as delay } from 'node:timers/promises';
import type { SocketWrapper } from '../types/SocketWrapper.js';
import { SocketAuthorizationError } from '../types/SocketAuthorizationError.js';
import { waitForSharedPromise } from './waitForSharedPromise.js';

/** Retry only a typed, read-only authority dependency failure, before any command send. */
export async function assertSocketAuthorized(socket: SocketWrapper, deadlineAt: number, callerSignal?: AbortSignal): Promise<void> {
  callerSignal?.throwIfAborted();
  if (!socket.assertAuthorized) return;
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) throw new Error('invocation_deadline_exceeded');
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new SocketAuthorizationError('unavailable')), remaining);
  const signal = callerSignal ? AbortSignal.any([callerSignal, deadline.signal]) : deadline.signal;
  let backoff = 100;
  try {
    for (;;) {
      signal.throwIfAborted();
      try {
        await waitForSharedPromise(Promise.resolve().then(() => socket.assertAuthorized?.()), signal);
        signal.throwIfAborted();
        return;
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof SocketAuthorizationError) || error.reason !== 'unavailable') throw error;
        await delay(Math.min(backoff, Math.max(1, deadlineAt - Date.now())), undefined, { signal });
        backoff = Math.min(1_000, backoff * 2);
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
