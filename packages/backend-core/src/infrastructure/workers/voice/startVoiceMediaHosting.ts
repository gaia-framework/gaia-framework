import type { Container } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import { requiresConfiguredVoiceMediaWorker } from '../../../config/VoiceHostingConfiguration.js';
import type { VoiceMediaWorkerDirectory } from '../../../core/infrastructure/services/voice/media/VoiceMediaWorkerDirectory.js';
import type { WorkerHostHandle } from '../../../shared/runtime/workers/WorkerHostHandle.js';
import { startVoiceMediaSupervisor } from './startVoiceMediaSupervisor.js';

export async function startVoiceMediaHosting(
  container: Container,
  config: ConfigService,
  directory: VoiceMediaWorkerDirectory,
  entrypoint?: URL
): Promise<WorkerHostHandle> {
  if (!requiresConfiguredVoiceMediaWorker(config))
    return { stop: async () => {} };

  if (config.getString('runtime.processRole') === 'worker')
    return { stop: async () => {} };

  if (config.getString('voiceMedia.worker.mode') === 'inline') {
    const { startInlineVoiceMediaHost } = await import('./startInlineVoiceMediaHost.js');

    return startInlineVoiceMediaHost(container, config, directory);
  }

  return startVoiceMediaSupervisor(config, directory, entrypoint);
}
