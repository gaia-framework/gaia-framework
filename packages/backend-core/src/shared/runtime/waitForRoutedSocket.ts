import { setTimeout as delay } from 'node:timers/promises';
import type { RoutedSocketInvocationRouter } from '../application/services/routing/RoutedSocketInvocationRouter.js';
import { waitForSharedPromise } from './waitForSharedPromise.js';

const registrationTimeout = () => new Error('The command connection did not register in time');

async function lookupConnection(
  router: Pick<RoutedSocketInvocationRouter, 'isConnected'>,
  targetId: string,
  remainingMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(registrationTimeout()), remainingMs);
  });
  try {
    // The router lookup cannot be cancelled; the race also observes any late rejection.
    return await waitForSharedPromise(Promise.race([router.isConnected(targetId), timeout]), signal);
  } finally {
    clearTimeout(timer!);
  }
}

/** Wait only for registration; this never dispatches or retries a command. */
export async function waitForRoutedSocket(
  router: Pick<RoutedSocketInvocationRouter, 'isConnected'>,
  targetId: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    signal?.throwIfAborted();
    const lookupRemaining = deadline - Date.now();
    if (lookupRemaining <= 0) throw registrationTimeout();
    const connected = await lookupConnection(router, targetId, lookupRemaining, signal);
    signal?.throwIfAborted();
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw registrationTimeout();
    if (connected) return;
    await delay(Math.min(100, remaining), undefined, { signal });
  }
}
