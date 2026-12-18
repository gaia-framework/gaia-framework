export interface VoiceRoomEngineOptions {
  url: string;
  token: string;
  room: string;
  identity: string;
  microphoneIdentity: string;
  microphoneTrack: string;
  assistantTrack: string;
}

export interface VoiceRoomEngineEvents {
  audio(pcm: Uint8Array): void;
  state(state: 'connected' | 'reconnecting' | 'disconnected'): void;
  dropped(samples: number): void;
  diagnostic?(value: VoiceRoomDiagnostic): void;
}

/** State observations contain no room, participant, track or SDK error text. */
export interface VoiceRoomDiagnostic {
  reason: 'transport_reconnecting' | 'transport_reconnected' | 'transport_disconnected'
  | 'microphone_subscribed' | 'microphone_unsubscribed' | 'input_readiness';
  status: 'closed' | 'transport' | 'microphone' | 'reader' | 'subscription' | 'ready';
  transportConnected: boolean;
  microphonePresent: boolean;
  readerPresent: boolean;
  participantPresent: boolean;
  expectedPublicationPresent: boolean;
  expectedSubscription: boolean;
  disconnectCode?: number;
  expectedRoomHash?: string;
  actualRoomHash?: string;
  expectedMicrophoneIdentityHash?: string;
  microphoneTrackHash?: string;
  expectedLocalParticipantIdentityHash?: string;
  actualLocalParticipantIdentityHash?: string;
}

export interface VoiceRoomEngine {
  connect(signal: AbortSignal): Promise<{ roomSid: string; trackSid: string }>;
  setMicrophoneMuted(muted: boolean): void;
  setOutputMuted(muted: boolean): void;
  clearOutput?(): void;
  appendOutput(pcm: Uint8Array): void;
  close(): Promise<void>;
}

export type VoiceRoomEngineFactory = (options: VoiceRoomEngineOptions, events: VoiceRoomEngineEvents) => VoiceRoomEngine;
