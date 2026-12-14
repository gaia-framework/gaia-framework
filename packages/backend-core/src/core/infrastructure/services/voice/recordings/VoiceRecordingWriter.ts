import { type LatencyLogger, latencyEnabled, observeLatency } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DEFAULT_VOICE_SPOOL, finalizeVoiceRecording, writeVoiceSpoolManifest } from './VoiceRecordingFinalizer.js';
import type { VoiceSpoolBudget } from './VoiceSpoolBudget.js';
import type { VoiceRecorder, VoiceRecordingUpdate } from '../../../../domain/ports/speech/VoiceRecordingService.js';
import type { VoiceRecordingSegment, VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { ContentMediaService } from '../../../../domain/ports/services/media/ContentMediaService.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import { BoundedVoiceQueue } from '../../../../../shared/utils/voice/BoundedVoiceQueue.js';

interface SegmentWork {
  manifest: VoiceRecordingSegment;
  inputEnd: number;
  outputEnd: number;
  directory?: string;
  spoolBytes: number;
}

export interface VoiceRecordingOptions {
  logger?: LatencyLogger;
  assistantEnabled: boolean;
  fullCallAllowed: boolean;
  segmentMs: number;
  maxPendingBytes: number;
  spoolDirectory?: string;
  spoolBudget?: VoiceSpoolBudget;
  signal?: AbortSignal;
  timing?: 'gaia_monotonic' | 'provider_timestamp';
  assistantSampleWritten?: (segment: VoiceRecordingSegment, pcm: Uint8Array, offsetSamples: number) => Promise<void>;
  failed?: (error: unknown) => void;
}

/** Records generated output and GAIA-received input; playback reports never rewrite these tracks. */
export class VoiceRecordingWriter implements VoiceRecorder {
  private readonly queue: BoundedVoiceQueue;
  private readonly active = new Map<'assistant' | 'full_call', SegmentWork>();
  private readonly indexes = { assistant: 0, full_call: 0 };
  private readonly unfinished = new Set<SegmentWork>();
  private fullCall = false;
  private closed = false;
  private degraded = false;
  private mediaState = { microphoneMuted: false, outputSuppressed: false, mediaConnected: true };

  constructor(
    private readonly session: VoiceSessionRecord,
    private readonly options: VoiceRecordingOptions,
    private readonly media: ContentMediaService,
    private readonly sessions: VoiceSessionRepository,
    private readonly changed: (update: VoiceRecordingUpdate) => void
  ) {
    this.queue = new BoundedVoiceQueue(options.maxPendingBytes, error => {
      options.failed?.(error);
      this.degrade('recording_storage_failed');
    }, latencyEnabled(options.logger) ? timing => observeLatency(options.logger, 'voice.recording.queue', { sessionId: session.sessionId, epoch: session.epoch, ...timing }) : undefined);
  }

  setFullCallEnabled(enabled: boolean, atMs: number): void {
    if (this.closed || this.degraded)
      throw new Error('Recording is unavailable');
    if (enabled && !this.options.fullCallAllowed)
      throw new Error('Full-call recording is disabled by server policy');
    if (enabled === this.fullCall)
      return;

    this.fullCall = enabled;

    if (enabled)
      this.open('full_call', atMs);
    else
      this.finalize('full_call', atMs);

    this.changed({ status: enabled ? 'active' : 'finalizing', fullCallActive: enabled });
  }

  append(track: 'input' | 'output', pcm: Uint8Array, atMs: number): void {
    if (this.closed || this.degraded)
      return;
    if (track === 'output' && this.options.assistantEnabled)
      this.write('assistant', track, pcm, atMs);
    if (this.fullCall)
      this.write('full_call', track, pcm, atMs);
  }

  appendArchivePatch(pcm: Uint8Array, atMs: number): void {
    if (this.closed || this.degraded || !this.options.assistantEnabled || this.active.has('assistant'))
      throw new Error('Archive patch requires an available, sealed assistant writer');

    this.open('assistant', atMs, true);
    this.write('assistant', 'output', pcm, atMs);
  }

  setMediaState(state: Partial<typeof this.mediaState>, atMs: number): void {
    if (this.closed || this.degraded)
      return;

    const updated = { ...this.mediaState, ...state };

    if (JSON.stringify(updated) === JSON.stringify(this.mediaState))
      return;

    this.mediaState = updated;
    const work = this.active.get('full_call');

    if (!work)
      return;

    work.manifest.states ??= [];

    if (work.manifest.states.length >= 128) {
      this.degrade('recording_state_overload');

      return;
    }

    work.manifest.states.push({ atMs: Math.max(work.manifest.startMs, atMs), ...updated });
    this.enqueue(256, async () => {
      if (work.directory)
        await writeVoiceSpoolManifest(work.directory, { session: this.session, segment: work.manifest });
    });
  }

  private write(kind: 'assistant' | 'full_call', track: 'input' | 'output', pcm: Uint8Array, atMs: number): void {
    let work = this.active.get(kind) ?? this.open(kind, atMs);
    const sourceOnly = work.manifest.sourceOnly;
    // Split at segment boundaries without duplicating or dropping complete samples.
    let offset = 0;

    if (kind === 'full_call' && atMs < work.manifest.startMs) {
      // A batch can straddle the accepted consent boundary. Discard its earlier samples
      // instead of shifting them forward into the opt-in interval.
      offset = Math.min(pcm.byteLength, Math.ceil((work.manifest.startMs - atMs) * 24) * 2);
      atMs += offset / 48;
    }
    while (offset < pcm.byteLength && !this.degraded) {
      const boundary = work.manifest.startMs + this.options.segmentMs;

      if (atMs >= boundary) {
        this.finalize(kind, boundary);
        work = this.open(kind, atMs, sourceOnly);
      }

      const sampleLimit = Math.round(this.options.segmentMs * 24);
      let samplePosition = Math.max(
        0,
        Math.round((atMs - work.manifest.startMs) * 24),
        track === 'input' ? work.inputEnd : work.outputEnd
      );

      // Socket batches may overlap on the application clock. Capacity follows the
      // actual ordered track cursor, otherwise a nearly full segment can overrun.
      if (samplePosition >= sampleLimit) {
        const nextStart = work.manifest.startMs + this.options.segmentMs;
        this.finalize(kind, nextStart);
        atMs = Math.max(atMs, nextStart);
        work = this.open(kind, atMs, sourceOnly);
        samplePosition = 0;
      }

      const capacity = sampleLimit - samplePosition;
      const length = Math.min(pcm.byteLength - offset, capacity * 2);
      const bytes = pcm.slice(offset, offset + length);
      this.queueWrite(work, track, bytes, samplePosition);
      offset += length;
      atMs += length / 48;
      work.manifest.endMs = Math.max(work.manifest.endMs, atMs);
    }
  }

  private open(kind: 'assistant' | 'full_call', atMs: number, sourceOnly = false): SegmentWork {
    const work: SegmentWork = {
      inputEnd: 0,
      outputEnd: 0,
      spoolBytes: 0,
      manifest: {
        id: randomUUID(),
        sessionId: this.session.sessionId,
        epoch: this.session.epoch,
        index: this.indexes[kind]++,
        kind,
        status: 'finalizing',
        startMs: atMs,
        endMs: atMs,
        sampleRate: 24_000,
        channels: kind === 'assistant' ? 1 : 2,
        timing: this.options.timing ?? 'gaia_monotonic',
        outputProvenance: 'generated',
        ...(sourceOnly ? { sourceOnly: true } : {}),
        gaps: [],
        ...(kind === 'full_call' ? { states: [{ atMs, ...this.mediaState }] } : {})
      }
    };
    this.active.set(kind, work);
    this.unfinished.add(work);
    this.enqueue(256, async () => {
      const root = this.options.spoolDirectory ?? DEFAULT_VOICE_SPOOL;

      await this.options.spoolBudget?.initialize();
      await fs.mkdir(root, { recursive: true });

      work.directory = await fs.mkdtemp(path.join(root, 'segment-'));

      await writeVoiceSpoolManifest(work.directory, { session: this.session, segment: work.manifest });
      await this.sessions.saveRecording(this.session, work.manifest);
    });

    return work;
  }

  private queueWrite(work: SegmentWork, track: 'input' | 'output', bytes: Uint8Array, samplePosition: number): void {
    const endKey = track === 'input' ? 'inputEnd' : 'outputEnd';
    // Application time can overlap slightly because sockets batch delivery. Never overwrite earlier samples.
    const position = Math.max(samplePosition, work[endKey]);

    // Zero-filled timing holes are missing source coverage, even below 100 ms.
    if (position > work[endKey])
      work.manifest.gaps.push({
        track,
        startMs: work.manifest.startMs + work[endKey] / 24,
        endMs: work.manifest.startMs + position / 24,
        reason: 'no_audio_received'
      });

    work[endKey] = position + bytes.byteLength / 2;
    this.enqueue(bytes.byteLength, async () => {
      if (!work.directory)
        throw new Error('Recording spool unavailable');

      const file = path.join(work.directory, `${track}.pcm`);
      const handle = await fs.open(file, 'a+');

      try {
        // Append mode ignores positions on some platforms. Fill timing gaps explicitly, then append PCM.
        const size = (await handle.stat()).size;
        const gap = Math.max(0, position * 2 - size);
        this.options.spoolBudget?.reserve(gap + bytes.byteLength);
        work.spoolBytes += gap + bytes.byteLength;

        // writeFile completes short filesystem writes; one write() can accept only part of a frame.
        if (gap)
          await handle.writeFile(Buffer.alloc(gap));

        await handle.writeFile(bytes);
      } finally {
        await handle.close();
      }

      if (work.manifest.kind === 'assistant')
        await this.options.assistantSampleWritten?.(work.manifest, bytes, position);
    });
  }

  private finalize(kind: 'assistant' | 'full_call', atMs: number): void {
    const work = this.active.get(kind);

    if (!work)
      return;

    this.active.delete(kind);
    work.manifest.endMs = Math.max(work.manifest.endMs, Math.min(atMs, work.manifest.startMs + this.options.segmentMs));
    // Reserve a complete segment's encoding/upload memory while it waits behind I/O.
    const reserved = Math.ceil(this.options.segmentMs * 48 * work.manifest.channels);
    this.enqueue(reserved, async () => {
      if (!work.directory)
        throw new Error('Recording spool unavailable');

      this.recordTailGaps(work);

      const manifest = { session: this.session, segment: work.manifest, finalize: true };

      await writeVoiceSpoolManifest(work.directory, manifest);

      if (this.degraded)
        work.manifest.status = 'partial';

      const segment = await finalizeVoiceRecording(work.directory, manifest, this.media, this.sessions, false, this.options.signal);
      this.options.spoolBudget?.release(work.spoolBytes);
      this.unfinished.delete(work);

      if (segment)
        this.changed({ status: segment.status, fullCallActive: this.fullCall, segment: { ...segment } });
    });
  }

  private recordTailGaps(work: SegmentWork): void {
    const tracks: ('input' | 'output')[] = work.manifest.kind === 'assistant' ? ['output'] : ['input', 'output'];

    for (const track of tracks) {
      const cursor = track === 'input' ? work.inputEnd : work.outputEnd;
      const startMs = work.manifest.startMs + cursor / 24;

      // Closing extends the declared interval, not the received PCM or source cursor.
      if (startMs < work.manifest.endMs)
        work.manifest.gaps.push({
          track,
          startMs,
          endMs: work.manifest.endMs,
          reason: 'no_audio_received'
        });
    }
  }

  private enqueue(bytes: number, work: () => Promise<void>): void {
    if (!this.queue.enqueue(bytes, work))
      this.degrade('recording_spool_overload');
  }

  private degrade(reason: string): void {
    if (this.degraded)
      return;

    this.degraded = true;
    this.fullCall = false;

    for (const work of this.unfinished) {
      work.manifest.status = 'partial';
      void this.sessions.saveRecording(this.session, work.manifest).catch(() => undefined);
    }

    this.changed({ status: 'partial', fullCallActive: false, reason });
  }

  async close(atMs: number): Promise<void> {
    if (this.closed)
      return this.queue.drain();

    this.closed = true;
    this.fullCall = false;
    this.finalize('assistant', atMs);
    this.finalize('full_call', atMs);

    await this.queue.drain();
  }

  /** An eligible caption seals its current source material without waiting for archive rotation. */
  async sealAssistant(atMs: number): Promise<void> {
    this.finalize('assistant', atMs);

    await this.queue.drain();
  }

  async flush(): Promise<void> {
    await this.queue.drain();
  }
}
