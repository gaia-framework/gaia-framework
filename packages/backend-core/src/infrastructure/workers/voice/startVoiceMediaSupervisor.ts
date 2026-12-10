import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { familiarLiveEnabled } from '../../../core/infrastructure/ai/llm/providers/familiar/live/FamiliarLiveConfig.js';
import type { ConfigService } from '@gaia-framework/config';
import type { VoiceMediaWorkerDirectory } from '../../../core/infrastructure/services/voice/media/VoiceMediaWorkerDirectory.js';
import type { WorkerHostHandle } from '../../../shared/runtime/workers/WorkerHostHandle.js';
import { startExternalVoiceMediaDirectory } from './startExternalVoiceMediaDirectory.js';
import { launchVoiceMediaProcess } from './SupervisedVoiceMediaProcess.js';

/** Native media stays outside the API. Crash recovery starts a fresh worker, never old microphone audio. */
export async function startVoiceMediaSupervisor(
  config: ConfigService,
  directory: VoiceMediaWorkerDirectory,
  entrypoint?: URL
): Promise<WorkerHostHandle> {
  if (!familiarLiveEnabled(config) && (!config.getOptionalBoolean('ai.speech.live.enabled')
    || config.getOptionalBoolean('voiceMedia.primaryWebSocketRollback')))
    return { stop: async () => {} };

  if (config.getString('voiceMedia.worker.mode') === 'external') {
    return startExternalVoiceMediaDirectory(
      directory,
      config.getStringArray('voiceMedia.worker.endpoints'),
      config.getString('voiceMedia.worker.sharedSecret')
    );
  }

  entrypoint ??= new URL(import.meta.resolve('@gaia-framework/backend-core/workers/voice-media'));

  const controller = new AbortController();
  const secret = randomBytes(32).toString('hex');
  const file = fileURLToPath(entrypoint);
  const args: string[] = [];

  for (let i = 2; i < process.argv.length; i++)
    if (process.argv[i] === '--config' && process.argv[i + 1])
      args.push('--config', process.argv[++i]);

  let current = await launchVoiceMediaProcess(file, args, secret, directory, controller.signal);
  const monitor = (async () => {
    // Two replacements per API lifetime bound a native crash loop. Qualification failures
    // never change provider transport, and further attempts require an operator restart.
    for (let attempt = 0; attempt < 2; attempt++) {
      await current.exited;

      if (controller.signal.aborted)
        return;

      await delay(1000 * (attempt + 1), undefined, { signal: controller.signal });

      current = await launchVoiceMediaProcess(file, args, secret, directory, controller.signal);
    }
  })().catch(() => {
    if (!controller.signal.aborted)
      directory.clear();
  });

  return {
    stop: async () => {
      controller.abort();

      await current.stop();
      await monitor;

      directory.clear();
    }
  };
}
