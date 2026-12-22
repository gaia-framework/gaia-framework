import { VoiceTurnTelemetry } from './VoiceTurnTelemetry.js';
import { VideoStreamBudget } from './VideoStreamBudget.js';
import { InterruptedExplanation } from './InterruptedExplanation.js';
import { monitorLiveMemory } from '../../../../domain/ports/services/RunMemoryContext.js';
import { voiceConnectionObserver, type VoiceConnectionObserver, type VoiceMetrics } from './VoiceConnectionDiagnostics.js';
import { observeLatency, latencyEnabled, measureLatency } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { randomUUID } from 'node:crypto';
import { VoiceStateConflictError } from '../../../../domain/errors/VoiceStateConflictError.js';
import type { VoiceModel, VoiceSessionRecord, VoiceTranscriptEntry, VoiceTranscriptFragment, VoiceTranscriptUpdate } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceContextKind, VoiceTaskAnnouncement, VoiceProvider, VoiceProviderConnection, VoiceProviderEvent, VoiceResponsesPlan } from '../../../../domain/ports/speech/VoiceProvider.js';
import type { VoiceRecorder, VoiceRecordingService } from '../../../../domain/ports/speech/VoiceRecordingService.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import { VoiceTranscriptProjection } from '../../../../domain/services/voice/VoiceTranscriptProjection.js';
import { BoundedVoiceQueue } from '../../../../../shared/utils/voice/BoundedVoiceQueue.js';
import type { VoiceAudioFrame } from '../../../../../shared/utils/voice/VoiceAudioFrame.js';
import type { VoiceSessionEvent, VoiceSessionCommand } from './VoiceSessionContract.js';
import type { VoiceTranscriptService } from '../intake/VoiceTranscriptService.js';
import type { VoiceDelegationCoordinator } from '../tasks/VoiceDelegationCoordinator.js';
import type { VoiceDelegationSession, PersistedVoiceInput } from '../tasks/VoiceDelegationSession.js';
import type { VoiceInputService } from '../intake/VoiceInputService.js';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { VoiceReceiptTelemetry } from '../intake/VoiceReceiptTelemetry.js';
import type { VoiceImageReceipt } from '../../../../domain/models/voice/VoiceSession.js';

// This delay applies only to the optional recovery hint. Real handoffs proceed immediately.
const firstHandoffCaptionQuietMs = 1_500;

export interface ActiveVoiceSessionDependencies {
  provider: VoiceProvider;
  sessions: VoiceSessionRepository;
  transcripts: VoiceTranscriptService;
  recordings: VoiceRecordingService;
  delegations: VoiceDelegationCoordinator;
  inputs: VoiceInputService;
  logger?: LoggerService;
  metrics?: VoiceMetrics;
}

/** One accepting instance owns audio. Durable work runs independently of this connection. */
export class ActiveVoiceSession implements VoiceDelegationSession {
  readonly identity: VoiceSessionRecord;
  private turnTelemetry?: VoiceTurnTelemetry;
  private readonly receiptTelemetry: VoiceReceiptTelemetry;
  private readonly provider: VoiceProviderConnection;
  private readonly observeConnection?: VoiceConnectionObserver;
  private readonly recorder: VoiceRecorder;
  private readonly projection: VoiceTranscriptProjection;
  private readonly durable: BoundedVoiceQueue;
  private readonly started = performance.now();
  private initialSpokenHandoff?: { userStartMs?: number; assistantStartMs?: number; lastUserCaptionAt?: number };
  private readonly stopMemoryMonitor?:()=>void;
  private readonly heartbeat: ReturnType<typeof setInterval>;
  private readonly timeout: ReturnType<typeof setTimeout>;
  private sequence = 0;
  private audioSequence = 0;
  private audioSamples = 0;
  private deliveredSamples = 0;
  private lastPlayedSamples = 0;
  private lastDiscardedSamples = 0;
  private inputSequence = -1;
  private inputSampleEnd = 0;
  private outputEndMs = 0;
  private microphoneMuted = false;
  private hasNonzeroSubmittedInput = false;
  private nonzeroInputInFlight = false;
  private inputQuarantineReported = false;
  private outputMuted = false;
  private lastInputAt = performance.now();
  private lastSilenceAt = performance.now();
  private sentInputSamples = 0;
  private readyAt = 0;
  private clientReady = false;
  pendingHandoffUntil = 0;
  private lastVideoAt = -Infinity;
  private readonly videoBudget = new VideoStreamBudget();
  private pendingOutputAudio: Uint8Array[] = [];
  private pendingOutputBytes = 0;
  private readonly explanation = new InterruptedExplanation();
  private finished = false;
  private closing?: Promise<void>;
  private readonly commands = new Set<string>();
  private transcriptBatch?: { updates: VoiceTranscriptUpdate[]; bytes: number; input?: PersistedVoiceInput };

  constructor(
    record: VoiceSessionRecord,
    readonly connectionId: string,
    private readonly model: VoiceModel,
    config: {
      instructions: string;
      checkMemory?:()=>Promise<boolean>;
      responsesPlan?: VoiceResponsesPlan;
      history: Array<{ role: 'user' | 'assistant'; text: string }>;
      signal: AbortSignal;
      durationMs: number;
      idleMs: number;
      groupingMs: number;
      entryOffset: number;
      previousEntries?: VoiceTranscriptEntry[]
    },
    private readonly dependencies: ActiveVoiceSessionDependencies,
    private readonly sink: (event: VoiceSessionEvent) => void,
    private readonly ended: () => void
  ) {
    this.identity = record;
    if (dependencies.metrics && dependencies.metrics.isEnabled?.() !== false)
      this.turnTelemetry = new VoiceTurnTelemetry(dependencies.metrics);
    this.observeConnection = voiceConnectionObserver(dependencies.logger, record, dependencies.metrics);
    if (record.epoch === 1 && model.capabilities.delegatedWork)
      this.initialSpokenHandoff = {};

    this.receiptTelemetry = new VoiceReceiptTelemetry(record, sample => {
      dependencies.logger?.info('Voice image receipt timing', sample);
      this.emit('voice.image.receipt.timing', sample);
    });
    this.previousEntries = config.previousEntries ?? [];
    this.projection = new VoiceTranscriptProjection(randomUUID, config.groupingMs, config.entryOffset);
    this.durable = new BoundedVoiceQueue(1_048_576, error => {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : undefined;
      dependencies.logger?.error('Voice persistence operation failed', {
        sessionId: record.sessionId,
        code,
        name: error instanceof Error ? error.name : 'UnknownError',
        reason: error instanceof VoiceStateConflictError ? error.reason : undefined,
        frames: error instanceof Error ? error.stack?.split('\n').filter(line => line.trimStart().startsWith('at ')) : undefined
      });
      this.fail('voice_persistence_failed');
    }, latencyEnabled(dependencies.logger) ? timing => observeLatency(dependencies.logger, 'voice.persistence.queue', { sessionId: record.sessionId, epoch: record.epoch, ...timing }) : undefined);
    this.provider = dependencies.provider.connect({
      model: model.providerModel,
      voice: record.voice,
      session: record,
      responsesPlan: config.responsesPlan,
      instructions: config.instructions,
      history: config.history,
      signal: config.signal
    }, event => this.onProviderEvent(event));
    this.recorder = this.provider.media ? {
      append: () => {},
      close: async () => {},
      setFullCallEnabled: enabled => this.provider.media!.recording(enabled)
    } : dependencies.recordings.create(record, update => {
      this.identity.recordingStatus = update.fullCallActive && update.status === 'available' ? 'active' : update.status;
      this.emit('voice.recording.updated', { ...update, status: this.identity.recordingStatus });
    });
    if (config.checkMemory) this.stopMemoryMonitor=monitorLiveMemory(config.checkMemory,()=>this.fail('voice_memory_changed'));
    this.heartbeat = setInterval(() => this.tick(config.idleMs), 40);
    this.timeout = setTimeout(() => {
      void this.close(false, 'duration_limit');
    }, config.durationMs);
  }

  get contextRevision(): number {
    return this.identity.contextRevision;
  }

  private readonly previousEntries: VoiceTranscriptEntry[];

  entries(): VoiceTranscriptEntry[] {
    return [...this.previousEntries, ...this.projection.snapshot()];
  }

  emit(type: string, payload: Record<string, unknown>, commandId?: string): void {
    if (this.finished)
      return;
    if (['voice.session.ready', 'voice.provider.accepted', 'voice.task.associated', 'voice.task.result'].includes(type))
      observeLatency(this.dependencies.logger, type, {
        sessionId: this.identity.sessionId,
        epoch: this.identity.epoch,
        commandId,
        runId: typeof payload.runId === 'string' ? payload.runId : undefined
      });

    this.sink({
      version: 1,
      type,
      sessionId: this.identity.sessionId,
      conversationId: this.identity.conversationId,
      epoch: this.identity.epoch,
      generation: this.identity.generation,
      sequence: ++this.sequence,
      commandId,
      payload
    });
  }

  context(
    kind: Exclude<VoiceContextKind, 'instructions'>,
    content: string,
    delegationId: string | null,
    commandId: string,
    presentation?: 'task_result',
    announcement?: VoiceTaskAnnouncement,
    observer?: import('./VoiceTurnTelemetry.js').VoiceDeliveryObserver,
  ): void {
    if (this.identity.status !== 'active' || this.closing)
      return;
    if (presentation === 'task_result') {
      this.explanation.taskBoundary(performance.now());
      this.projection.startAssistantMessage();
    }

    if (kind === 'reply' || kind === 'receipt' || kind === 'commentary' || delegationId !== null)
      this.initialSpokenHandoff = undefined;
    this.provider.appendContext(kind, content, delegationId, commandId, announcement);
    if (presentation === 'task_result') {
      if (observer) this.turnTelemetry ??= new VoiceTurnTelemetry(undefined);
      this.turnTelemetry?.start('submission', commandId, observer);
    }

    observeLatency(this.dependencies.logger, 'voice.context.submitted', {
      sessionId: this.identity.sessionId,
      epoch: this.identity.epoch,
      delegationId: delegationId ?? undefined,
      commandId,
      scope: kind
    });
    this.receiptTelemetry.sent(commandId);
  }

  imageReceipt(receipt: VoiceImageReceipt): void {
    this.receiptTelemetry.track(receipt);
  }

  audio(frame: VoiceAudioFrame): void {
    if (this.closing)
      return; // Capture frames already in transit cannot reopen a closing provider epoch.
    if (this.identity.status !== 'active')
      throw new Error('Voice audio arrived before readiness');
    if (frame.sequence <= this.inputSequence || frame.sampleOffset < this.inputSampleEnd)
      throw new Error('Stale or reordered voice audio');

    const now = performance.now();
    const elapsedSamples = (now - this.readyAt) * 24;

    if (this.sentInputSamples + frame.pcm.byteLength / 2 > elapsedSamples + 4_800) {
      throw new Error('Voice input exceeds real-time pacing');
    }

    this.inputSequence = frame.sequence;
    this.inputSampleEnd = frame.sampleOffset + frame.pcm.byteLength / 2;
    this.lastInputAt = now;
    const pcm = this.microphoneMuted ? new Uint8Array(frame.pcm.byteLength) : frame.pcm;

    try {
      this.submitInputAudio(pcm);
    }
    catch (error) {
      if (this.closing) {
        return;
      }

      throw error;
    }

    this.sentInputSamples += pcm.byteLength / 2;
    this.recorder.append('input', pcm, Math.max(0, this.elapsed() - pcm.byteLength / 48));
  }

  private submitInputAudio(pcm: Uint8Array): void {
    const nonzero = pcm.some(byte => byte !== 0);

    this.nonzeroInputInFlight = nonzero;

    try {
      this.provider.appendAudio(pcm);
      this.hasNonzeroSubmittedInput ||= nonzero;
    } finally {
      this.nonzeroInputInFlight = false;
    }
  }

  async command(command: Exclude<VoiceSessionCommand, { type: 'voice.session.configure' }>): Promise<void> {
    if (command.sessionId !== this.identity.sessionId || command.epoch !== this.identity.epoch
      || command.generation !== this.identity.generation)
      throw new Error('Obsolete voice session generation');

    if (this.commands.has(command.id)) {
      this.emit('voice.command.accepted', {}, command.id);

      return;
    }

    // Final reports already in transit describe playout; they cannot reopen media or execute work.
    const finalReport = this.identity.status === 'closing'
      && ['voice.media.report', 'voice.playback.report'].includes(command.type);

    if (this.identity.status !== 'active' && !finalReport
      && !['voice.session.close', 'voice.media.ready'].includes(command.type))
      throw new Error('Voice session is not ready');

    switch (command.type) {
      case 'voice.input.video': {
        if (!this.model.capabilities.continuousVideo)
          throw new Error('Camera input is unavailable for this call.');

        if ('h264' in command.payload) {
          const fps = this.model.capabilities.videoStreamFps;
          if (!fps || !this.provider.appendH264)
            throw new Error('Camera streaming is unavailable for this call.');

          if (this.videoBudget.admit(fps, command.payload.h264.length))
            this.provider.appendH264(command.payload);
          return;
        }

        if (this.model.capabilities.videoStreamFps || !this.provider.appendVideo)
          throw new Error('Camera input is unavailable for this call.');

        // Camera frames are ephemeral. Discard bursts instead of delaying speech or queueing stale video.
        const now = performance.now();
        if (now - this.lastVideoAt >= 950) {
          this.lastVideoAt = now;
          this.provider.appendVideo(command.payload.jpeg);
        }
        return;
      }
      case 'voice.media.ready':
        if (this.identity.clientTransport !== 'webrtc'
          || command.payload.mediaGeneration !== this.identity.mediaGeneration)
          throw new Error('Obsolete media generation');

        this.provider.media?.ready(command.payload.mediaGeneration);
        break;
      case 'voice.media.report':
        if (this.identity.clientTransport !== 'webrtc'
          || command.payload.mediaGeneration !== this.identity.mediaGeneration)
          throw new Error('Obsolete RTC playback report');

        this.identity.rtcPlayback = { ...command.payload, epoch: this.identity.epoch, reportedAt: Date.now() };
        this.turnTelemetry?.playback('rtc', command.payload.audioEnergy ?? 0, command.payload.playing && !this.outputMuted);
        this.receiptTelemetry.playback('rtc', command.payload.audioEnergy ?? 0, command.payload.playing
          && !this.outputMuted);
        break;
      case 'voice.microphone.mute':
        this.microphoneMuted = command.payload.muted;
        this.provider.setMicrophoneMuted(command.payload.muted, command.id);
        break;
      case 'voice.output.control':
        if (command.payload.clear && !command.payload.muted) this.explanation.discarded(performance.now());
        if (command.payload.muted) this.explanation.clear();
        this.outputMuted = command.payload.muted;
        this.provider.media?.output(command.payload.muted);

        if (command.payload.clear || command.payload.muted)
          this.emit('voice.playback.clear', { reason: 'output_control' }, command.id);

        break;
      case 'voice.recording.set':
        if (command.payload.enabled && !this.model.capabilities.fullCallRecording)
          throw new Error('Full-call recording is disabled by server policy');

        this.recorder.setFullCallEnabled(command.payload.enabled, this.elapsed());
        this.identity.fullCallRecordingEnabled = command.payload.enabled;
        break;
      case 'voice.input.text':
        {
          if (!this.model.capabilities.textContext)
            throw new Error('The selected voice model does not accept typed input.');

          this.initialSpokenHandoff = undefined;
          const input = await this.dependencies.inputs.persist(this.identity, command.payload.text, command.id, command.payload.imageMediaIds);
          this.identity.contextRevision++;

          await this.save();
          await this.dependencies.delegations.typedInput(this, input, command.id);

          break;
        }
      case 'voice.playback.report':
        if (command.payload.receivedSequence >= this.audioSequence || command.payload.queuedSamples > 48_000
          || command.payload.playedSamples < this.lastPlayedSamples || command.payload.discardedSamples < this.lastDiscardedSamples
          || command.payload.playedSamples + command.payload.queuedSamples + command.payload.discardedSamples > this.deliveredSamples) {
          throw new Error('Invalid playback report');
        }

        this.lastPlayedSamples = command.payload.playedSamples;
        if (command.payload.discardedSamples > this.lastDiscardedSamples && !this.outputMuted)
          this.explanation.discarded(performance.now());
        this.lastDiscardedSamples = command.payload.discardedSamples;
        this.identity.playback = {
          ...command.payload,
          epoch: this.identity.epoch,
          reportedAt: Date.now(),
          provenance: 'client_reported'
        };
        this.turnTelemetry?.playback('pcm', command.payload.playedSamples, !this.outputMuted);
        this.receiptTelemetry.playback('pcm', command.payload.playedSamples, !this.outputMuted);
        break;
      case 'voice.session.close':
        await this.close(false, 'end_call');

        return;
    }

    this.commands.add(command.id);

    if (this.commands.size > 512)
      this.commands.delete(this.commands.values().next().value!);

    this.emit('voice.command.accepted', {}, command.id);
  }

  private onProviderEvent(event: VoiceProviderEvent): void {
    if (this.finished)
      return;

    switch (event.type) {
      case 'media':
        if (this.identity.clientTransport === 'webrtc' && event.grant.mediaGeneration === this.identity.mediaGeneration)
          this.emit('voice.session.media', { grant: event.grant });

        break;
      case 'media_state':
        this.emit('voice.session.media.state', { ...event });
        break;
      case 'recording':
        this.identity.recordingStatus = event.update.status;
        this.emit('voice.recording.updated', { ...event.update });
        break;
      case 'clip':
        {
          const current = this.entries().find(entry => entry.id === event.entry.id);

          if (current?.revision !== event.entry.revision)
            break;

          this.emit('conversation.entry.updated', {
            entry: {
              ...current,
              role: current.speaker,
              conversationId: this.identity.conversationId,
              content: [{ type: 'text', text: current.text }],
              status: 'open',
              voiceClip: { status: event.clip.status, revision: event.clip.revision, mediaId: event.clip.mediaId }
            },
            provenance: 'spoken'
          });
          break;
        }
      case 'archive_state':
        this.emit('voice.recording.coverage', { status: event.status, reason: event.reason });
        break;
      case 'interrupted':
        this.turnTelemetry?.interrupt();
        this.emit('voice.playback.clear', { reason: 'interrupted' });
        break;
      case 'audio_discarded':
        this.emit('voice.audio.discarded', { direction: event.direction, samples: event.samples, reason: event.reason });
        break;
      case 'ready':
        this.ready(event);
        break;
      case 'audio':
        if (this.receiptTelemetry.observing && event.pcm.some(byte => byte !== 0))
          this.receiptTelemetry.activity('first_audio', { provenance: 'provider_pcm' });

        this.turnTelemetry?.audio(event.pcm);
        this.outputAudio(event.pcm);
        break;
      case 'receipt_audio':
        this.receiptTelemetry.activity('first_audio', { provenance: 'provider_worker_pcm', workerObservedAt: event.receivedAt }, event.commandId);
        break;
      case 'caption_preview':
        // Drafts can change. Keep them outside history, intake, approvals and clip attribution.
        if (!this.closing && this.identity.status === 'active' && !this.quarantineUnbackedInput(event))
          this.emit('voice.caption.preview', { id: event.id, speaker: event.speaker, text: event.text });
        break;
      case 'transcript':
        this.transcript(event);
        break;
      case 'delegation_pending':
        // A hosted model is still deciding whether to propose a tool. Avoid
        // reinterpreting this same turn as a correction to the previous task.
        this.pendingHandoffUntil = event.active ? performance.now() + 15_000 : 0;
        if (event.active) this.initialSpokenHandoff = undefined;
        break;
      case 'delegation':
        {
          this.turnTelemetry?.activity('delegation');
          this.explanation.taskBoundary(performance.now());
          this.initialSpokenHandoff = undefined;
          const queuedAt = performance.now();
          const precedingBytes = this.durable.sizeBytes;
          this.dependencies.logger?.info('Voice provider delegation received', {
            sessionId: this.identity.sessionId,
            epoch: this.identity.epoch,
            delegationId: event.id,
            offsetMs: event.offsetMs,
            contextRevision: this.contextRevision
          });
          this.persist(128, () => {
            observeLatency(this.dependencies.logger, 'voice.handoff.queue', {
              sessionId: this.identity.sessionId,
              epoch: this.identity.epoch,
              delegationId: event.id,
              precedingBytes,
              queueMs: performance.now() - queuedAt
            });

            return this.dependencies.delegations.created(this, event.id, event.offsetMs);
          });
          break;
        }
      case 'ack':
        this.turnTelemetry?.activity('acknowledgement', event.commandId);
        this.receiptTelemetry.acknowledged(event.commandId);
        this.emit('voice.provider.accepted', { commandType: event.commandType }, event.commandId);
        this.persist(64, () => this.dependencies.delegations.acknowledged(this, event.commandId));
        break;
      case 'usage':
        this.identity.usageByEpoch ??= {};
        this.identity.usageByEpoch[this.identity.epoch] = {
          seconds: Math.max(this.identity.usageByEpoch[this.identity.epoch]?.seconds ?? 0, event.seconds),
          complete: event.final,
        };
        this.identity.usageSeconds = Object.values(this.identity.usageByEpoch).reduce((sum, usage) => sum + usage.seconds, 0);
        this.identity.usageComplete = Object.values(this.identity.usageByEpoch).every(usage => usage.complete);
        this.emit('voice.session.usage', {
          seconds: this.identity.usageSeconds,
          complete: this.identity.usageComplete,
          epochSeconds: event.seconds,
          epoch: this.identity.epoch
        });
        break;
      case 'error':
        this.observeConnection?.('voice.provider.error', {
          reason: event.code,
          fatal: event.fatal, recoverable: event.recoverable === true,
          providerStage: event.diagnostic?.stage,
          httpStatus: event.diagnostic?.httpStatus
        });
        this.emit('voice.error', {
          code: event.code,
          message: event.message,
          fatal: event.fatal && !event.recoverable,
          recoveryAvailable: event.recoverable === true
        }, event.commandId);

        if (event.fatal)
          void this.close(true, event.code);

        break;
      case 'closed':
        if (!this.closing)
          void this.close(event.reason !== 'expired', event.reason === 'expired' ? 'duration_limit' : 'provider_closed');

        break;
    }
  }

  private ready(event: Extract<VoiceProviderEvent, { type: 'ready' }>): void {
    if (this.closing)
      return;

    this.persist(128, async () => {
      await this.dependencies.sessions.saveEpoch(this.identity, event.providerSessionId);

      this.identity.status = 'active';
      this.readyAt = performance.now();
      this.lastInputAt = this.readyAt;

      await this.save();

      if (this.closing)
        return;

      this.observeConnection?.('voice.connection.ready', {
        recovered: this.identity.epoch > 1,
        elapsedMs: this.elapsed(),
        transport: this.identity.clientTransport ?? 'websocket'
      });
      this.emit('voice.session.ready', {
        model: this.model,
        voice: this.identity.voice,
        transport: this.identity.clientTransport ?? 'websocket',
        mediaGeneration: this.identity.mediaGeneration,
        toolSelection: { source: this.identity.tools === undefined ? 'conversation' : 'call', tools: this.identity.tools },
        restoredContext: (this.model.capabilities.textContext || this.model.capabilities.delegatedWork) && this.identity.epoch > 1,
        recording: {
          fullCallActive: this.identity.fullCallRecordingEnabled ?? false,
          allowed: this.model.capabilities.fullCallRecording,
          alignedAssistantRecording: this.model.capabilities.alignedAssistantRecording ?? false
        },
        playback: { startupMs: 150, maxQueuedMs: 500 }
      });
      this.clientReady = true;
      this.flushPendingOutputAudio();

      if (this.model.capabilities.delegatedWork)
        await this.dependencies.delegations.attach(this);
    });
  }

  private outputAudio(pcm: Uint8Array): void {
    if (!pcm.byteLength || pcm.byteLength % 2 !== 0) {
      this.fail('voice_invalid_provider_audio');

      return;
    }
    if (!this.clientReady && !this.closing) {
      // Readiness includes an asynchronous ownership write. Preserve bounded provider
      // output until its Ready event has reached the client, in original PCM order.
      if (this.pendingOutputBytes + pcm.byteLength > 24_000) {
        this.fail('voice_startup_audio_overload');

        return;
      }

      this.pendingOutputAudio.push(pcm.slice());
      this.pendingOutputBytes += pcm.byteLength;

      return;
    }

    if (this.identity.status !== 'active' && this.identity.status !== 'closing')
      return;

    const atMs = Math.max(this.outputEndMs, this.elapsed() - pcm.byteLength / 48);
    this.outputEndMs = atMs + pcm.byteLength / 48;

    if (!this.outputMuted && !this.closing)
      this.deliveredSamples += pcm.byteLength / 2;
    if (!this.outputMuted && !this.closing)
      this.emit('voice.audio.delta', {
        audio: Buffer.from(pcm).toString('base64'),
        audioSequence: this.audioSequence,
        sampleOffset: this.audioSamples,
        sampleRate: 24_000,
        generatedAtMs: atMs
      });

    this.audioSequence++;
    this.audioSamples += pcm.byteLength / 2;
    this.recorder.append('output', pcm, atMs);
  }

  private flushPendingOutputAudio(): void {
    const pending = this.pendingOutputAudio;
    this.pendingOutputAudio = [];
    this.pendingOutputBytes = 0;

    for (const pcm of pending)
      this.outputAudio(pcm);
  }

  private quarantineUnbackedInput(event: Extract<VoiceProviderEvent, { type: 'transcript' | 'caption_preview' }>): boolean {
    // Only WS ingress observes every post-mute PCM frame in this fresh provider epoch.
    // Never reset eligibility on mute: an earlier real frame may produce a delayed caption.
    if (event.speaker !== 'user' || this.identity.clientTransport !== 'websocket'
      || this.hasNonzeroSubmittedInput || this.nonzeroInputInFlight)
      return false;

    if (!this.inputQuarantineReported) {
      this.inputQuarantineReported = true;
      this.dependencies.logger?.warn('Voice spoken input quarantined', {
        sessionId: this.identity.sessionId,
        epoch: this.identity.epoch,
        generation: this.identity.generation,
        providerEventId: event.id,
        reason: 'no_nonzero_audio_submitted'
      });
    }

    return true;
  }

  private observeInitialHandoffCaption(fragment: VoiceTranscriptFragment): void {
    const state = this.initialSpokenHandoff;

    if (!state || !fragment.text.trim())
      return;

    // Input and output captions share a media clock but may arrive in either order.
    if (fragment.speaker === 'user') {
      state.userStartMs = Math.min(state.userStartMs ?? fragment.startMs, fragment.startMs);
      state.lastUserCaptionAt = performance.now();
    } else {
      state.assistantStartMs = Math.max(state.assistantStartMs ?? fragment.startMs, fragment.startMs);
    }
  }

  private resumeExplanation(now: number) {
    const interrupted = this.explanation.poll(now);
    if (!interrupted) return;
    const subject = interrupted.clarification ? 'before the short clarification' : 'before the interruption';
    try {
      this.context('thinking',
        'The caller asked to continue the explanation ' + subject + '. Use the earlier verified answer. ' +
        'Continue speaking with the remaining points in their original order. The clarification is over. ' +
        'Do not repeat an answer already given, delegate, approve or run any action. If unclear ask which topic.',
        null, 'resume-explanation-' + interrupted.id);
    } catch {
      this.dependencies.logger?.warn('Voice provider did not accept an explanation hint');
    }
  }

  private reportSettledInitialHandoff(now: number): void {
    const state = this.initialSpokenHandoff;
    if (state?.lastUserCaptionAt === undefined || now - state.lastUserCaptionAt < firstHandoffCaptionQuietMs
      || state.userStartMs === undefined || state.assistantStartMs === undefined || state.assistantStartMs < state.userStartMs)
      return;

    // A backchannel can overlap the caller's pause before a quantity or modifier.
    // Offer one reminder after the input settles; the provider still decides whether to delegate.
    this.initialSpokenHandoff = undefined;
    try {
      this.context('thinking',
        'No task has been received for this turn yet. If you just sent a delegation, wait for its result. Otherwise, if the request requires a tool or other backend work, delegate it now, once. Saying you are checking does not start a task. Never claim work is underway without confirmation. If a request is missing a necessary detail, ask for it aloud once. For ordinary conversation, continue naturally.',
        null, `handoff-state:${this.identity.epoch}`);
    } catch {
      this.dependencies.logger?.warn('Voice provider could not accept the initial handoff reminder', {
        sessionId: this.identity.sessionId, epoch: this.identity.epoch
      });
    }
  }

  private transcript(event: Extract<VoiceProviderEvent, { type: 'transcript' }>): void {
    if (this.quarantineUnbackedInput(event))
      return;

    if (event.speaker === 'assistant')
      this.receiptTelemetry.activity('first_caption', { provenance: 'provider_transcript', providerEventId: event.id });

    if (event.speaker === 'user') this.turnTelemetry?.start('transcript');
    else this.turnTelemetry?.activity('caption');

    const fragment: VoiceTranscriptFragment = {
      id: event.id,
      sessionId: this.identity.sessionId,
      epoch: this.identity.epoch,
      sequence: ++this.sequence,
      speaker: event.speaker,
      text: event.text,
      startMs: event.startMs,
      endMs: event.endMs,
      receivedAt: Date.now()
    };
    if (event.completeReply && event.speaker === 'assistant') this.projection.startAssistantMessage();
    const entry = this.projection.append(fragment);

    if (!entry)
      return;
    if (event.speaker === 'user')
      this.identity.contextRevision++;

    if (!this.outputMuted && this.model.capabilities.textContext && this.model.capabilities.delegatedWork)
      this.explanation.observe(entry, performance.now());
    this.observeInitialHandoffCaption(fragment);

    const input = event.speaker === 'user'
      ? { revision: this.contextRevision, receivedAtMonotonic: performance.now() } : undefined;

    this.emit(entry.revision === 1 ? 'conversation.entry.added' : 'conversation.entry.updated', {
      entry: {
        ...entry,
        role: entry.speaker,
        conversationId: this.identity.conversationId,
        content: [{ type: 'text', text: entry.text }],
        status: 'open'
      },
      provenance: 'spoken'
    });
    const bytes = Buffer.byteLength(JSON.stringify({ fragment, entry }));

    if (bytes > 65_536) {
      this.fail('voice_persistence_overload');

      return;
    }
    if (this.transcriptBatch && this.transcriptBatch.updates.length < 32 && this.transcriptBatch.bytes + bytes <= 65_536) {
      this.transcriptBatch.updates.push({ fragment, entry });
      this.transcriptBatch.bytes += bytes;

      if (input)
        this.transcriptBatch.input = input;

      return;
    }

    const batch = { updates: [{ fragment, entry }], bytes, input };
    this.transcriptBatch = batch;

    // Coalesce only queued, consecutive captions. No timer delays the first
    // fragment, and every non-caption durable event fences the batch below.
    if (!this.durable.enqueue(65_536, async () => {
      if (this.transcriptBatch === batch)
        this.transcriptBatch = undefined;

      await measureLatency(this.dependencies.logger, 'voice.transcript.persist', {
        sessionId: this.identity.sessionId,
        epoch: this.identity.epoch,
        fragments: batch.updates.length
      }, () => this.dependencies.transcripts.persistBatch(this.identity, this.connectionId, batch.updates,
        (messageId, sequence) => this.emit('message.persisted', { provenance: 'spoken', messageId, sequence })));

      const latest = new Map(batch.updates.map(update => [update.entry.id, update.entry]));

      for (const projected of latest.values())
        this.provider.media?.projected(projected);

      const dimensions = { sessionId: this.identity.sessionId, epoch: this.identity.epoch };
      await measureLatency(this.dependencies.logger, 'voice.transcript.session_update', dimensions, () => this.save());
      await measureLatency(this.dependencies.logger, 'voice.transcript.notify', dimensions,
        () => this.dependencies.delegations.contextChanged(this, batch.input));
    }))
      this.fail('voice_persistence_overload');
  }

  private tick(idleMs: number): void {
    if (this.closing || this.identity.status !== 'active')
      return;

    const now = performance.now();

    if (this.identity.clientTransport !== 'webrtc' && now - this.lastInputAt > idleMs) {
      void this.close(true, 'client_audio_timeout');

      return;
    }
    this.reportSettledInitialHandoff(now);
    this.resumeExplanation(now);

    if (!this.provider.media && now - this.lastInputAt > 120 && now - this.lastSilenceAt >= 40) {
      this.lastSilenceAt = now;

      // Provider keepalive silence is not microphone input. Charging it to the
      // client's pacing budget makes valid delayed PCM look like a burst after
      // repeated network/authentication gaps and eventually terminates the call.
      try {
        this.provider.appendAudio(new Uint8Array(1_920));
      }
      catch {
        this.fail('voice_audio_overload');
      }
    }
    if (this.identity.leaseExpiresAt - Date.now() < 20_000) {
      this.identity.leaseExpiresAt = Date.now() + 30_000;
      this.persist(64, () => this.save());
    }
  }

  private elapsed(): number {
    return performance.now() - this.started;
  }

  private persist(bytes: number, operation: () => Promise<void>): void {
    this.transcriptBatch = undefined;

    if (!this.durable.enqueue(bytes, operation))
      this.fail('voice_persistence_overload');
  }

  private async save(): Promise<void> {
    this.identity.updatedAt = Date.now();

    if (!await this.dependencies.sessions.update({ ...this.identity }))
      throw new Error('Voice ownership was lost');
  }

  private fail(code: string): void {
    if (this.closing || this.finished)
      return;

    this.emit('voice.error', { code, message: 'The voice session could not continue reliably.', fatal: true });
    void this.close(true, code);
  }

  get closingCompletion(): Promise<void> | undefined {
    return this.closing;
  }

  close(disconnected: boolean, reason: string): Promise<void> {
    if (this.closing)
      return this.closing;

    const closeStarted = this.observeConnection ? performance.now() : 0;
    if (disconnected && !this.readyAt && this.identity.epoch > 1)
      this.observeConnection?.('voice.connection.recovery_failed', { reason });

    this.observeConnection?.('voice.connection.closing', {
      reason,
      disconnected, elapsedMs: this.elapsed(),
      leaseRemainingMs: this.identity.leaseExpiresAt - Date.now(),
      lastInputAgeMs: this.identity.clientTransport === 'webrtc' ? undefined : closeStarted - this.lastInputAt
    });
    this.identity.status = 'closing';
    this.turnTelemetry?.close();
    this.receiptTelemetry.close(reason);
    this.stopMemoryMonitor?.();
    clearInterval(this.heartbeat);
    clearTimeout(this.timeout);
    this.emit('voice.playback.clear', { reason });
    this.emit('voice.session.state', { state: 'closing', reason });
    this.explanation.clear();
    this.closing = Promise.resolve().then(async () => {
      let incomplete = false;
      this.flushPendingOutputAudio();

      try {
        await this.provider.close();
      }
      catch {
        incomplete = true;
        this.identity.usageComplete = false;
      }

      await this.durable.drain();

      // WAV encoding/upload can outlast the call. Its durable segment manifests and
      // recovery worker own completion; audio teardown must not wait for media delivery.
      this.finalizeRecordings();
      this.identity.status = disconnected ? 'disconnected' : 'closed';
      this.identity.leaseExpiresAt = 0;

      try {
        await this.save();
      }
      catch {
        incomplete = true;
      }

      if (incomplete)
        this.emit('voice.error', {
          code: 'voice_finalization_incomplete',
          message: 'Some voice session state could not be finalized.',
          fatal: false
        });

      this.observeConnection?.('voice.connection.closed', {
        reason, disconnected,
        elapsedMs: performance.now() - closeStarted, finalizationComplete: !incomplete,
        usageComplete: this.identity.usageComplete,
        epochUsageComplete: this.identity.usageByEpoch?.[this.identity.epoch]?.complete
      });
      this.emit('voice.session.closed', {
        reason,
        state: this.identity.status,
        tasksPreserved: true,
        usageComplete: this.identity.usageComplete,
        finalizationComplete: !incomplete
      });
    }).catch(() => {
      this.emit('voice.error', {
        code: 'voice_finalization_incomplete',
        message: 'Some voice session state could not be finalized.',
        fatal: true
      });
    }).finally(() => {
      this.finished = true;

      try {
        this.dependencies.delegations.detach(this);
      }
      finally {
        this.ended();
      }
    });

    return this.closing;
  }

  private recordingFinalization?: Promise<void>;

  recordingsFinalized(): Promise<void> {
    return this.recordingFinalization ?? Promise.resolve();
  }

  private finalizeRecordings(): void {
    if (this.identity.recordingStatus === 'active')
      this.identity.recordingStatus = 'finalizing';

    this.recordingFinalization = Promise.resolve().then(() => this.recorder.close(this.elapsed())).catch(() => {
      this.identity.recordingStatus = 'partial';
    }).then(() => this.save()).catch(() => {
      // A replacement generation or unavailable DB cannot authorize an old connection
      // to overwrite session state. Recording manifests remain independently recoverable.
    });
  }
}
