import { randomBytes } from 'node:crypto';
import type { Container } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import type { VoiceMediaWorkerDirectory } from '../../../core/infrastructure/services/voice/media/VoiceMediaWorkerDirectory.js';
import type { WorkerHostHandle } from '../../../shared/runtime/workers/WorkerHostHandle.js';
import { loadVoiceMediaRuntime } from './loadVoiceMediaRuntime.js';
import { startVoiceMediaHostFromContainer } from './startVoiceMediaHostFromContainer.js';
import { startExternalVoiceMediaDirectory } from './startExternalVoiceMediaDirectory.js';

/** Explicit single-process hosting; native failures share the API process boundary. */
export async function startInlineVoiceMediaHost(
  container: Container,
  config: ConfigService,
  directory: VoiceMediaWorkerDirectory
): Promise<WorkerHostHandle> {
  const runtime = await loadVoiceMediaRuntime();
  const secret = randomBytes(32).toString('hex');
  let host: Awaited<ReturnType<typeof startVoiceMediaHostFromContainer>> | undefined;

  try {
    host = await startVoiceMediaHostFromContainer(
      container, config, secret,
      (events, video) => video ? new runtime.VideoVoicePeer(events) : new runtime.NativeVoicePeer(events),
      (options, events) => new runtime.LiveKitVoiceRoom(options, events)
    );
    const discovery = await startExternalVoiceMediaDirectory(directory, [host.endpoint], secret);
    const media = host;
    let stopping: Promise<void> | undefined;

    return {
      stop: () => stopping ??= (async () => {
        try {
          await discovery.stop();
        } finally {
          try {
            await media.stop();
          } finally {
            await runtime.disposeVoiceMediaRuntime();
          }
        }
      })()
    };
  } catch (error) {
    try {
      await host?.stop();
    } finally {
      await runtime.disposeVoiceMediaRuntime();
    }

    throw error;
  }
}
