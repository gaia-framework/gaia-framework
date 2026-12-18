import { measureLatency, observeLatency } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { type LatencyLogger } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { createHash, randomUUID } from 'node:crypto';
import type { VoiceTranscriptEntry, VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceMessageClip } from '../../../../domain/models/voice/VoiceMessageClip.js';
import type { VoiceClipRepository } from '../../../../domain/ports/repositories/voice/VoiceClipRepository.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { VoiceClipExtractor } from '../../../../domain/ports/speech/VoiceClipExtractor.js';
import { voiceClipBoundaryKey, voiceClipCoverage, VOICE_CLIP_LEADING_SAMPLES, VOICE_CLIP_TRAILING_SAMPLES } from '../../../../domain/services/voice/VoiceClipCoverage.js';

interface Pending {
  entry: VoiceTranscriptEntry;
  dueAt: number;
  attempt: number;
}

/** Application policy reused inside the media worker. Captions still come from GAIA's canonical projection. */
export class VoiceMessageClipCoordinator {
  private readonly pending = new Map<string, Pending>();
  private readonly timer: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private closed = false;
  private closing?: Promise<void>;

  constructor(
    private readonly session: VoiceSessionRecord,
    private readonly clips: VoiceClipRepository,
    private readonly sessions: VoiceSessionRepository,
    private readonly extractor: VoiceClipExtractor,
    private readonly seal: () => Promise<void>,
    private readonly changed: (entry: VoiceTranscriptEntry, clip: VoiceMessageClip) => void,
    private readonly options: {
      logger?: LatencyLogger;
      enabled: boolean;
      groupingMs: number;
      exactReplyBounds?: boolean;
      signal?: AbortSignal
    }
  ) {
    this.timer = setInterval(() => this.tick(), 100);
  }

  async reconsiderCoverage(startSample: number, endSample: number): Promise<void> {
    if (this.closed)
      return;

    for (const entry of await this.sessions.entries(this.session.sessionId, this.session.userId)) {
      if (entry.endMs * 24 + VOICE_CLIP_TRAILING_SAMPLES <= startSample
        || entry.startMs * 24 - VOICE_CLIP_LEADING_SAMPLES >= endSample)
        continue;

      // New persisted coverage earns a fresh bounded attempt even if it fences the
      // final extraction already in flight. Unchanged input never invokes this path.
      const pending = this.pending.get(entry.id);

      if (pending?.entry.revision === entry.revision)
        pending.attempt = 0;

      this.projected(entry);
    }
  }

  projected(entry: VoiceTranscriptEntry): void {
    if (this.closed || entry.speaker !== 'assistant' || entry.sessionId !== this.session.sessionId
      || entry.epoch !== this.session.epoch)
      return;

    const existing = this.pending.get(entry.id);

    if (existing && existing.entry.revision >= entry.revision)
      return;
    if (!existing && this.pending.size >= 128)
      throw new Error('Voice clip admission capacity exceeded');

    this.pending.set(entry.id, { entry: { ...entry }, dueAt: performance.now() + this.options.groupingMs, attempt: 0 });
  }

  private tick(): void {
    if (this.running || this.closed)
      return;

    const pending = [...this.pending.values()].find(item => item.dueAt <= performance.now());

    if (!pending)
      return;

    this.running = this.process(pending).then(() => undefined).catch(() => {
      // Keep a bounded retry for transient persistence failures. Durable caption rows allow restart recovery.
      pending.attempt++;
      pending.dueAt = performance.now() + 1000;

      if (pending.attempt >= 3 && this.pending.get(pending.entry.id) === pending)
        this.pending.delete(pending.entry.id);
    }).finally(() => {
      this.running = undefined;
    });
  }

  private async process(pending: Pending, sourcesDrained = false): Promise<boolean> {
    return measureLatency(this.options.logger, 'voice.clip.attempt', {
      sessionId: this.session.sessionId,
      epoch: this.session.epoch,
      contextRevision: pending.entry.revision,
      entryId: pending.entry.id,
      attempt: pending.attempt
    }, async () => {
      const { entry } = pending;
      const owner = randomUUID();

      if (!await this.clips.claim(this.session, entry, owner, Date.now(), sourcesDrained)) {
        const current = await this.clips.current(this.session.sessionId, this.session.userId, entry.id);

        if (current
          && (current.revision !== entry.revision || current.status === 'available'
            || current.status === 'disabled')) {
          if (this.pending.get(entry.id) === pending)
            this.pending.delete(entry.id);

          return true;
        }

        this.defer(pending);

        return false;
      }

      const id = createHash('sha256').update(JSON.stringify([entry.sessionId, entry.epoch, entry.id, entry.revision])).digest('hex');
      let clip: VoiceMessageClip = {
        id,
        sessionId: entry.sessionId,
        epoch: entry.epoch,
        entryId: entry.id,
        revision: entry.revision,
        startSample: Math.round(entry.startMs * 24),
        endSample: Math.round(entry.endMs * 24),
        sources: [],
        gaps: [],
        status: 'disabled',
        reason: 'recording_policy'
      };

      let boundaryKey: string | undefined;

      // Keep a terminal marker so recovery never retries extraction against an unrelated clock.
      if (this.options.enabled && this.session.assistantRecordingScope === 'session') {
        clip.reason = 'timing_unavailable';
      } else if (this.options.enabled) {
        try {
          await measureLatency(this.options.logger, 'voice.clip.archive_seal', {}, () => this.seal());

          const finalizing = this.closed;
          const [sources, neighbors, recordedEndSample] = await Promise.all([
            this.clips.sources(
              this.session,
              Math.max(0, clip.startSample - VOICE_CLIP_LEADING_SAMPLES),
              clip.endSample + VOICE_CLIP_TRAILING_SAMPLES
            ),
            this.sessions.entries(this.session.sessionId, this.session.userId),
            finalizing ? this.clips.sourceEndSample?.(this.session) : undefined,
          ]);
          boundaryKey = voiceClipBoundaryKey(entry, neighbors);
          // A bounded query can end at a gap although later audio exists elsewhere.
          // Without an epoch-wide boundary, preserve uncertainty through the full window.
          clip = {
            ...clip,
            ...voiceClipCoverage(entry, sources, neighbors, {
              exactReplyBounds: this.options.exactReplyBounds,
              observeTrailingWindow: !finalizing,
              recordedEndSample: finalizing ? recordedEndSample ?? clip.endSample + VOICE_CLIP_TRAILING_SAMPLES : undefined
            })
          };

          if (clip.status === 'available')
            delete clip.reason;

          const timeout = AbortSignal.timeout(20000);

          if (clip.sources.length)
            clip = await measureLatency(this.options.logger, 'voice.clip.extract', {}, () => this.extractor.extract(
              this.session,
              clip,
              this.options.signal ? AbortSignal.any([this.options.signal, timeout]) : timeout
            ));
        } catch {
          clip = {
            ...clip,
            status: 'unavailable',
            reason: 'storage_failed',
            mediaId: undefined
          };
        }
      }
      if (sourcesDrained && boundaryKey !== undefined && !this.options.signal?.aborted && clip.mediaId
        && (clip.status === 'available' || clip.status === 'partial'))
        clip.finalized = {
          generation: this.session.generation,
          mediaGeneration: this.session.mediaGeneration ?? this.session.generation,
          boundaryKey
        };

      if (await this.clips.complete(this.session, clip, owner)) {
        observeLatency(this.options.logger, 'voice.clip.published', {
          sessionId: this.session.sessionId,
          entryId: entry.id,
          clipId: clip.id,
          contextRevision: entry.revision,
          status: clip.status,
          available: clip.status === 'available'
        });
        this.changed(entry, clip);
      }
      else {
        this.defer(pending);

        return false;
      }

      if (this.pending.get(entry.id) !== pending)
        return true;

      pending.dueAt = performance.now() + 1000;

      if (clip.status !== 'available' && clip.status !== 'disabled' && pending.attempt < 2) {
        pending.attempt++;
      } else
        this.pending.delete(entry.id);

      return true;

    });
  }

  private defer(pending: Pending): void {
    if (this.pending.get(pending.entry.id) !== pending)
      return;

    pending.attempt++;
    pending.dueAt = performance.now() + 1000;

    if (pending.attempt >= 3)
      this.pending.delete(pending.entry.id);
  }

  close(options?: { sourcesDrained: boolean }): Promise<void> {
    return this.closing ??= this.finalize(options?.sourcesDrained === true);
  }

  private async finalize(sourcesDrained: boolean): Promise<void> {
    this.closed = true;
    clearInterval(this.timer);
    const pendingAtClose = [...this.pending.values()];

    await this.running;

    // Caption clips have independent durable claims and temporary files. Bound
    // post-call work instead of making replay wait for every extraction in series.
    // Only a pass after producer/archive drain can publish per-clip final readiness.
    let next = 0;
    const failures: unknown[] = [];

    const finish = async () => {
      while (next < pendingAtClose.length && !this.options.signal?.aborted) {
        const pending = pendingAtClose[next++];

        try {
          await this.finalizeClip(pending, sourcesDrained);
        } catch (error) {
          failures.push(error);
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(2, pendingAtClose.length) }, finish));

    this.pending.clear();

    // Do not release finalization ownership while another clip is still saving.
    if (failures.length)
      throw new AggregateError(failures, 'Voice message clip finalization was incomplete');
  }

  private async finalizeClip(pending: Pending, sourcesDrained: boolean): Promise<void> {
    // Keep the final pass even if the last live attempt removed its queue entry.
    if (pending.attempt > 0)
      await this.waitForRetry(pending);
    if (this.options.signal?.aborted)
      return;

    if (!await this.process(pending, sourcesDrained)) {
      // A durable cooldown earns one bounded retry; never steal another owner's lease.
      await this.waitForRetry(pending);

      if (!this.options.signal?.aborted)
        await this.process(pending, sourcesDrained);
    }
  }

  private async waitForRetry(pending: Pending): Promise<void> {
    const delayMs = Math.max(0, Math.ceil(pending.dueAt - performance.now()));
    const signal = this.options.signal;

    if (!delayMs || signal?.aborted)
      return;

    await new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', finish);
        resolve();
      };

      const timer = setTimeout(finish, delayMs);
      signal?.addEventListener('abort', finish, { once: true });
    });
  }
}
