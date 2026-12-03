import WebSocket from 'ws';
import { WebSocketErrorPayload, WebSocketResponsePayload } from '../../../../shared/types/WebSocketEventPayload.js';
import { RealtimeTranslationLanguage, RealtimeTranslationProviderCapability } from '../../models/speech/RealtimeTranslationLanguage.js';
import { RealtimeTranslationSessionConfig } from '../../models/speech/RealtimeTranslationSessionConfig.js';

export interface RealtimeTranslationProvider {
  id: string;
  capability?(): RealtimeTranslationProviderCapability;
  listSupportedTranslationLanguages(): readonly RealtimeTranslationLanguage[];
  openTranslationConnectionIfNotExists(
    connectionId: string,
    config: RealtimeTranslationSessionConfig
  ): Promise<WebSocket>;
  sendTranslationAudio(audioData: Uint8Array, connectionId: string): Promise<void>;
  on(eventName: string, listener: (data: any) => void): void;
  onResponse(listener: (payload: WebSocketResponsePayload) => void): void;
  onError(listener: (payload: WebSocketErrorPayload) => void): void;
  closeConnection(connectionId: string): void;
}