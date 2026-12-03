import type { ConfigService } from '@gaia-framework/config';
import WebSocket from 'ws';
import { AppError } from '../../../../../../../shared/types/errorTypes.js';
import type { ClientEvent } from './types.js';

export function openGoogleLiveSocket(config: ConfigService): WebSocket {
  return new WebSocket('wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent', {
    headers: { 'x-goog-api-key': config.getString('ai.llm.providers.google.apiKey') },
    handshakeTimeout: 10000,
    maxPayload: 2 * 1024 * 1024,
  });
}

export function googleLiveAudioFrame(audio: Uint8Array): ClientEvent {
  if (!audio.byteLength || audio.byteLength % 2 || audio.byteLength > 65536) {
    throw new AppError(400, 'Invalid PCM16 audio frame.');
  }

  return { realtimeInput: { audio: { data: Buffer.from(audio).toString('base64'), mimeType: 'audio/pcm;rate=24000' } } };
}
