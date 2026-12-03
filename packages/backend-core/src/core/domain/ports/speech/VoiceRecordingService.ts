import type { VoiceRecordingSegment, VoiceRecordingStatus, VoiceSessionRecord } from '../../models/voice/VoiceSession.js';

export interface VoiceRecordingUpdate {
  status: VoiceRecordingStatus;
  fullCallActive: boolean;
  segment?: VoiceRecordingSegment;
  reason?: string;
}

export interface VoiceRecorder {
  append(track: 'input' | 'output', pcm: Uint8Array, atMs: number): void;
  setFullCallEnabled(enabled: boolean, atMs: number): void;
  setMediaState?(
    state: { microphoneMuted?: boolean; outputSuppressed?: boolean; mediaConnected?: boolean },
    atMs: number
  ): void;
  close(atMs: number): Promise<void>;
}

export interface VoiceRecordingService {
  create(session: VoiceSessionRecord, changed: (update: VoiceRecordingUpdate) => void): VoiceRecorder;
  recover(now: number, signal?: AbortSignal): Promise<{ recovered: number; failed: number }>;
  drain(signal: AbortSignal): Promise<void>;
}
