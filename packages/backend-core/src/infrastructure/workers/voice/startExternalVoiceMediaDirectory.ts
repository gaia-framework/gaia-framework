import type { VoiceMediaWorkerDirectory } from '../../../core/infrastructure/services/voice/media/VoiceMediaWorkerDirectory.js';
import type { WorkerHostHandle } from '../../../shared/runtime/workers/WorkerHostHandle.js';

/** Admission discovery only. Active session channels remain pinned and are never replayed to another worker. */
export async function startExternalVoiceMediaDirectory(
  directory: VoiceMediaWorkerDirectory,
  endpoints: string[],
  secret: string
): Promise<WorkerHostHandle> {
  const controller = new AbortController();
  let pending: Promise<void> | undefined;
  directory.configure(endpoints, secret);

  for (const endpoint of endpoints)
    directory.setAvailable(endpoint, false);

  const update = () => pending ??= Promise.all(endpoints.map(async endpoint => {
    const url = new URL('/health/ready', endpoint);
    url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';

    try {
      const response = await fetch(url, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(1000)]), redirect: 'error' });
      const body: unknown = await response.json();
      directory.setAvailable(
        endpoint,
        response.ok && !!body && typeof body === 'object' && 'ready' in body
        && body.ready === true
      );
    } catch {
      directory.setAvailable(endpoint, false);
    }
  })).then(() => {}).finally(() => {
    pending = undefined;
  });

  await update();

  const timer = setInterval(() => {
    void update();
  }, 2000);
  timer.unref();

  return {
    stop: async () => {
      controller.abort();
      clearInterval(timer);

      await pending;

      directory.clear();
    }
  };
}
