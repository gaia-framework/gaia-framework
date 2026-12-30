import type { CodeClient } from '../CodeClient';

export type LocalReviewState = 'current' | 'offline' | 'changed' | 'denied' | 'retry';

function failureState(error: unknown): LocalReviewState {
  const status = (error as { status?: number })?.status;
  if (status === 503) return 'offline';
  return status === 403 ? 'denied' : 'retry';
}

/** Subscribe only while a local review is visible. Refreshes are read-only, with no implicit reruns. */
export function watchLocalReview(
  api: CodeClient,
  id: string,
  revision: string,
  version: number | undefined,
  lightweight: boolean | undefined,
  update: (result: LocalReviewState) => void,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let timer: number,
    pending = false,
    delay = 2000;
  const schedule = (ms: number) => {
    clearTimeout(timer);
    if (!signal.aborted) timer = window.setTimeout(check, ms);
  };
  async function check() {
    if (pending || document.hidden || signal.aborted) return;
    pending = true;
    try {
      // A stalled device should surface as retrying instead of hiding review actions indefinitely.
      const attempt = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
      const data = lightweight
        ? await api.freshness(id, attempt)
        : { version, current: (await api.compare(id, 'uncommitted', attempt)).revision === revision };
      if (signal.aborted) return;
      const freshness = data.current ? 'current' : 'changed';
      update(data.version === version ? freshness : 'retry');
      delay = 2000;
      schedule(data.version === version ? 30000 : 5000);
    } catch (error) {
      if (signal.aborted) return;
      const value = failureState(error);
      update(value);
      schedule(value === 'denied' ? 30000 : delay);
      delay = Math.min(delay * 2, 30000);
    } finally {
      pending = false;
    }
  }
  const resume = () => {
    if (!document.hidden && !pending) schedule(200);
  };
  window.addEventListener('focus', resume);
  window.addEventListener('online', resume);
  document.addEventListener('visibilitychange', resume);
  void check();
  return () => {
    controller.abort();
    clearTimeout(timer);
    window.removeEventListener('focus', resume);
    window.removeEventListener('online', resume);
    document.removeEventListener('visibilitychange', resume);
  };
}
