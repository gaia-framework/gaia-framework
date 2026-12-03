/** Own the harness deadline independently of a fetch implementation honoring its signal. */
export function webAcceptanceRequestDeadline(original: AbortSignal, milliseconds: number) {
  original.throwIfAborted();

  const controller = new AbortController();
  const owners = new Set(['setup', 'body']);
  let closed = false;
  let reject: (reason: unknown) => void;
  const failure = new Promise<never>((_resolve, rejectPromise) => { reject = rejectPromise; });
  // A completed stream may be abandoned by its consumer. Keep later aborts handled.
  void failure.catch(() => {});

  const dispose = () => {
    if (closed) return;

    closed = true;
    clearTimeout(timer);
    original.removeEventListener('abort', originalAbort);
  };
  const abort = (reason: unknown) => {
    if (closed) return;

    controller.abort(reason);
    reject(reason);
    dispose();
  };
  const originalAbort = () => abort(original.reason);
  const timer = setTimeout(() => abort(new DOMException('Acceptance request deadline exceeded', 'TimeoutError')), milliseconds);

  timer.unref();
  original.addEventListener('abort', originalAbort, { once: true });

  if (original.aborted) originalAbort();

  return {
    signal: controller.signal,
    wait: <T>(operation: Promise<T>): Promise<T> => Promise.race([failure, operation]),
    release(owner: 'setup' | 'body') {
      owners.delete(owner);

      if (!owners.size) dispose();
    },
    dispose,
  };
}
