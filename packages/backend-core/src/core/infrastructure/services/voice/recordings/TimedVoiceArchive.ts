import { VoiceSourceDiagnostics } from './VoiceSourceDiagnostics.js';
import { latencyEnabled, observeLatency } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { createHash } from 'node:crypto';
import type { VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceAudioSource } from '../../../../domain/models/voice/VoiceMessageClip.js';
import type { VoiceRecordingUpdate } from '../../../../domain/ports/speech/VoiceRecordingService.js';
import type { VoiceClipRepository } from '../../../../domain/ports/repositories/voice/VoiceClipRepository.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { ContentMediaService } from '../../../../domain/ports/services/media/ContentMediaService.js';
import { BoundedVoiceQueue } from '../../../../../shared/utils/voice/BoundedVoiceQueue.js';
import { VoiceRecordingWriter, type VoiceRecordingOptions } from './VoiceRecordingWriter.js';

interface AudioFrame {
  pcm: Uint8Array;
  start: number;
  end: number;
}

/** Only validated reflected assistant audio enters this archive. No primary media or arrival clocks. */
export class TimedVoiceArchive {
  private readonly writer: VoiceRecordingWriter;
  private readonly sourceDiagnostics: VoiceSourceDiagnostics;
  private readonly queue: BoundedVoiceQueue;
  private endSample = 0;
  private closed = false;
  private failed = false;
  private pending: AudioFrame[] = [];
  private pendingBytes = 0;
  private batchTimer?: ReturnType<typeof setTimeout>;
  private readonly written: VoiceAudioSource[] = [];
  private readonly recent = new Set<string>();

  constructor(
    private readonly session: VoiceSessionRecord,
    private readonly clips: VoiceClipRepository,
    media: ContentMediaService,
    sessions: VoiceSessionRepository,
    private readonly options: VoiceRecordingOptions,
    private readonly changed: (update: VoiceRecordingUpdate) => void,
    private readonly coverageChanged?: (startSample: number, endSample: number) => Promise<void>
  ) {
    this.sourceDiagnostics = new VoiceSourceDiagnostics(session, options.logger, 'source_commit');
    this.queue = new BoundedVoiceQueue(options.maxPendingBytes, error => {
      options.failed?.(error);
      this.fail();
    },
      latencyEnabled(options.logger) ? timing => observeLatency(options.logger, 'voice.archive.queue', { sessionId: session.sessionId, epoch: session.epoch, ...timing }) : undefined);
    this.writer = new VoiceRecordingWriter(session, {
      ...options,
      assistantEnabled: true,
      fullCallAllowed: false,
      timing: 'provider_timestamp',
      assistantSampleWritten: async (segment, pcm, offsetSamples) => {
        const startSample = Math.round(segment.startMs * 24) + offsetSamples;
        const endSample = startSample + pcm.byteLength / 2;
        const digest = createHash('sha256').update(pcm).digest('hex');
        const id = this.sourceId(startSample, endSample, digest);
        this.written.push({
          id,
          sessionId: session.sessionId,
          epoch: session.epoch,
          segmentId: segment.id,
          startSample,
          endSample,
          offsetSamples,
          digest,
          status: 'available'
        });
      }
    }, media, sessions, update => {
      if (!update.segment?.sourceOnly)
        changed(update);
    });
  }

  append(pcm: Uint8Array, startMs: number, endMs: number): void {
    if (this.closed || this.failed)
      return;

    const start = Math.round(startMs * 24);
    const end = Math.round(endMs * 24);

    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start
      || end - start !== pcm.byteLength / 2 || pcm.byteLength > 48000) {
      this.sourceDiagnostics.reject('invalidArchiveAudio');
      this.fail();

      return;
    }
    if (this.queue.sizeBytes + this.pendingBytes + pcm.byteLength > this.options.maxPendingBytes) {
      this.sourceDiagnostics.reject('queueCapacity');
      this.fail();

      return;
    }

    this.pending.push({ pcm: pcm.slice(), start, end });
    this.pendingBytes += pcm.byteLength;

    // Persist timestamp metadata in bounded batches; cloud database latency must not
    // force several serial round trips for every 200 ms of reflected audio.
    if (this.pendingBytes >= 48000 || this.pending.length >= 128)
      this.flushPending();
    else
      this.batchTimer ??= setTimeout(() => this.flushPending(), 500);
  }

  private flushPending(): void {
    clearTimeout(this.batchTimer);
    this.batchTimer = undefined;

    if (!this.pending.length)
      return;

    const frames = this.pending;
    const bytes = this.pendingBytes;
    this.pending = [];
    this.pendingBytes = 0;

    if (!this.queue.enqueue(bytes, async () => {
      for (const frame of frames)
        await this.writeFrame(frame);

      await this.writer.flush();

      if (this.written.length) {
        const sources = this.written.splice(0);
        const invalidated = await this.commitSources(sources);

        if (invalidated)
          await this.coverageChanged?.(
            Math.min(...sources.map(source => source.startSample)),
            Math.max(...sources.map(source => source.endSample))
          );
      }
    }))
      this.fail();
  }

  private async commitSources(sources: VoiceAudioSource[]): Promise<boolean | void> {
    try {
      const invalidated = await this.clips.saveSources(this.session, sources);

      for (const source of sources)
        this.sourceDiagnostics.observe(source.startSample, source.endSample);

      return invalidated;
    }
    catch (error) {
      this.sourceDiagnostics.reject('commitFailed');

      throw error;
    }
  }

  private async commitConflict(source: VoiceAudioSource): Promise<void> {
    try {
      await this.clips.saveSource(this.session, source);
      this.sourceDiagnostics.observe(source.startSample, source.endSample, true);
    }
    catch (error) {
      this.sourceDiagnostics.reject('commitFailed');

      throw error;
    }
  }

  private async writeFrame({ pcm, start, end }: AudioFrame): Promise<void> {
    const digest = createHash('sha256').update(pcm).digest('hex');
    const id = this.sourceId(start, end, digest);

    if (this.recent.has(id))
      return;

    // Ordered frames stay on the inexpensive append path. Older frames may fill a
    // real gap and must not be discarded merely because the cursor has advanced.
    if (start < this.endSample)
      await this.writeLateFrame({ pcm, start, end });
    else
      this.writer.append('output', pcm, start / 24);

    this.endSample = Math.max(this.endSample, end);
    this.recent.add(id);

    if (this.recent.size > 256)
      this.recent.delete(this.recent.values().next().value!);
  }

  private async writeLateFrame(frame: AudioFrame): Promise<void> {
    await this.writer.flush();

    const existing = [
      ...await this.clips.sources(this.session, frame.start, frame.end),
      ...this.written.filter(source => source.endSample > frame.start && source.startSample < frame.end)
    ].sort((a, b) => a.startSample - b.startSample);
    const conflicts = existing.filter(source => !this.matchesSource(frame, source));

    await this.writeMissingRanges(frame, existing);

    for (const source of conflicts) {
      const start = Math.max(frame.start, source.startSample);
      const end = Math.min(frame.end, source.endSample);
      const digest = createHash('sha256').update(frame.pcm).digest('hex');

      await this.commitConflict({
        ...source,
        id: this.sourceId(start, end, digest),
        startSample: start,
        endSample: end,
        digest,
        status: 'conflicting'
      });
    }

    if (conflicts.length) {
      await this.coverageChanged?.(frame.start, frame.end);

      this.changed({ status: 'partial', fullCallActive: false, reason: 'archive_range_conflict' });
    }
  }

  private matchesSource(frame: AudioFrame, source: VoiceAudioSource): boolean {
    if (source.status !== 'available' || source.startSample < frame.start || source.endSample > frame.end)
      return false;

    const bytes = frame.pcm.subarray((source.startSample - frame.start) * 2, (source.endSample - frame.start) * 2);

    return createHash('sha256').update(bytes).digest('hex') === source.digest;
  }

  private async writeMissingRanges(frame: AudioFrame, existing: VoiceAudioSource[]): Promise<void> {
    let cursor = frame.start;
    const missing: Array<{ start: number; end: number }> = [];

    for (const source of existing) {
      if (source.startSample > cursor)
        missing.push({ start: cursor, end: source.startSample });

      cursor = Math.max(cursor, source.endSample);
    }

    if (cursor < frame.end)
      missing.push({ start: cursor, end: frame.end });
    if (!missing.length)
      return;

    // Preserve existing immutable segments and their offsets. Each recovered interval
    // receives its own timestamped segment; it cannot shift the ordered writer cursor.
    await this.writer.sealAssistant(this.endSample / 24);

    for (const range of missing) {
      const bytes = frame.pcm.subarray((range.start - frame.start) * 2, (range.end - frame.start) * 2);
      this.writer.appendArchivePatch(bytes, range.start / 24);

      await this.writer.sealAssistant(range.end / 24);
    }
  }

  private sourceId(start: number, end: number, digest: string): string {
    return createHash('sha256').update(JSON.stringify([this.session.sessionId, this.session.epoch, start, end, digest])).digest('hex');
  }

  private fail(): void {
    if (this.failed)
      return;

    clearTimeout(this.batchTimer);
    this.pending = [];
    this.pendingBytes = 0;
    this.failed = true;
    this.changed({ status: 'partial', fullCallActive: false, reason: 'archive_storage_or_format_failed' });
  }

  async seal(): Promise<void> {
    this.flushPending();

    // A serialized barrier seals exactly the preceding samples, even while new
    // reflected audio arrives; uploads cannot move the source cursor beneath it.
    if (!this.queue.enqueue(0, () => this.writer.sealAssistant(this.endSample / 24)))
      throw new Error('Voice archive unavailable');

    await this.queue.drain();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.flushPending();

    try {
      await this.queue.drain();
      await this.writer.close(this.endSample / 24);
    }
    finally {
      this.sourceDiagnostics.finish();
    }
  }
}
