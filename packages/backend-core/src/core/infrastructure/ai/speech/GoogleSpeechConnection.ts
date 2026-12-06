import type { ConfigService } from '@gaia-framework/config';
import { googleGenAiConnection, type GoogleGenAiConnection } from '../google/GoogleGenAiConnection.js';

export type GoogleSpeechSurface = 'speech' | 'realtime' | 'translation';

// Model availability differs by endpoint. Never route audio outside the selected location.
const vertexSpeechLocations: Record<GoogleSpeechSurface, readonly string[]> = {
  speech: ['global', 'us', 'eu'],
  realtime: ['us', 'eu', 'us-central1', 'asia-south1'],
  translation: ['global'],
};

export function googleSpeechConnection(config: ConfigService, provider: 'google' | 'vertex', surface: GoogleSpeechSurface = 'speech'): GoogleGenAiConnection | undefined {
  if (provider === 'google') {
    const apiKey = config.getOptionalString('ai.llm.providers.google.apiKey')?.trim();
    return apiKey ? { kind: 'developer', apiKey } : undefined;
  }
  if (!config.getOptionalBoolean('ai.speech.providers.vertex.enabled')
      || !config.getOptionalString('ai.vertex.project')?.trim()
      || !config.getOptionalString('ai.vertex.location')?.trim()) return undefined;

  const connection = googleGenAiConnection(config, provider);
  if (connection.kind !== 'vertex') return undefined;

  const realtimeLocation = surface === 'realtime' ? config.getOptionalString('ai.speech.providers.vertex.realtimeLocation')?.trim() : undefined;
  const location = realtimeLocation || config.getOptionalString('ai.speech.providers.vertex.location')?.trim() || connection.location;
  if (!vertexSpeechLocations[surface].includes(location)) return undefined;

  return { ...connection, location };
}
