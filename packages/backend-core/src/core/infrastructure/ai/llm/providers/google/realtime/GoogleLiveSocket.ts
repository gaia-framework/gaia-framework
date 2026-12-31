import type { ConfigService } from '@gaia-framework/config';
import { GoogleAuth } from 'google-auth-library';
import WebSocket from 'ws';
import { AppError } from '../../../../../../../shared/types/errorTypes.js';
import type { GoogleGenAiConnection } from '../../../../google/GoogleGenAiConnection.js';
import { googleSpeechConnection, type GoogleSpeechSurface } from '../../../../speech/GoogleSpeechConnection.js';
import type { ClientEvent } from './types.js';

const vertexAuth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });

export class VertexLiveAuthorizationError extends Error {
  constructor() {
    super('Vertex Live authentication failed.');
  }
}

export function googleLiveModel(model: string, connection?: GoogleGenAiConnection): string {
  return connection?.kind === 'vertex'
    ? `projects/${connection.project}/locations/${connection.location}/publishers/google/models/${model}`
    : `models/${model}`;
}

export function openGoogleLiveSocket(config: ConfigService, provider: 'google' | 'vertex' = 'google', surface: GoogleSpeechSurface = 'realtime', maxPayload = 2 * 1024 * 1024): WebSocket {
  const connection = googleSpeechConnection(config, provider, surface);
  if (!connection) throw new AppError(503, 'Speech provider is not configured.');

  const limits = { handshakeTimeout: 10_000, maxPayload };
  if (connection.kind === 'developer') {
    return new WebSocket('wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent', {
      ...limits, headers: { 'x-goog-api-key': connection.apiKey },
    });
  }

  const host = vertexLiveHost(connection.location);

  return new WebSocket(`wss://${host}/ws/google.cloud.aiplatform.v1.LlmBidiService/BidiGenerateContent`, {
    ...limits,
    // A resumed session opens a new handshake and gets current ADC headers.
    finishRequest(request) {
      void vertexAuth.getRequestHeaders().then(headers => {
        if (request.destroyed) return;

        headers.forEach((value, name) => request.setHeader(name, value));
        request.end();
      }).catch(() => request.destroy(new VertexLiveAuthorizationError()));
    },
  });
}

export function vertexLiveHost(location: string): string {
  if (location === 'global') return 'aiplatform.googleapis.com';
  if (location === 'us' || location === 'eu') return `aiplatform.${location}.rep.googleapis.com`;

  return `${location}-aiplatform.googleapis.com`;
}

export function googleLiveAudioFrame(audio: Uint8Array): ClientEvent {
  if (!audio.byteLength || audio.byteLength % 2 || audio.byteLength > 65536) {
    throw new AppError(400, 'Invalid PCM16 audio frame.');
  }

  return { realtimeInput: { audio: { data: Buffer.from(audio).toString('base64'), mimeType: 'audio/pcm;rate=24000' } } };
}
