import WebSocket from 'ws';
import { WebSocketErrorPayload, WebSocketResponsePayload } from '../../../../shared/types/WebSocketEventPayload.js';
import { RealtimeSessionConfig } from '../../models/speech/RealtimeSessionConfig.js';
import { RealtimeModelInfo, RealtimeProviderInfo } from '../../models/speech/RealtimeProviderInfo.js';

export interface RealtimeToolApprovalDecisionInput {
  approvalRequestId: string;
  decision: 'approve' | 'reject';
  userId: string;
  conversationId?: string | null;
  source?: 'ui' | 'model';
}

export interface RealtimeProvider {
  id: string;
  getProviderInfo(): RealtimeProviderInfo;
  getModels(): RealtimeModelInfo[];
  getVoices(): RealtimeProviderInfo['voices'];
  openConnectionIfNotExists(
    connectionId: string,
    config?: RealtimeSessionConfig
  ): Promise<WebSocket>;
  sendText(text: string, connectionId: string): Promise<void>;
  sendAudio(audioData: Uint8Array, connectionId: string): Promise<void>;
  submitToolApprovalDecision?(connectionId: string, input: RealtimeToolApprovalDecisionInput): Promise<void>;
  continueAfterClientPlayback?(connectionId: string, continuationId: string, cancelled?: boolean): Promise<void>;
  on(eventName: string, listener: (data: any) => void): void;
  onResponse(listener: (payload: WebSocketResponsePayload) => void): void;
  onError(listener: (payload: WebSocketErrorPayload) => void): void;
  closeConnection(connectionId: string): void;
}
