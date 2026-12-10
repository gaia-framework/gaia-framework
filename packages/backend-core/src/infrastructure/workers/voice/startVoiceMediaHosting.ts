import type { Container } from 'inversify';
import { familiarLiveEnabled } from '../../../core/infrastructure/ai/llm/providers/familiar/live/FamiliarLiveConfig.js';
import type { ConfigService } from '@gaia-framework/config';
import type { VoiceMediaWorkerDirectory } from '../../../core/infrastructure/services/voice/media/VoiceMediaWorkerDirectory.js';
import type { WorkerHostHandle } from '../../../shared/runtime/workers/WorkerHostHandle.js';
import { startVoiceMediaSupervisor } from './startVoiceMediaSupervisor.js';

export async function startVoiceMediaHosting(
  container: Container,
  config: ConfigService,
  directory: VoiceMediaWorkerDirectory,
  entrypoint?: URL
): Promise<WorkerHostHandle> {
  if (!familiarLiveEnabled(config) && (!config.getOptionalBoolean('ai.speech.live.enabled')
    || config.getOptionalBoolean('voiceMedia.primaryWebSocketRollback')))
    return { stop: async () => {} };

  if (config.getString('runtime.processRole') === 'worker')
    return { stop: async () => {} };

  if (config.getString('voiceMedia.worker.mode') === 'inline') {
    const { startInlineVoiceMediaHost } = await import('./startInlineVoiceMediaHost.js');

    return startInlineVoiceMediaHost(container, config, directory);
  }

  return startVoiceMediaSupervisor(config, directory, entrypoint);
}
