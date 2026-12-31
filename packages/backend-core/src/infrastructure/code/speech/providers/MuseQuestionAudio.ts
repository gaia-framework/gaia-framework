import type { AudioSink } from '../archive/CallEvents.js';
import { hasMicrophoneActivity } from './VertexQuestionAudio.js';

// Muse can miss an entire utterance after several minutes of idle audio,
// without a speech-start or transcription event. Give the caller one hint.
// Never retain PCM, infer a choice or resend audio to the provider.
export class MuseQuestionAudio {
  private lastActivity = Date.now();
  private candidate?: { cursor: number; start: number; bytes: number };
  private timeout?: NodeJS.Timeout;

  constructor(private readonly sink: AudioSink) {}

  reset() {
    clearTimeout(this.timeout);
    this.timeout = undefined;
    this.candidate = undefined;
    this.lastActivity = Date.now();
  }

  observe(pcm: Buffer) {
    const cursor = this.sink.questionCursor?.();
    if (cursor === undefined || !hasMicrophoneActivity(pcm, 512)) return;

    const now = Date.now();
    if (now - this.lastActivity >= 60_000) {
      this.reset();
      this.candidate = { cursor, start: now, bytes: 0 };
    }
    this.lastActivity = now;
    const candidate = this.candidate;
    if (!candidate) return;
    if (candidate.cursor !== cursor || now - candidate.start > 5000) return this.reset();

    // Ignore isolated clicks and sustained background noise. Allow time for
    // a late input caption. Any provider acknowledgement disarms this hint.
    candidate.bytes += pcm.length;
    if (candidate.bytes < 48 * 300) return;
    if (this.timeout) {
      this.timeout.refresh();
      return;
    }
    this.timeout = setTimeout(() => {
      this.reset();
      if (this.sink.questionCursor?.() === cursor) this.sink.missedSpeech?.();
    }, 8000);
  }
}
