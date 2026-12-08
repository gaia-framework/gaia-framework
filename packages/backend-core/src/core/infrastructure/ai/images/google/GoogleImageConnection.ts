import type { ConfigService } from '@gaia-framework/config';
import { googleGenAiConnection, type GoogleGenAiConnection, type GoogleGenAiProvider } from '../../google/GoogleGenAiConnection.js';

export function googleImageConnection(config: ConfigService, id: GoogleGenAiProvider): GoogleGenAiConnection {
  if (id === 'google') return { kind: 'developer', apiKey: config.getString('ai.images.providers.google.apiKey') };
  const connection = googleGenAiConnection(config, id);
  if (connection.kind !== 'vertex') throw new Error('Vertex image generation requires a Vertex connection.');
  return { ...connection, location: config.getOptionalString('ai.images.providers.vertex.location')?.trim() || connection.location };
}
