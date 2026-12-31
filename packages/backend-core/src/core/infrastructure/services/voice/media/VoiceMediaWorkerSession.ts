import { GOOGLE_LIVE_MODELS } from '../../../ai/llm/providers/google/live/GoogleLiveConfig.js';
import { META_LIVE_MODEL } from '../../../ai/llm/providers/meta/live/MetaLiveConfig.js';
import { liveVideoH264 } from '../../../../../shared/utils/voice/LiveVideoH264.js';
import { liveVideoJpeg } from '../../../../../shared/utils/voice/LiveVideoJpeg.js';
import type WebSocket from 'ws';
import type { VoiceConnectionObserver } from '../../../../application/services/voice/session/VoiceConnectionDiagnostics.js';
import {
  voiceContextKinds,
  type VoiceProviderConnection,
  type VoiceProviderEvent,
  type VoiceProviderStart,
} from '../../../../domain/ports/speech/VoiceProvider.js';
import {
  decodeVoiceMediaFrame,
  encodeVoiceMediaFrame,
} from '../../../../../shared/utils/voice/VoiceMediaFrame.js';
import { z } from 'zod';
import { AZURE_LIVE_ID } from '../../../ai/llm/providers/azure/live/AzureLiveConfig.js';
import { FAMILIAR_LIVE_MODEL } from '../../../ai/llm/providers/familiar/live/FamiliarLiveConfig.js';
import { OPENAI_LIVE_MODELS } from '../../../ai/llm/providers/openai/live/OpenAILiveConfig.js';

export const MediaAdmissionSchema = z
  .object({
    version: z.literal(1),
    type: z.literal('start'),
    sessionId: z.string().uuid(),
    userId: z.string().min(1),
    ownerId: z.string().min(1),
    epoch: z.number().int().positive(),
    generation: z.number().int().positive(),
    model: z.enum([
      ...OPENAI_LIVE_MODELS,
      FAMILIAR_LIVE_MODEL,
      AZURE_LIVE_ID,
      META_LIVE_MODEL,
      ...GOOGLE_LIVE_MODELS,
    ]),
    voice: z.string().min(1).max(100),
    instructions: z.string().max(100000),
    clientPacedAudio: z.literal(true).optional(),
    responsesPlan: z
      .object({
        model: z.string().min(1),
        instructions: z.string(),
        functions: z.array(
          z.object({
            name: z.string().min(1),
            description: z.string(),
            parameters: z
              .looseObject({
                type: z.literal('object'),
                properties: z.record(z.string(), z.looseObject({})),
              })
              .or(z.object({}).strict())
              .optional(),
          }),
        ),
      })
      .optional(),
    history: z.array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(40000) })).max(128),
    transport: z.enum(['websocket', 'webrtc']).default('websocket'),
    mediaGeneration: z.number().int().positive().default(1),
  })
  .strict();

export type MediaAdmission = z.infer<typeof MediaAdmissionSchema> & { channelId?: string };

export type MediaProviderFactory = (
  input: VoiceProviderStart,
  receive: (event: VoiceProviderEvent) => void,
  admission: MediaAdmission,
) => VoiceProviderConnection | Promise<VoiceProviderConnection>;

const command = z.discriminatedUnion('type', [
  z.object({ type: z.literal('lease') }),
  z.object({ type: z.literal('video'), jpeg: liveVideoJpeg }).strict(),
  z.object({ type: z.literal('h264'), frame: liveVideoH264 }).strict(),
  z.object({ type: z.literal('close') }),
  z.object({ type: z.literal('media_ready'), mediaGeneration: z.number().int().positive() }),
  z.object({ type: z.literal('output'), muted: z.boolean() }),
  z.object({
    type: z.literal('recording'),
    enabled: z.boolean(),
    discardBeforeSequence: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal('projected'),
    entry: z.object({
      id: z.string(),
      messageId: z.string(),
      sessionId: z.string(),
      epoch: z.number().int(),
      speaker: z.enum(['user', 'assistant']),
      index: z.number().int(),
      revision: z.number().int().positive(),
      text: z.string().max(100000),
      startMs: z.number().nonnegative(),
      endMs: z.number().nonnegative(),
      partial: z.boolean(),
    }),
  }),
  z.object({
    type: z.literal('mute'),
    muted: z.boolean(),
    id: z.string().min(1).max(128),
    discardBeforeSequence: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal('context'),
    kind: z.enum(voiceContextKinds),
    announcement: z
      .object({
        task: z.string().min(1).max(128),
        speech: z.string().min(1).max(500),
        rejected: z.boolean().optional(),
      })
      .optional(),
    content: z.string().max(16000),
    delegationId: z.string().max(128).nullable(),
    id: z.string().min(1).max(128),
  }),
]);

/** One API generation owns both channels. The worker never executes Runs or approvals. */
export class VoiceMediaWorkerSession {
  private readonly abort = new AbortController();
  private provider?: VoiceProviderConnection;
  private sequence = 0;
  private inputSequence = -1;
  private minimumInputSequence = 0;
  private leaseAt = performance.now();
  private readonly leaseTimer: ReturnType<typeof setInterval>;
  private checking = false;
  private closed = false;
  private closing?: Promise<void>;
  private lastCheck = 0;

  constructor(
    readonly admission: MediaAdmission,
    private readonly control: WebSocket,
    private readonly audio: WebSocket,
    private readonly authorize: (admission: MediaAdmission) => Promise<boolean>,
    private readonly retired: () => void,
    private readonly failed?: (code: string) => void,
    private readonly observe?: VoiceConnectionObserver,
  ) {
    this.leaseTimer = setInterval(() => this.checkLease(), 1000);
  }

  async start(factory: MediaProviderFactory): Promise<void> {
    const provider = await factory(
      {
        model: this.admission.model,
        voice: this.admission.voice,
        instructions: this.admission.instructions,
        history: this.admission.history,
        ...(this.admission.clientPacedAudio && { clientPacedAudio: true }),
        responsesPlan: this.admission.responsesPlan,
        signal: this.abort.signal,
      },
      (event) => this.deliver(event),
      this.admission,
    );

    if (this.closed || this.closing) {
      await provider.close();

      return;
    }

    this.provider = provider;
  }

  receiveAudio(bytes: Uint8Array): void {
    if (this.closed || this.closing) return;

    const frame = decodeVoiceMediaFrame(bytes);

    if (frame.kind !== 'input' || frame.sequence <= this.inputSequence || frame.pcm.byteLength > 4800)
      throw new Error('Invalid microphone frame');

    this.inputSequence = frame.sequence;

    if (frame.sequence >= this.minimumInputSequence) this.provider?.appendAudio(frame.pcm);
  }

  receiveControl(value: unknown): void {
    const input = command.parse(value);

    if (this.closed || this.closing) return;

    switch (input.type) {
      case 'h264':
        this.provider?.appendH264?.(input.frame);
        return;
      case 'video':
        this.provider?.appendVideo?.(input.jpeg);
        break;
      case 'lease':
        this.leaseAt = performance.now();
        break;
      case 'close':
        void this.close();
        break;
      case 'media_ready':
        this.provider?.media?.ready(input.mediaGeneration);
        break;
      case 'output':
        this.provider?.media?.output(input.muted);
        break;
      case 'recording':
        this.minimumInputSequence = Math.max(this.minimumInputSequence, input.discardBeforeSequence);
        this.provider?.media?.recording(input.enabled);
        break;
      case 'projected':
        this.provider?.media?.projected(input.entry);
        break;
      case 'mute':
        this.minimumInputSequence = Math.max(this.minimumInputSequence, input.discardBeforeSequence);
        this.provider?.setMicrophoneMuted(input.muted, input.id);
        break;
      case 'context':
        this.provider?.appendContext(
          input.kind,
          input.content,
          input.delegationId,
          input.id,
          input.announcement,
        );
        break;
    }
  }

  private deliver(event: VoiceProviderEvent): void {
    if (this.closed) return;

    if (event.type === 'audio' || event.type === 'archive_audio') {
      if (this.audio.readyState !== 1 || this.audio.bufferedAmount > 24000) {
        this.send({
          type: 'audio_discarded',
          samples: event.pcm.byteLength / 2,
          direction: 'output',
          reason: 'worker_channel_overload',
        });

        return;
      }

      this.audio.send(
        encodeVoiceMediaFrame({
          kind: event.type === 'audio' ? 'output' : 'archive',
          sequence: this.sequence++,
          startMs: event.type === 'archive_audio' ? event.startMs : 0,
          endMs: event.type === 'archive_audio' ? event.endMs : 0,
          pcm: event.pcm,
        }),
      );
    } else this.send(event);
  }

  private send(event: VoiceProviderEvent): void {
    // A newer snapshot replaces this one. Never skip clears or durable events.
    if (event.type === 'caption_preview' && event.text && this.control.bufferedAmount > 8192) return;

    if (this.control.readyState !== 1 || this.control.bufferedAmount > 65536) {
      void this.close();

      return;
    }

    this.control.send(JSON.stringify({ version: 1, type: 'event', event }));
  }

  private checkLease(): void {
    if (this.closed || this.closing) return;

    const now = performance.now();

    if (now - this.leaseAt > 6000) {
      this.observe?.('voice.worker.lease', { status: 'timeout', leaseAgeMs: now - this.leaseAt });
      void this.close();

      return;
    }

    if (this.checking || now - this.lastCheck < 4000) return;

    this.checking = true;
    this.lastCheck = now;
    void this.authorize(this.admission)
      .then((allowed) => {
        if (!allowed && !this.closed && !this.closing) {
          this.observe?.('voice.worker.lease', { status: 'denied', elapsedMs: performance.now() - now });
          void this.close();
        }
      })
      .catch(() => {
        if (!this.closed && !this.closing)
          this.observe?.('voice.worker.lease', { status: 'error', elapsedMs: performance.now() - now });

        return this.close();
      })
      .finally(() => {
        this.checking = false;
      });
  }

  close(): Promise<void> {
    this.closing ??= Promise.resolve()
      .then(() => this.stop())
      .catch(() => {
        // Every call site shares cleanup; detached socket callbacks must never reject globally.
        this.failed?.('voice_media_finalization_deferred');
      });

    return this.closing;
  }

  private async stop(): Promise<void> {
    clearInterval(this.leaseTimer);

    try {
      await this.provider?.close();
    } finally {
      this.closed = true;
      this.abort.abort();
      this.provider = undefined;
      this.control.close(1000, 'Media generation retired');
      this.audio.close(1000, 'Media generation retired');
      this.retired();
    }
  }
}
