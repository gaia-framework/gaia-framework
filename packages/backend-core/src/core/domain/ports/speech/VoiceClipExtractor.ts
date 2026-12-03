import type { VoiceMessageClip } from '../../models/voice/VoiceMessageClip.js';
import type { VoiceSessionRecord } from '../../models/voice/VoiceSession.js';

export interface VoiceClipExtractor {
  extract(
    session: VoiceSessionRecord,
    clip: VoiceMessageClip,
    signal: AbortSignal
  ): Promise<VoiceMessageClip & { mediaId: string }>;
}
