import type { VoiceClipRepository } from '../../../../domain/ports/repositories/voice/VoiceClipRepository.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { VoiceClipExtractor } from '../../../../domain/ports/speech/VoiceClipExtractor.js';
import { VoiceMessageClipCoordinator } from './VoiceMessageClipCoordinator.js';

/** Rebuilds only GAIA-owned media from durable captions and source ranges. Never reconnects a provider. */
export class VoiceMessageClipRecovery {
  constructor(
    private readonly clips: VoiceClipRepository,
    private readonly sessions: VoiceSessionRepository,
    private readonly extractor: VoiceClipExtractor,
    private readonly enabled: boolean
  ) {}

  async recover(now: number, signal: AbortSignal): Promise<number> {
    const pending = await this.clips.recoverable(now, 8);
    let processed = 0;

    for (const { session, entry } of pending) {
      signal.throwIfAborted();
      // Old provider epochs remain independently replayable after logical-call replacement.
      const coordinator = new VoiceMessageClipCoordinator({ ...session, epoch: entry.epoch }, this.clips, this.sessions,
        this.extractor, async () => {}, () => {}, { enabled: this.enabled, groupingMs: 0, signal });
      coordinator.projected(entry);

      await coordinator.close();

      processed++;
    }

    return processed;
  }
}
