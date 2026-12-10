import { createConfigService, loadConfigLayersFromFiles, type LoadConfigOptions } from './config.js';
import { isMemorySqliteFilename } from './VoiceHostingConfiguration.js';
import type { ConfigService } from '@gaia-framework/config';
import { LiveKitConnectionConfig } from './LiveKitConnectionConfig.js';

const connectionFields = ['deployment', 'apiUrl', 'websocketUrl', 'apiKey', 'apiSecret'] as const;

/**
 * Media consumes the normal YAML/env layers without API authority or unrelated components.
 * Storage and provider validation remain unchanged; API startup uses its full configuration.
 */
export function createVoiceMediaWorkerConfigService(options: LoadConfigOptions = {}): ConfigService {
  const configuration = loadConfigLayersFromFiles(options);
  const fields = [
    'nodeEnv', 'logging', 'observability', 'database', 'cache', 'objectStorage', 'voiceMedia'
  ] as const;
  const mediaConfiguration = Object.fromEntries(fields
    .filter(field => configuration[field] !== undefined)
    .map(field => [field, configuration[field]]));

  // The default voice connection inherits LiveKit credentials from realtimeMedia.
  // Retain only that connection, without enabling camera, webhook or staging services.
  if (configuration.voiceMedia?.livekit?.connectionSource !== 'explicit' && configuration.realtimeMedia) {
    mediaConfiguration.realtimeMedia = Object.fromEntries(connectionFields
      .filter(field => configuration.realtimeMedia[field] !== undefined)
      .map(field => [field, configuration.realtimeMedia[field]]));
  }

  const ai = configuration.ai as {
    llm?: { providers?: { openai?: unknown } };
    speech?: { live?: unknown };
  } | undefined;

  // The media host connects the voice providers; backend model providers and their
  // approval continuation credentials belong exclusively to API/Run processes.
  if (ai)
    mediaConfiguration.ai = {
      llm: { providers: { openai: ai.llm?.providers?.openai } },
      speech: { live: ai.speech?.live }
    };

  const config = createConfigService(mediaConfiguration);
  validateInheritedConnection(config);

  if (config.getString('database.type') === 'sqlite'
    && isMemorySqliteFilename(config.getString('database.sqlite.filename')))
    throw new Error('A separate voice media process cannot share SQLite :memory:. Use a shared SQLite file or PostgreSQL; in-memory databases require inline hosting.');

  return config;
}

function validateInheritedConnection(config: ConfigService): void {
  if (config.getString('voiceMedia.livekit.connectionSource') !== 'realtimeMedia')
    return;

  const connection = Object.fromEntries(connectionFields.map(field =>
    [field, config.getString(`realtimeMedia.${field}`)]));
  const configured = connectionFields.slice(1).some(field => Boolean(connection[field]));
  const requiresMediaWorker = config.getOptionalBoolean('ai.speech.live.familiar.enabled')
    || (config.getOptionalBoolean('ai.speech.live.enabled') && !config.getBoolean('voiceMedia.primaryWebSocketRollback'));
  const required = requiresMediaWorker && config.getOptionalString('ai.speech.live.clientTransport') === 'webrtc';

  if (configured || required)
    LiveKitConnectionConfig.parse(connection);
}
