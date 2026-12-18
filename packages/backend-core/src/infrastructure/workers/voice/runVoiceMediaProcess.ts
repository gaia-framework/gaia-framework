import type { ConfigService } from '@gaia-framework/config';
import { shutdownGaiaTelemetry } from '../../telemetry/instrumentation.js';
import { loadVoiceMediaRuntime } from './loadVoiceMediaRuntime.js';
import { startGaiaVoiceMediaWorker, type VoiceWorkerProviderFactory } from './startGaiaVoiceMediaWorker.js';

/** Shared process bootstrap; native handles never outlive their supervising parent. */
export async function runVoiceMediaProcess(config?: ConfigService, providerFactory?: VoiceWorkerProviderFactory): Promise<void> {
  // The parent can disappear while the process is importing its composition modules.
  if (process.send && !process.connected)
    return;

  const controller = new AbortController();
  let runtime: Awaited<ReturnType<typeof loadVoiceMediaRuntime>> | undefined;
  let worker: Awaited<ReturnType<typeof startGaiaVoiceMediaWorker>> | undefined;
  let stopping: Promise<void> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;

  const stop = () => stopping ??= (async () => {
    try {
      await worker?.stop();
    } finally {
      try {
        await runtime?.disposeVoiceMediaRuntime();
      } finally {
        try {
          await shutdownGaiaTelemetry();
        } finally {
          clearTimeout(deadline);
          removeListeners();

          if (process.connected)
            process.send?.({ type: 'voice-media-stopped' }, () => process.connected && process.disconnect());
        }
      }
    }
  })();

  const requestStop = () => {
    if (controller.signal.aborted)
      return;

    controller.abort();
    // Leave time for archival before the chart's 60-second termination deadline.
    // The supervisor retains its own shorter bound for an unresponsive child.
    deadline = setTimeout(() => {
      console.error('Voice media shutdown exceeded its deadline; durable recovery is required');
      process.exit(1);
    }, 50000);
    deadline.unref();

    if (worker)
      void stop().catch(reportShutdownFailure);
  };

  const onMessage = (value: unknown) => {
    if (value && typeof value === 'object' && 'type' in value && value.type === 'voice-media-stop')
      requestStop();
  };

  const removeListeners = () => {
    process.removeListener('SIGTERM', requestStop);
    process.removeListener('SIGINT', requestStop);
    process.removeListener('disconnect', requestStop);
    process.removeListener('message', onMessage);
  };

  process.once('SIGTERM', requestStop);
  process.once('SIGINT', requestStop);
  process.once('disconnect', requestStop);
  process.on('message', onMessage);

  try {
    runtime = await loadVoiceMediaRuntime();
    controller.signal.throwIfAborted();
    const loaded = runtime;

    worker = await startGaiaVoiceMediaWorker(
      (events, video) => video ? new loaded.VideoVoicePeer(events) : new loaded.NativeVoicePeer(events),
      (options, events) => new loaded.LiveKitVoiceRoom(options, events),
      providerFactory,
      { signal: controller.signal, config }
    );

    if (controller.signal.aborted) {
      await stop();

      return;
    }

    if (process.connected)
      process.send?.({ type: 'voice-media-ready', endpoint: worker.endpoint }, error => {
        if (error)
          requestStop();
      });
    else
      console.log(JSON.stringify({ type: 'voice-media-ready', endpoint: worker.endpoint }));
  } catch (error) {
    await stop();

    if (!controller.signal.aborted)
      throw error;
  }
}

function reportShutdownFailure(error: unknown): void {
  console.error('Voice media shutdown failed', { name: error instanceof Error ? error.name : 'UnknownError' });
  process.exitCode = 1;
}
