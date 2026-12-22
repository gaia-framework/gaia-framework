import type { BrowserVoiceMediaSession } from '@gaia-framework/browser-sdk';
import type { RunExperience } from './RunExperience';

type Player = Pick<BrowserVoiceMediaSession, 'enqueue' | 'report' | 'playbackIdle'>;

/** Observe the first signal-bearing buffer, past any queued silence, using the existing playback poll. */
export class VoicePlaybackMeasurement {
  private pending?: { key: string; boundary: number };

  constructor(private readonly experience?: RunExperience) {}

  enqueue(player: Player, sessionId: string, audio: string, sequence: number, muted: boolean) {
    const before = !this.pending && !muted && this.experience?.enabled && player.playbackIdle
      ? player.report() : undefined;
    player.enqueue(audio, sequence, muted);
    if (!before || player.playbackIdle) return;

    const key = 'voice:' + sessionId;
    this.experience?.start(key, ['voice_playback']);
    if (this.experience?.tracking(key)) {
      this.pending = { key, boundary: before.playedSamples + before.queuedSamples };
    }
  }

  progress(played: number, muted: boolean) {
    if (!this.pending) return;
    if (muted) return this.clear();
    if (played <= this.pending.boundary) return;

    this.experience?.finish(this.pending.key, 'voice_playback');
    this.pending = undefined;
  }

  clear() {
    if (this.pending) this.experience?.forget(this.pending.key);
    this.pending = undefined;
  }
}
