/** Cancels only this caller's wait; the shared operation continues for other callers. */
export function waitForSharedPromise<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;

  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', abort);
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };

    signal.addEventListener('abort', abort, { once: true });
    promise.then(value => {
      cleanup();
      resolve(value);
    }, error => {
      cleanup();
      reject(error);
    });

    if (signal.aborted) abort();
  });
}
