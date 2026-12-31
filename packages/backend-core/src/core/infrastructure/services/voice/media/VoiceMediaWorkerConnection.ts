import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { z } from 'zod';
import { voiceDiagnosticStages } from '../../../../application/services/voice/session/VoiceConnectionDiagnostics.js';
import type { VoiceContextKind, VoiceTaskAnnouncement, VoiceProviderConnection, VoiceProviderEvent } from '../../../../domain/ports/speech/VoiceProvider.js';
import { decodeVoiceMediaFrame, encodeVoiceMediaFrame } from '../../../../../shared/utils/voice/VoiceMediaFrame.js';
import type { MediaAdmission } from './VoiceMediaWorkerSession.js';
import { mediaEventSchemas } from './VoiceMediaEventSchemas.js';
import type { VoiceH264Frame } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceManagedMedia } from '../../../../domain/ports/speech/VoiceProvider.js';

const eventSchema = z.discriminatedUnion('type', [
  ...mediaEventSchemas,
  z.object({ type: z.literal('interrupted') }),
  z.object({
    type: z.literal('caption_preview'),
    id: z.string().uuid(),
    speaker: z.enum(['user', 'assistant']),
    text: z.string().max(8192)
  }),
  z.object({
    type: z.literal('ready'),
    providerSessionId: z.string(),
    model: z.string(),
    voice: z.string(),
    sampleRate: z.literal(24000)
  }),
  z.object({
    type: z.literal('transcript'),
    completeReply: z.boolean().optional(),
    id: z.string(),
    speaker: z.enum(['user', 'assistant']),
    text: z.string(),
    startMs: z.number(),
    endMs: z.number()
  }),
  z.object({ type: z.literal('delegation'), id: z.string(), offsetMs: z.number() }),
  z.object({ type: z.literal('delegation_pending'), active: z.boolean() }),
  z.object({ type: z.literal('ack'), commandId: z.string(), commandType: z.string() }),
  z.object({
    type: z.literal('receipt_audio'),
    commandId: z.string().max(200),
    receivedAt: z.number().finite().nonnegative()
  }),
  z.object({ type: z.literal('usage'), seconds: z.number().nonnegative(), final: z.boolean() }),
  z.object({ type: z.literal('closed'), reason: z.literal('expired').optional(), transportLost: z.literal(true).optional() }),
  z.object({
    type: z.literal('error'),
    code: z.string(),
    message: z.string(),
    fatal: z.boolean(),
    transportLost: z.literal(true).optional(),
    recoverable: z.boolean().optional(),
    commandId: z.string().optional(),
    // Keep the failure actionable even if a newer worker reports an unfamiliar stage.
    diagnostic: z.object({
      stage: z.enum(voiceDiagnosticStages),
      httpStatus: z.number().int().min(100).max(599).optional()
    }).optional().catch(undefined)
  }),
  z.object({
    type: z.literal('archive_state'),
    status: z.enum(['connected', 'interrupted']),
    reason: z.string().optional()
  }),
  z.object({
    type: z.literal('audio_discarded'),
    samples: z.number().nonnegative(),
    direction: z.enum(['input', 'output']),
    reason: z.string()
  }),
]);

/** API-side proxy. Native dependencies, provider credentials and media processing stay in the worker. */
export class VoiceMediaWorkerConnection implements VoiceProviderConnection {
  readonly media: VoiceManagedMedia = {
    ready: mediaGeneration => this.send({ type: 'media_ready', mediaGeneration }),
    output: muted => this.send({ type: 'output', muted }),
    recording: enabled => this.send({ type: 'recording', enabled, discardBeforeSequence: this.sequence }),
    projected: entry => this.send({ type: 'projected', entry }),
  };
  private readonly control: WebSocket;
  private readonly audio: WebSocket;
  private readonly startup: ReturnType<typeof setTimeout>;
  private lease?: ReturnType<typeof setInterval>;
  private started = false;
  private ready = false;
  private finished = false;
  private providerClosed = false;
  private closing?: Promise<void>;
  private sequence = 0;
  private receivedSequence = -1;
  private videoBytes = 0;
  private resolveClosed: () => void = () => undefined;
  private readonly closed = new Promise<void>(resolve => {
    this.resolveClosed = resolve;
  });
  private readonly abort: () => void;

  constructor(
    endpoint: string,
    secret: string,
    private readonly admission: MediaAdmission,
    private readonly signal: AbortSignal,
    private readonly receive: (event: VoiceProviderEvent) => void
  ) {
    signal.throwIfAborted();
    const base = new URL(endpoint);
    base.protocol = base.protocol === 'https:' || base.protocol === 'wss:' ? 'wss:' : 'ws:';
    const id = randomUUID();
    const options = {
      headers: { Authorization: `Bearer ${secret}` },
      handshakeTimeout: 10000,
      perMessageDeflate: false,
      maxPayload: 262144
    };
    this.control = new WebSocket(new URL(`/voice-media/v1/${id}/control`, base), options);
    this.audio = new WebSocket(new URL(`/voice-media/v1/${id}/audio`, base), options);
    this.abort = () => {
      void this.close();
    };
    signal.addEventListener('abort', this.abort, { once: true });
    this.startup = setTimeout(() => this.fail('voice_media_startup_timeout'), 35000);

    for (const socket of [this.control, this.audio]) {
      socket.on('open', () => this.start());
      socket.on('error', () => this.transportFailed(socket));
      socket.on('close', () => this.finish());
    }

    this.control.on('message', (data, binary) => {
      try {
        if (binary)
          throw new Error('Binary control event');

        const envelope = z.object({ version: z.literal(1), type: z.literal('event'), event: eventSchema }).parse(JSON.parse(data.toString()));

        if (envelope.event.type === 'ready') {
          this.ready = true;
          clearTimeout(this.startup);
        }

        if (envelope.event.type === 'closed')
          this.providerClosed = true;

        this.receive(envelope.event);
      } catch {
        this.fail('voice_media_invalid_event');
      }
    });
    this.audio.on('message', (data, binary) => {
      try {
        if (!binary)
          throw new Error('Invalid media payload');

        const bytes = Array.isArray(data) ? Buffer.concat(data) : data instanceof ArrayBuffer ? new Uint8Array(data) : data;
        const frame = decodeVoiceMediaFrame(bytes);

        if (frame.kind === 'input' || frame.sequence <= this.receivedSequence)
          throw new Error('Invalid worker audio sequence');

        this.receivedSequence = frame.sequence;
        this.receive(frame.kind === 'archive' ? {
          type: 'archive_audio',
          pcm: frame.pcm,
          startMs: frame.startMs,
          endMs: frame.endMs
        }
          : { type: 'audio', pcm: frame.pcm });
      } catch {
        this.fail('voice_media_invalid_audio');
      }
    });
  }

  private start(): void {
    if (this.started || this.finished || this.closing || this.control.readyState !== 1 || this.audio.readyState !== 1)
      return;

    this.started = true;
    this.control.send(JSON.stringify(this.admission));
    this.lease = setInterval(() => {
      if (!this.finished && this.control.readyState === 1)
        this.send({ type: 'lease' });
    }, 2000);
  }

  appendAudio(pcm: Uint8Array): void {
    if (!this.ready || this.finished || this.closing)
      throw new Error('Voice media is not ready');

    if (this.audio.bufferedAmount > 9600) {
      this.receive({
        type: 'audio_discarded',
        samples: pcm.byteLength / 2,
        direction: 'input',
        reason: 'worker_channel_overload'
      });

      return;
    }

    this.audio.send(encodeVoiceMediaFrame({
      kind: 'input',
      sequence: this.sequence++,
      startMs: 0,
      endMs: 0,
      pcm
    }));
  }

  appendVideo(jpeg: string): void {
    this.sendCamera({ type: 'video', jpeg });
  }

  appendH264(frame: VoiceH264Frame): void {
    this.sendCamera({ type: 'h264', frame });
  }

  private sendCamera(input: { type: 'video'; jpeg: string } | { type: 'h264'; frame: VoiceH264Frame }): void {
    if (!this.ready || this.finished || this.closing || (input.type === 'video' && this.videoBytes)
      || this.control.readyState !== WebSocket.OPEN || this.control.bufferedAmount) return;

    // Permit small interdependent frames in a single socket flush. Keep
    // lease renewals, mute and task results available while they drain.
    const message = JSON.stringify(input);
    const size = Buffer.byteLength(message);
    if (this.videoBytes + size > 180_224) return;

    this.videoBytes += size;
    this.control.send(message, error => {
      this.videoBytes -= size;
      if (error) this.transportFailed(this.control);
    });
  }

  appendContext(
    kind: VoiceContextKind,
    content: string,
    delegationId: string | null,
    commandId: string,
    announcement?: VoiceTaskAnnouncement
  ): void {
    this.send({
      type: 'context',
      kind,
      content,
      delegationId,
      announcement,
      id: commandId
    });
  }

  setMicrophoneMuted(muted: boolean, commandId: string): void {
    this.send({
      type: 'mute',
      muted,
      id: commandId,
      discardBeforeSequence: this.sequence
    });
  }

  private send(command: object): void {
    if (this.control.readyState !== 1 || this.control.bufferedAmount > 65536 + this.videoBytes) {
      this.fail('voice_media_control_overload');

      return;
    }

    this.control.send(JSON.stringify(command));
  }

  close(): Promise<void> {
    this.closing ??= this.stop();

    return this.closing;
  }

  private async stop(): Promise<void> {
    clearTimeout(this.startup);
    clearInterval(this.lease);

    if (this.finished)
      return;
    if (this.control.readyState === 1)
      this.send({ type: 'close' });

    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      await Promise.race([
        this.closed,
        new Promise<void>(resolve => {
          timer = setTimeout(resolve, 7000);
        })
      ]);
    }
    finally {
      clearTimeout(timer);
      this.finish();
    }
  }

  private transportFailed(socket: WebSocket): void {
    if (!this.closing && !this.providerClosed)
      this.fail('voice_media_transport_failed', socket === this.audio ? 'worker_audio' : 'worker_control');
  }

  private fail(code: string, stage?: string): void {
    if (this.finished)
      return;

    this.receive({
      type: 'error',
      code,
      message: 'The GAIA voice media worker is unavailable.',
      ...(stage ? { diagnostic: { stage } } : {}),
      fatal: true,
      recoverable: true
    });
    this.finish();
  }

  private finish(): void {
    if (this.finished)
      return;

    this.finished = true;
    clearTimeout(this.startup);
    clearInterval(this.lease);
    this.signal.removeEventListener('abort', this.abort);
    this.control.terminate();
    this.audio.terminate();
    this.resolveClosed();

    if (!this.closing && !this.providerClosed)
      this.receive({ type: 'closed' });
  }
}
