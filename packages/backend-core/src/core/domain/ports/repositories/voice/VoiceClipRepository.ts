import type { VoiceAudioSource, VoiceMessageClip } from '../../../models/voice/VoiceMessageClip.js';
import type { VoiceIdentity, VoiceTranscriptEntry, VoiceSessionRecord } from '../../../models/voice/VoiceSession.js';

export interface VoiceClipRepository {
  /** True when persisted coverage invalidated a clip; void remains compatible with legacy adapters. */
  saveSource(identity: VoiceIdentity, source: VoiceAudioSource): Promise<void | boolean>;
  saveSources(identity: VoiceIdentity, sources: VoiceAudioSource[]): Promise<void | boolean>;
  sources(identity: VoiceIdentity, startSample: number, endSample: number): Promise<VoiceAudioSource[]>;
  /** Epoch-wide recorded boundary, independent of a bounded clip source query. */
  sourceEndSample?(identity: VoiceIdentity): Promise<number | undefined>;
  claim(identity: VoiceIdentity, entry: VoiceTranscriptEntry, owner: string, now: number, finalizing?: boolean): Promise<boolean>;
  complete(identity: VoiceIdentity, clip: VoiceMessageClip, owner: string): Promise<boolean>;
  current(sessionId: string, userId: string, entryId: string): Promise<VoiceMessageClip | undefined>;
  recoverable(now: number, limit: number): Promise<Array<{ session: VoiceSessionRecord; entry: VoiceTranscriptEntry }>>;
}
