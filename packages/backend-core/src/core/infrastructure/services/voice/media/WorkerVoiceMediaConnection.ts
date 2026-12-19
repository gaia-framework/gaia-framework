import { VoiceSourceDiagnostics } from '../recordings/VoiceSourceDiagnostics.js';
import { measureLatency, observeLatency, latencyEnabled } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { type LatencyLogger } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import type { VoiceContextKind, VoiceTaskAnnouncement, VoiceProviderConnection, VoiceProviderEvent, VoiceProviderStart, VoiceManagedMedia } from '../../../../domain/ports/speech/VoiceProvider.js';
import type { VoiceH264Frame, VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceRecorder } from '../../../../domain/ports/speech/VoiceRecordingService.js';
import type { VoiceRoomDiagnostic, VoiceRoomEngine, VoiceRoomEngineFactory } from '../../../../domain/ports/speech/VoiceRoomEngine.js';
import type { VoiceRoomBinding } from '../../../../domain/ports/speech/VoiceRoom.js';
import type { VoiceMessageClipCoordinator } from '../../../../application/services/voice/recordings/VoiceMessageClipCoordinator.js';
import type { TimedVoiceArchive } from '../recordings/TimedVoiceArchive.js';
import type { LiveKitVoiceGrants } from './LiveKitVoiceGrants.js';

export interface WorkerVoiceRecordingBundle {
  fullCall: VoiceRecorder;
  archive?: TimedVoiceArchive;
  clips: VoiceMessageClipCoordinator;
  recoverCaptions(): Promise<void>;
  beginFinalization?(): Promise<void>;
}

/** Owns media and recording clocks. GAIA's API remains the sole transcript/delegation/Run owner. */
export class WorkerVoiceMediaConnection implements VoiceProviderConnection {
  readonly media: VoiceManagedMedia;
  private readonly began = performance.now();
  private readonly sourceDiagnostics: VoiceSourceDiagnostics;
  private readonly abort = new AbortController();
  private provider?: VoiceProviderConnection;
  private room?: VoiceRoomEngine;
  private binding?: VoiceRoomBinding;
  private providerReady?: Extract<VoiceProviderEvent, { type: 'ready' }>;
  private clientReady: boolean;
  private roomReady = false;
  private admitted = false;
  private muted = false;
  private outputMuted = false;
  private readonly receiptAudio = new Map<string, number>();
  private finished = false;
  private mediaCommandSequence = 0;
  private closing?: Promise<void>;
  private readonly startup: Promise<void>;
  private readonly onAbort = () => this.closeDetached();
  private readonly readyTimeout: ReturnType<typeof setTimeout>;

  constructor(
    private readonly session: VoiceSessionRecord,
    private readonly input: VoiceProviderStart,
    private readonly recording: WorkerVoiceRecordingBundle,
    private readonly providerFactory: (input: VoiceProviderStart, receive: (event: VoiceProviderEvent) => void) => VoiceProviderConnection,
    private readonly receive: (event: VoiceProviderEvent) => void,
    private readonly livekit?: { grants: LiveKitVoiceGrants; room: VoiceRoomEngineFactory },
    private readonly logger?: LatencyLogger
  ) {
    this.sourceDiagnostics = new VoiceSourceDiagnostics(session, logger, 'provider_ingress');
    this.clientReady = session.clientTransport !== 'webrtc';
    this.media = {
      ready: generation => {
        if (generation !== (session.mediaGeneration ?? session.generation))
          throw new Error('Obsolete media readiness');

        this.clientReady = true;
        observeLatency(this.logger, 'voice.media.client_ready', { sessionId: this.session.sessionId, elapsedMs: this.elapsed() });
        this.maybeReady();
      },
      output: muted => {
        this.outputMuted = muted;
        this.room?.setOutputMuted(muted);
        this.recording.fullCall.setMediaState?.({ outputSuppressed: muted }, this.elapsed());
      },
      recording: enabled => {
        this.recording.fullCall.setFullCallEnabled(enabled, this.elapsed());
      },
      projected: entry => this.recording.clips.projected(entry),
    };
    input.signal.addEventListener('abort', this.onAbort, { once: true });
    this.readyTimeout = setTimeout(() => this.fail('voice_media_readiness_timeout'), 35000);
    this.startup = this.start().catch(() => this.fail('voice_media_startup_failed'));
  }

  private async start(): Promise<void> {
    return measureLatency(this.logger, 'voice.media.startup', { sessionId: this.session.sessionId, epoch: this.session.epoch, transport: this.session.clientTransport }, async () => {
      this.input.signal.throwIfAborted();

      if (this.session.clientTransport === 'webrtc') {
        if (!this.livekit)
          throw new Error('LiveKit voice runtime unavailable');

        const admission = await measureLatency(this.logger, 'voice.media.room_admission', { sessionId: this.session.sessionId }, () => this.livekit!.grants.admit(this.session.mediaGeneration ?? this.session.generation));
        this.binding = admission.binding;

        if (this.closing || this.abort.signal.aborted)
          return;

        this.room = this.livekit.room({
          url: admission.client.url,
          token: admission.workerToken,
          room: admission.binding.room,
          identity: admission.binding.assistantIdentity,
          microphoneIdentity: admission.binding.microphoneIdentity,
          microphoneTrack: admission.binding.microphoneTrack,
          assistantTrack: admission.binding.assistantTrack
        }, {
          diagnostic: value => this.observeRoom(value),
          audio: pcm => this.microphone(pcm),
          state: state => {
            if (this.closing || this.finished)
              return;

            this.roomReady = state === 'connected';
            this.recording.fullCall.setMediaState?.({ mediaConnected: this.roomReady }, this.elapsed());

            if (!this.roomReady) {
              this.room?.setMicrophoneMuted(true);
              this.provider?.setMicrophoneMuted(true, this.mediaCommandId());
            }
            else if (this.admitted) {
              this.room?.setMicrophoneMuted(this.muted);
              this.provider?.setMicrophoneMuted(this.muted, this.mediaCommandId());
            }

            this.receive({ type: 'media_state', state, mediaGeneration: this.session.mediaGeneration ?? this.session.generation });
            this.maybeReady();
          },
          dropped: samples => this.receive({
            type: 'audio_discarded',
            samples,
            direction: 'output',
            reason: 'room_output_overload'
          }),
        });

        await measureLatency(this.logger, 'voice.media.room_connect', { sessionId: this.session.sessionId }, () => this.room!.connect(this.abort.signal));

        if (this.closing || this.abort.signal.aborted)
          return;

        this.receive({ type: 'media', grant: admission.client });
      }

      if (this.closing || this.abort.signal.aborted)
        return;

      this.provider = this.providerFactory({ ...this.input, signal: this.abort.signal }, event => this.onProvider(event));

    });
  }

  private roomDiagnosticCount = 0;

  private observeRoom(value: VoiceRoomDiagnostic): void {
    if (this.closing || this.finished || this.roomDiagnosticCount >= 64 || !this.logger || !latencyEnabled(this.logger))
      return;

    this.roomDiagnosticCount++;

    try {
      if (!['transport_reconnecting', 'transport_reconnected', 'transport_disconnected', 'microphone_subscribed', 'microphone_unsubscribed', 'input_readiness'].includes(value.reason)
        || !['closed', 'transport', 'microphone', 'reader', 'subscription', 'ready'].includes(value.status))
        return;

      const flags = ['transportConnected', 'microphonePresent', 'readerPresent', 'participantPresent', 'expectedPublicationPresent', 'expectedSubscription'] as const;

      if (flags.some(key => typeof value[key] !== 'boolean'))
        return;

      const hashKeys = ['expectedRoomHash', 'actualRoomHash', 'expectedMicrophoneIdentityHash',
        'microphoneTrackHash', 'expectedLocalParticipantIdentityHash', 'actualLocalParticipantIdentityHash'] as const;
      const hashes = Object.fromEntries(hashKeys.flatMap(key => {
        const hash = value[key];

        return typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash) ? [[key, hash]] : [];
      }));

      observeLatency(this.logger, 'voice.media.room_state', {
        sessionId: this.session.sessionId,
        epoch: this.session.epoch,
        generation: this.session.mediaGeneration ?? this.session.generation,
        elapsedMs: this.elapsed(),
        reason: value.reason,
        status: value.status,
        ...Object.fromEntries(flags.map(key => [key, value[key]])),
        ...hashes,
        ...(Number.isSafeInteger(value.disconnectCode) && value.disconnectCode! >= 0 && value.disconnectCode! <= 65535
          ? { disconnectCode: value.disconnectCode } : {})
      });
    } catch { /* Optional diagnostics cannot interrupt the room state callback. */ }
  }

  private maybeReady(): void {
    if (this.admitted || this.closing || !this.providerReady || !this.clientReady
      || this.session.clientTransport === 'webrtc'
      && !this.roomReady)
      return;

    this.admitted = true;
    clearTimeout(this.readyTimeout);
    this.room?.setMicrophoneMuted(this.muted);

    if (this.session.fullCallRecordingEnabled)
      this.recording.fullCall.setFullCallEnabled(true, this.elapsed());

    observeLatency(this.logger, 'voice.media.ready', { sessionId: this.session.sessionId, epoch: this.session.epoch, elapsedMs: this.elapsed() });
    this.receive(this.providerReady);
  }

  private onProvider(event: VoiceProviderEvent): void {
    if (this.finished)
      return;

    if (event.type === 'ready') {
      observeLatency(this.logger, 'voice.media.provider_ready', { sessionId: this.session.sessionId, elapsedMs: this.elapsed() });
      this.providerReady = event;
      this.maybeReady();

      return;
    }
    if (event.type === 'interrupted') this.room?.clearOutput?.();

    if (event.type === 'archive_state' && event.reason === 'invalid_reflected_audio')
      this.sourceDiagnostics.reject('invalidReflectedAudio');

    if (event.type === 'archive_audio') {
      this.sourceDiagnostics.observe(Math.round(event.startMs * 24), Math.round(event.endMs * 24));
      this.recording.archive?.append(event.pcm, event.startMs, event.endMs);

      return;
    }
    if (event.type === 'audio') {
      this.observeMedia('outputBytes', event.pcm.byteLength);
      this.observeReceiptAudio(event.pcm);
      this.recording.fullCall.append('output', event.pcm, Math.max(0, this.elapsed() - event.pcm.byteLength / 48));

      if (!this.admitted || this.closing || this.outputMuted)
        return;
      if (this.room)
        this.room.appendOutput(event.pcm); else
        this.receive(event);

      return;
    }

    this.receive(event);
  }

  appendH264(frame: VoiceH264Frame): void {
    if (this.admitted && !this.closing && !this.finished)
      this.provider?.appendH264?.(frame);
  }

  appendVideo(jpeg: string): void {
    if (this.admitted && !this.closing && !this.finished)
      this.provider?.appendVideo?.(jpeg);
  }

  appendAudio(pcm: Uint8Array): void {
    if (this.session.clientTransport === 'webrtc')
      throw new Error('Microphone is owned by the admitted RTC track');

    this.microphone(pcm);
  }

  private diagnosticMediaAt = performance.now();
  private diagnosticMedia = {
    inputFrames: 0,
    inputBytes: 0,
    forwardedBytes: 0,
    gatedInputBytes: 0,
    outputBytes: 0
  };

  private observeMedia(field: 'outputBytes' | 'forwardedBytes' | 'gatedInputBytes', bytes: number, force = false): void {
    if (!latencyEnabled(this.logger))
      return;

    this.diagnosticMedia[field] += bytes;

    if (field !== 'outputBytes') {
      this.diagnosticMedia.inputFrames++;
      this.diagnosticMedia.inputBytes += bytes;
    }

    const now = performance.now();

    if (!force && now - this.diagnosticMediaAt < 1000)
      return;

    observeLatency(this.logger, 'voice.media.frames', {
      sessionId: this.session.sessionId,
      epoch: this.session.epoch,
      generation: this.session.mediaGeneration ?? this.session.generation,
      transport: this.session.clientTransport,
      windowMs: now - this.diagnosticMediaAt,
      muted: this.muted,
      ...this.diagnosticMedia
    });
    this.diagnosticMediaAt = now;
    this.diagnosticMedia = {
      inputFrames: 0,
      inputBytes: 0,
      forwardedBytes: 0,
      gatedInputBytes: 0,
      outputBytes: 0
    };
  }

  private microphone(pcm: Uint8Array): void {
    if (!this.admitted || this.muted || this.closing || this.finished
      || this.session.clientTransport === 'webrtc'
      && !this.roomReady) {
      this.observeMedia('gatedInputBytes', pcm.byteLength);

      return;
    }

    this.observeMedia('forwardedBytes', pcm.byteLength);
    this.provider?.appendAudio(pcm);
    this.recording.fullCall.append('input', pcm, Math.max(0, this.elapsed() - pcm.byteLength / 48));
  }

  setMicrophoneMuted(muted: boolean, commandId: string): void {
    this.muted = muted;
    this.room?.setMicrophoneMuted(muted || !this.admitted);
    this.recording.fullCall.setMediaState?.({ microphoneMuted: muted }, this.elapsed());
    this.provider?.setMicrophoneMuted(muted, commandId);
  }

  appendContext(
    kind: VoiceContextKind,
    content: string,
    delegationId: string | null,
    commandId: string,
    announcement?: VoiceTaskAnnouncement
  ): void {
    if (kind === 'commentary' && commandId.startsWith('image-receipt:')) {
      if (this.receiptAudio.size >= 32)
        this.receiptAudio.delete(this.receiptAudio.keys().next().value!);

      this.receiptAudio.set(commandId, Date.now());
    }

    this.provider?.appendContext(kind, content, delegationId, commandId, announcement);
    observeLatency(this.logger, 'voice.media.context_forwarded', { sessionId: this.session.sessionId, commandId, scope: kind });
  }

  private observeReceiptAudio(pcm: Uint8Array): void {
    if (!this.receiptAudio.size)
      return;

    const signal = pcm.some(byte => byte !== 0);

    for (const [commandId, sentAt] of this.receiptAudio) {
      if (Date.now() - sentAt > 120_000)
        this.receiptAudio.delete(commandId);
      else if (signal) {
        this.receiptAudio.delete(commandId);
        this.receive({ type: 'receipt_audio', commandId, receivedAt: Date.now() });
      }
    }
  }

  private elapsed(): number {
    return performance.now() - this.began;
  }

  private mediaCommandId(): string {
    return `media-${this.session.mediaGeneration ?? this.session.generation}-${++this.mediaCommandSequence}`;
  }

  private fail(code: string): void {
    if (this.closing || this.finished)
      return;

    const stage = this.session.clientTransport === 'webrtc' && !this.binding ? 'room_admission'
      : this.session.clientTransport === 'webrtc' && !this.roomReady ? 'room_connection'
        : !this.providerReady ? 'provider_startup' : !this.clientReady ? 'client_media_ready' : 'media_recovery';
    this.receive({
      type: 'error',
      code,
      message: 'The voice media session could not start or recover.',
      fatal: true,
      recoverable: true,
      diagnostic: { stage }
    });
    // Schedule after startup settles; closing never awaits its own startup promise.
    queueMicrotask(() => this.closeDetached());
  }

  private closeDetached(): void {
    void this.close().catch(() => this.receive({
      type: 'error',
      code: 'voice_media_finalization_deferred',
      message: 'Some recordings are still being recovered.',
      fatal: false,
      recoverable: true
    }));
  }

  close(): Promise<void> {
    return this.closing ??= Promise.resolve().then(() => this.stop());
  }

  private async stop(): Promise<void> {
    this.observeMedia('outputBytes', 0, true);
    clearTimeout(this.readyTimeout);
    this.admitted = false;
    this.input.signal.removeEventListener('abort', this.onAbort);
    this.room?.setMicrophoneMuted(true);
    this.room?.setOutputMuted(true);

    if (!this.provider)
      this.abort.abort();

    await this.startup;

    const failures: unknown[] = [];

    const finish = async (stage: string, operation: () => Promise<unknown> | undefined) => {
      try {
        await measureLatency(this.logger, `voice.media.finalize.${stage}`, {
          sessionId: this.session.sessionId,
          epoch: this.session.epoch,
          generation: this.session.generation,
          transport: this.session.clientTransport
        }, operation);
      }
      catch (error) {
        failures.push(error);
      }
    };

    await finish('ownership', () => this.recording.beginFinalization?.());
    await finish('provider_close', () => this.provider?.close());

    this.abort.abort();

    await finish('room_close', () => this.room?.close());

    this.room = undefined;
    this.provider = undefined;

    if (this.binding)
      await finish('retire_grant', () => this.livekit?.grants.retire(this.binding!));

    await finish('archive_close', () => this.recording.archive?.close());
    await finish('recover_captions', () => this.recording.recoverCaptions());
    await finish('clips_close', () => this.recording.clips.close({ sourcesDrained: failures.length === 0 }));
    await finish('full_call_close', () => this.recording.fullCall.close(this.elapsed()));

    this.sourceDiagnostics.finish();
    this.finished = true;

    if (failures.length)
      throw new AggregateError(failures, 'Voice media finalization was incomplete');
  }
}
