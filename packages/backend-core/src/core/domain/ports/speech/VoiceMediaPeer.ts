/** Media engine boundary. Provider protocols and application authority stay outside the engine. */
export interface VoiceMediaPeer {
  createOffer(signal: AbortSignal): Promise<string>;
  acceptAnswer(sdp: string): Promise<void>;
  readonly controlReady: boolean;
  sendControl(event: object): void;
  appendAudio(pcm: Uint8Array): void;
  /** Optional send-only video track on the same connection as audio and control. */
  appendVideo?(frame: { width: number; height: number; data: Uint8Array }, signal?: AbortSignal): Promise<boolean>;
  appendH264?(frame: { data: Uint8Array; timestampMs: number; sequence: number }): boolean;
  setMicrophoneMuted(muted: boolean): void;
  /** Optional provider-side counters. Never return native reports, candidates or addresses. */
  readNetworkStats?(): Promise<{
    packetsReceived?: number;
    packetsLost?: number;
    jitterMs?: number;
    roundTripTimeMs?: number;
    remotePacketsLost?: number;
    remoteJitterMs?: number;
  } | undefined>;
  close(): void;
}

export type VoiceMediaPeerState = 'connected' | 'disconnected' | 'failed' | 'closed';

export interface VoiceMediaPeerEvents {
  control(event: unknown): void;
  audio(pcm: Uint8Array): void;
  state(state: VoiceMediaPeerState): void;
  /** Discarded input at the canonical 24 kHz sample clock. */
  dropped(samples: number, reason?: string): void;
}

export type VoiceMediaPeerFactory = (events: VoiceMediaPeerEvents, video?: boolean) => VoiceMediaPeer;
