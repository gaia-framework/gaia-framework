import type { ToolReference } from '../../../../domain/models/tools/ToolReference.js';
import type { VoiceDelegationMode, VoiceH264Frame, VoiceRtcPlaybackReport } from '../../../../domain/models/voice/VoiceSession.js';

export interface ConfigureVoiceSession {
  version: 1;
  id: string;
  type: 'voice.session.configure';
  payload: {
    conversationId: string;
    modelId: string;
    voice?: string;
    recoverSessionId?: string;
    delegationMode?: VoiceDelegationMode;
    tools?: ToolReference[] | null;
    voiceInstructions?: string | null;
    clientCapabilities?: { transports: Array<'websocket' | 'webrtc'>; subagents?: boolean; agentTeams?: boolean }
  };
}

export type VoiceSessionCommand = ConfigureVoiceSession | {
  version: 1;
  id: string;
  sessionId: string;
  epoch: number;
  generation: number;
} & (
    | { type: 'voice.microphone.mute'; payload: { muted: boolean } }
    | { type: 'voice.output.control'; payload: { muted: boolean; clear: boolean } }
    | { type: 'voice.recording.set'; payload: { enabled: boolean } }
    | { type: 'voice.media.ready'; payload: { mediaGeneration: number } }
    | { type: 'voice.media.report'; payload: VoiceRtcPlaybackReport }
    | { type: 'voice.input.video'; payload: { jpeg: string } | VoiceH264Frame }
    | { type: 'voice.input.text'; payload: { text: string; imageMediaIds?: string[] } }
    | {
      type: 'voice.playback.report';
      payload: {
        receivedSequence: number;
        playedSamples: number;
        queuedSamples: number;
        discardedSamples: number
      }
    }
    | { type: 'voice.session.close'; payload?: Record<string, never> }
  );

export interface VoiceSessionEvent {
  version: 1;
  type: string;
  sessionId: string;
  conversationId: string;
  epoch: number;
  generation: number;
  sequence: number;
  commandId?: string;
  payload: Record<string, unknown>;
}
