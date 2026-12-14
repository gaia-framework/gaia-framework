import { latencyEnabled, observeLatency, type LatencyLogger } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import type { VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';

type Rejection = 'invalidReflectedAudio' | 'invalidArchiveAudio' | 'queueCapacity' | 'commitFailed';

/** Observed sample intervals only; saturation never asserts complete continuity. */
export class VoiceSourceRanges {
  private ranges: Array<{ start: number; end: number }> = [];
  private frames = 0;
  private samples = 0;
  private lateFrames = 0;
  private conflictingRanges = 0;
  private firstStart?: number;
  private firstEnd?: number;
  private lastStart?: number;
  private lateFillSamples = 0;
  private lastEnd?: number;
  private highWater = 0;
  private saturated = false;
  private readonly rejected: Record<Rejection, number> = {
    invalidReflectedAudio: 0,
    invalidArchiveAudio: 0,
    queueCapacity: 0,
    commitFailed: 0
  };

  constructor(private readonly capacity = 128) { }

  reject(reason: Rejection): void {
    this.rejected[reason] = Math.min(Number.MAX_SAFE_INTEGER, this.rejected[reason] + 1);
  }

  conflict(): void {
    this.conflictingRanges = Math.min(Number.MAX_SAFE_INTEGER, this.conflictingRanges + 1);
  }

  observe(start: number, end: number): void {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start)
      return;

    this.frames = Math.min(Number.MAX_SAFE_INTEGER, this.frames + 1);
    this.samples = Math.min(Number.MAX_SAFE_INTEGER, this.samples + end - start);
    this.firstStart ??= start;
    this.firstEnd ??= end;
    this.lastStart = start;
    this.lastEnd = end;
    this.lateFrames = Math.min(Number.MAX_SAFE_INTEGER, this.lateFrames + Number(start < this.highWater));
    this.highWater = Math.max(this.highWater, end);

    if (this.saturated)
      return;

    for (let index = 1; index < this.ranges.length; index++) {
      const filled = Math.max(0, Math.min(end, this.ranges[index].start) - Math.max(start, this.ranges[index - 1].end));

      this.lateFillSamples = Math.min(Number.MAX_SAFE_INTEGER, this.lateFillSamples + filled);
    }

    const merged: Array<{ start: number; end: number }> = [];

    for (const range of [...this.ranges, { start, end }].sort((a, b) => a.start - b.start)) {
      const previous = merged.at(-1);

      if (previous && range.start <= previous.end)
        previous.end = Math.max(previous.end, range.end);
      else
        merged.push({
          ...range
        });
    }

    this.saturated = merged.length > this.capacity;
    this.ranges = merged.slice(0, this.capacity);
  }

  snapshot(): Record<string, number | boolean | undefined> {
    let observedGapSamples = 0;

    for (let index = 1; index < this.ranges.length; index++)
      observedGapSamples += this.ranges[index].start - this.ranges[index - 1].end;

    return {
      frames: this.frames,
      samples: this.samples,
      firstStartSample: this.firstStart,
      firstEndSample: this.firstEnd,
      lastStartSample: this.lastStart,
      lateFillSamples: this.lateFillSamples,
      lastEndSample: this.lastEnd,
      highWaterSample: this.highWater,
      lateFrames: this.lateFrames,
      conflictingRanges: this.conflictingRanges,
      continuityKnown: !this.saturated,
      trackedGapCount: Math.max(0, this.ranges.length - 1),
      trackedGapSamples: observedGapSamples,
      ...this.rejected
    };
  }
}

/** Frame-driven summaries are bounded to five seconds, plus one final observation. */
export class VoiceSourceDiagnostics {
  private readonly ranges = new VoiceSourceRanges();
  private emittedAt = performance.now();
  private finalized = false;

  constructor(
    private readonly session: VoiceSessionRecord,
    private readonly logger: LatencyLogger | undefined,
    private readonly stage: 'provider_ingress' | 'source_commit'
  ) { }

  observe(start: number, end: number, conflicting = false): void {
    if (!this.enabled())
      return;

    if (conflicting)
      this.ranges.conflict();
    else
      this.ranges.observe(start, end);

    this.emit(false);
  }

  reject(reason: Rejection): void {
    if (!this.enabled())
      return;

    this.ranges.reject(reason);
    this.emit(false);
  }

  finish(): void {
    if (this.finalized)
      return;

    this.emit(true);
    this.finalized = true;
  }

  private enabled(): boolean {
    return !this.finalized && Boolean(this.logger) && latencyEnabled(this.logger);
  }

  private emit(final: boolean): void {
    const now = performance.now();

    if (!this.enabled() || !final && now - this.emittedAt < 5000)
      return;

    observeLatency(this.logger, `voice.source.${this.stage}`, {
      sessionId: this.session.sessionId,
      epoch: this.session.epoch,
      generation: this.session.mediaGeneration ?? this.session.generation,
      phase: final ? 'final' : 'summary',
      ...this.ranges.snapshot()
    });
    this.emittedAt = now;
  }
}
