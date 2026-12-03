export type PacerDiscardReason = 'microphone_muted' | 'microphone_reset' | 'microphone_closed' | 'microphone_queue_limit' | 'microphone_stale_audio';

export interface PacerStats {
  queuedSamples: number;
  discardedSamples: number;
  silentFrames: number;
}

interface QueuedAudio {
  samples: Int16Array;
  arrivedAt: number;
}

/** Clocked 10 ms frames with bounded jitter recovery and a hard microphone queue budget. */
export class AudioPacer {
  private chunks: QueuedAudio[] = [];
  private offset = 0;
  private queued = 0;
  private discarded = 0;
  private silence = 0;
  private muted = true;
  private timer?: ReturnType<typeof setTimeout>;
  private nextTick = 0;

  constructor(
    private readonly sampleRate: number,
    private readonly deliver: (samples: Int16Array) => void,
    private readonly dropped: (samples: number, reason: PacerDiscardReason) => void,
    private readonly maxQueueMs = 200
  ) {}

  append(samples: Int16Array): void {
    if (this.muted || !samples.length)
      return;
    if (this.queued + samples.length > this.sampleRate * this.maxQueueMs / 1000)
      this.clear();

    if (samples.length > this.sampleRate * this.maxQueueMs / 1000) {
      this.discarded += samples.length;
      this.dropped(samples.length, 'microphone_queue_limit');

      return;
    }

    this.chunks.push({ samples: samples.slice(), arrivedAt: performance.now() });
    this.queued += samples.length;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.clear(muted ? 'microphone_muted' : 'microphone_reset');
  }

  clear(reason: PacerDiscardReason = 'microphone_queue_limit'): void {
    const dropped = this.queued;
    this.discarded += dropped;
    this.chunks = [];
    this.offset = 0;
    this.queued = 0;

    if (dropped)
      this.dropped(dropped, reason);
  }

  start(): void {
    if (this.timer)
      return;

    this.nextTick = performance.now() + 10;
    this.schedule();
  }

  private schedule(): void {
    this.timer = setTimeout(() => {
      const now = performance.now();

      // Timer lateness does not prove queued samples are stale. Recover short jitter
      // in at most 20 ms of native audio per callback; never replay a long clock debt.
      if (now - this.nextTick > this.maxQueueMs)
        this.nextTick = now;

      const frames = Math.min(2, 1 + Math.max(0, Math.floor((now - this.nextTick) / 10)));

      for (let frame = 0; frame < frames && this.timer; frame++)
        this.tick(now);

      this.nextTick += frames * 10;

      if (this.timer)
        this.schedule();
    }, Math.max(1, this.nextTick - performance.now()));
  }

  private discard(samples: number): void {
    let remaining = samples;

    while (remaining && this.chunks.length) {
      const count = Math.min(remaining, this.chunks[0].samples.length - this.offset);
      remaining -= count;
      this.offset += count;
      this.queued -= count;

      if (this.offset === this.chunks[0].samples.length) {
        this.chunks.shift();
        this.offset = 0;
      }
    }

    this.discarded += samples;

    if (samples)
      this.dropped(samples, 'microphone_stale_audio');
  }

  tick(now: number): void {
    while (this.chunks.length && now - this.chunks[0].arrivedAt > this.maxQueueMs) {
      this.discard(this.chunks[0].samples.length - this.offset);
    }

    const samples = new Int16Array(this.sampleRate / 100);
    let written = 0;

    while (!this.muted && this.chunks.length && written < samples.length) {
      const first = this.chunks[0].samples;
      const count = Math.min(samples.length - written, first.length - this.offset);
      samples.set(first.subarray(this.offset, this.offset + count), written);
      written += count;
      this.offset += count;
      this.queued -= count;

      if (this.offset === first.length) {
        this.chunks.shift();
        this.offset = 0;
      }
    }

    if (!written)
      this.silence++;

    this.deliver(samples);
  }

  stats(): PacerStats {
    return { queuedSamples: this.queued, discardedSamples: this.discarded, silentFrames: this.silence };
  }

  close(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.muted = true;
    this.clear('microphone_closed');
  }
}
