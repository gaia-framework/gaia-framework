/** Media engine boundary. Provider protocols and application authority stay outside the engine. */
export interface VoiceMediaPeer {
  createOffer(signal: AbortSignal): Promise<string>;
  acceptAnswer(sdp: string): Promise<void>;
  readonly controlReady: boolean;
  sendControl(event: object): void;
  appendAudio(pcm: Uint8Array): void;
  setMicrophoneMuted(muted: boolean): void;
  close(): void;
}

export interface VoiceMediaPeerEvents {
  control(event: unknown): void;
  audio(pcm: Uint8Array): void;
  state(state: 'connected' | 'disconnected' | 'failed' | 'closed'): void;
  /** Discarded input at the canonical 24 kHz sample clock. */
  dropped(samples: number, reason?: string): void;
}

export type VoiceMediaPeerFactory = (events: VoiceMediaPeerEvents) => VoiceMediaPeer;
