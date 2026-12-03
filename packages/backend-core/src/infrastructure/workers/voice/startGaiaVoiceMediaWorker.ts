import 'reflect-metadata';
import type { Knex } from 'knex';
import { createVoiceMediaWorkerConfigService } from '../../../config/VoiceMediaWorkerConfiguration.js';
import type { ConfigService } from '@gaia-framework/config';
import type { VoiceMediaPeerFactory } from '../../../core/domain/ports/speech/VoiceMediaPeer.js';
import type { VoiceRoomEngineFactory } from '../../../core/domain/ports/speech/VoiceRoomEngine.js';
import type { LoggerService } from '../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../core/infrastructure/di/types.js';
import { SharedTypes } from '../../../shared/di/types.js';
import { createVoiceMediaContainer } from './createVoiceMediaContainer.js';
import { startVoiceMediaHostFromContainer, type VoiceWorkerProviderFactory } from './startVoiceMediaHostFromContainer.js';

export type { VoiceWorkerProviderFactory } from './startVoiceMediaHostFromContainer.js';

/** Owns its services, but never starts the API, migrations, schedulers or Run workers. */
export async function startGaiaVoiceMediaWorker(
  factory: VoiceMediaPeerFactory,
  roomFactory?: VoiceRoomEngineFactory,
  providerFactory?: VoiceWorkerProviderFactory,
  options: { signal?: AbortSignal; config?: ConfigService } = {}
): Promise<{ endpoint: string; stop(): Promise<void> }> {
  const config = options.config ?? createVoiceMediaWorkerConfigService();
  const secret = process.env.GAIA_VOICE_MEDIA_PROCESS_SECRET ?? config.getOptionalString('voiceMedia.worker.sharedSecret');

  if (!secret || secret.length < 32)
    throw new Error('Voice media worker authentication is not configured');

  const container = createVoiceMediaContainer(config);
  const db = container.get<Knex>(SharedTypes.KnexClient);
  const logger = container.get<LoggerService>(CoreTypes.LoggerService);
  let closed: Promise<void> | undefined;

  const closeServices = () => closed ??= (async () => {
    try {
      await db.destroy();
    } finally {
      await logger.shutdown?.();
    }
  })();

  try {
    const host = await startVoiceMediaHostFromContainer(
      container, config, secret, factory, roomFactory, providerFactory,
      {
        host: process.env.GAIA_VOICE_MEDIA_HOST ?? '127.0.0.1',
        port: Number(process.env.GAIA_VOICE_MEDIA_PORT ?? 0),
        signal: options.signal
      }
    );
    let stopping: Promise<void> | undefined;

    return {
      endpoint: host.endpoint,
      stop: () => stopping ??= (async () => {
        try {
          await host.stop();
        } finally {
          await closeServices();
        }
      })()
    };
  } catch (error) {
    await closeServices();

    throw error;
  }
}
