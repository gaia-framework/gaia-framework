import { inject, injectable } from 'inversify';
import WebSocket from 'ws';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../di/types.js';
import { LiveTranscriptionProvider, LiveTranscriptionSession, ProviderTranscriptionEvent } from '../../../../domain/ports/speech/LiveTranscriptionProvider.js';
import { LiveTranscriptionConfiguration, TranscriptionCapabilities, TranscriptionProviderCapability } from '../../../../domain/models/speech/Transcription.js';
import { resolveTranscriptionModel, transcriptionRejection, validateTranscriptionContext } from '../../../../domain/services/media/TranscriptionPolicy.js';
import { transcriptionFailure } from './TranscriptionHttp.js';

@injectable()
export class OpenAILiveTranscriptionProvider implements LiveTranscriptionProvider {
  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  limits(): TranscriptionCapabilities['limits'] {
    return {
      sessionMs: this.config.getOptionalNumber('ai.speech.transcription.live.sessionMs') ?? 900_000,
      idleMs: this.config.getOptionalNumber('ai.speech.transcription.live.idleMs') ?? 120_000,
      finalizationMs: this.config.getOptionalNumber('ai.speech.transcription.live.finalizationMs') ?? 30_000,
      maxFrameBytes: 65_536,
    };
  }

  capability(): TranscriptionProviderCapability {
    return { id: 'openai', configured: !!this.config.getOptionalString('ai.llm.providers.openai.apiKey')?.trim(), access: 'unverified', models: [
      { id: 'openai/gpt-live-transcribe', providerModel: 'gpt-live-transcribe', displayName: 'GPT Live Transcribe', modes: ['live'], settings: ['prompt', 'keywords', 'languages'], languageHintMode: 'multiple', formats: ['pcm16le-24000-mono'], delays: ['minimal', 'low', 'medium', 'high', 'xhigh'], liveBehavior: 'continuous', turnDetections: ['manual'] },
      { id: 'openai/gpt-transcribe', providerModel: 'gpt-transcribe', displayName: 'GPT Transcribe', modes: ['live'], settings: ['prompt', 'keywords', 'languages'], languageHintMode: 'multiple', formats: ['pcm16le-24000-mono'], liveBehavior: 'committed-turn', turnDetections: ['server_vad', 'manual'] },
    ] };
  }

  async connect(config: LiveTranscriptionConfiguration, signal: AbortSignal, emit: (event: ProviderTranscriptionEvent) => void): Promise<LiveTranscriptionSession> {
    const model = resolveTranscriptionModel(this.capability().models, config.model, 'gpt-live-transcribe');
    validateTranscriptionContext(config, model);
    if (config.delay !== undefined && !model.delays?.includes(config.delay)) throw transcriptionRejection('Unsupported delay for this transcription model.');
    if (config.turnDetection !== undefined && !model.turnDetections?.includes(config.turnDetection)) throw transcriptionRejection(`${model.id} supports ${model.turnDetections?.join(', ')} turn detection only.`);
    const key = this.config.getOptionalString('ai.llm.providers.openai.apiKey')?.trim();
    if (!key) throw transcriptionFailure(503);
    const socket = new WebSocket('wss://api.openai.com/v1/realtime?intent=transcription', {
      headers: { Authorization: `Bearer ${key}` }, maxPayload: 1_048_576, handshakeTimeout: 10_000,
    });
    const session = new OpenAILiveTranscriptionSession(socket, emit, this.limits().finalizationMs);
    const abort = () => session.cancel();
    signal.addEventListener('abort', abort, { once: true });
    socket.once('close', () => signal.removeEventListener('abort', abort));
    if (signal.aborted) { session.cancel(); throw transcriptionFailure(408); }
    await session.configure({ ...config, model: model.providerModel });
    return session;
  }
}

export function openAITranscriptionSessionUpdate(config: LiveTranscriptionConfiguration) {
  return { type: 'session.update', session: { type: 'transcription', audio: { input: {
    format: { type: 'audio/pcm', rate: 24000 },
    transcription: { model: config.model, ...(config.prompt !== undefined && { prompt: config.prompt }), ...(config.keywords && { keywords: config.keywords }), ...(config.languages && { languages: config.languages }), ...(config.model === 'gpt-live-transcribe' && { delay: config.delay ?? 'low' }) },
    turn_detection: config.turnDetection === 'manual' || config.model === 'gpt-live-transcribe' ? null : { type: 'server_vad', threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 500 },
  } } } };
}

/** Owns only the upstream protocol. Application/transport identity never enters OpenAI. */
export class OpenAILiveTranscriptionSession implements LiveTranscriptionSession {
  private ready = false;
  private closed = false;
  private stopping = false;
  private pendingBytes = 0;
  private commitAcks = 0;
  private readonly pendingItems = new Set<string>();
  private readonly completedItems = new Set<string>();
  private readonly partials = new Map<string, string>();
  private readonly previous = new Map<string, string | null>();
  private configured?: () => void;
  private rejected?: (error: Error) => void;
  private drained?: () => void;
  private drainRejected?: (error: Error) => void;

  constructor(private readonly socket: WebSocket, private readonly emit: (event: ProviderTranscriptionEvent) => void, private readonly finalizationMs: number) {
    socket.on('message', data => {
      try { this.receive(JSON.parse(data.toString())); }
      catch { this.fail('speech_provider_invalid_response'); }
    });
    socket.on('error', () => this.fail('speech_provider_connection_failed'));
    socket.on('close', () => { if (!this.closed) this.fail('speech_provider_disconnected'); });
  }

  configure(config: LiveTranscriptionConfiguration): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail('speech_provider_configuration_timeout'), 10_000);
      this.configured = () => { clearTimeout(timer); this.ready = true; resolve(); };
      this.rejected = error => { clearTimeout(timer); reject(error); };
      this.socket.once('open', () => {
        try { this.send(openAITranscriptionSessionUpdate(config)); }
        catch { this.fail('speech_provider_configuration_failed'); }
      });
      if (this.closed) this.rejected(transcriptionFailure(503));
    });
  }

  append(audio: Uint8Array): void {
    if (!this.ready || this.stopping || this.closed) throw transcriptionRejection('Transcription is not accepting audio.');
    if (!audio.byteLength || audio.byteLength % 2 || audio.byteLength > 65_536) throw transcriptionRejection('Expected a bounded PCM16 audio frame.');
    this.send({ type: 'input_audio_buffer.append', audio: Buffer.from(audio).toString('base64') });
    this.pendingBytes += audio.byteLength;
    if (this.pendingBytes > 48_000 * 120) throw transcriptionRejection('Commit audio at least every two minutes.');
  }

  commit(): void {
    if (!this.ready || this.closed) throw transcriptionRejection('Transcription is not configured.');
    if (!this.pendingBytes) return;
    // OpenAI requires at least 100 ms per manual commit, including a short last chunk.
    if (this.pendingBytes < 4_800) this.send({ type: 'input_audio_buffer.append', audio: Buffer.alloc(4_800 - this.pendingBytes).toString('base64') });
    this.pendingBytes = 0;
    this.commitAcks++;
    this.send({ type: 'input_audio_buffer.commit' });
  }

  async stop(): Promise<void> {
    if (this.stopping || this.closed) return;
    this.stopping = true;
    this.commit();
    if (!this.commitAcks && !this.pendingItems.size) { this.cancel(); return; }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.fail('speech_finalization_timeout'), this.finalizationMs);
      this.drained = () => { clearTimeout(timer); resolve(); };
      this.drainRejected = error => { clearTimeout(timer); reject(error); };
      this.checkDrained();
    });
    this.cancel();
  }

  cancel(): void {
    if (this.closed) return;
    this.closed = true;
    this.rejected?.(transcriptionFailure(408));
    this.drainRejected?.(transcriptionFailure(408));
    this.partials.clear();
    this.pendingItems.clear();
    this.previous.clear();
    this.completedItems.clear();
    this.socket.terminate();
  }

  private send(payload: object): void {
    if (this.socket.readyState !== WebSocket.OPEN || this.socket.bufferedAmount > 524_288) {
      this.fail('speech_audio_backpressure');
      throw transcriptionFailure(503);
    }
    this.socket.send(JSON.stringify(payload));
  }

  private receive(event: Record<string, unknown>): void {
    if (this.closed) return;
    if (event.type === 'session.updated' || event.type === 'transcription_session.updated') { this.configured?.(); return; }
    if (event.type === 'error' || event.type === 'conversation.item.input_audio_transcription.failed') {
      const error = event.error && typeof event.error === 'object' ? event.error as Record<string, unknown> : {};
      const code = typeof error.code === 'string' && /^[a-z0-9_]{1,80}$/.test(error.code) ? error.code : 'rejected';
      // VAD may commit the final buffer while our stop commit is in flight.
      // An empty commit is benign only during draining; outstanding items still must finish.
      if (code === 'input_audio_buffer_commit_empty' && this.stopping) {
        this.commitAcks = Math.max(0, this.commitAcks - 1); this.checkDrained(); return;
      }
      this.fail(`speech_provider_${code}`); return;
    }
    const id = typeof event.item_id === 'string' ? event.item_id : undefined;
    if (!id) return;
    if (this.previous.size > 4096) { this.fail('speech_session_item_limit'); return; }
    if (event.type === 'input_audio_buffer.committed') {
      const previousItemId = typeof event.previous_item_id === 'string' ? event.previous_item_id : null;
      this.previous.set(id, previousItemId);
      if (this.commitAcks) this.commitAcks--;
      else this.pendingBytes = 0;
      if (!this.completedItems.has(id)) this.pendingItems.add(id);
      this.emit({ type: 'transcription.committed', itemId: id, previousItemId });
    } else if (event.type === 'conversation.item.input_audio_transcription.delta' && typeof event.delta === 'string') {
      if (this.completedItems.has(id)) return;
      const text = (this.partials.get(id) ?? '') + event.delta;
      if (text.length > 262_144) { this.fail('speech_transcript_limit'); return; }
      this.partials.set(id, text);
      this.emit({ type: 'transcription.partial', itemId: id, previousItemId: this.previous.get(id), text });
    } else if (event.type === 'conversation.item.input_audio_transcription.completed' && typeof event.transcript === 'string') {
      if (this.completedItems.has(id)) return;
      this.completedItems.add(id);
      this.pendingItems.delete(id);
      this.partials.delete(id);
      const languages = Array.isArray(event.languages) ? event.languages.filter((value): value is { code: string } => value && typeof value.code === 'string').map(value => ({ code: value.code })) : undefined;
      this.emit({ type: 'transcription.final', itemId: id, previousItemId: this.previous.get(id), text: event.transcript, languages });
    }
    this.checkDrained();
  }

  private checkDrained(): void {
    if (this.stopping && !this.commitAcks && !this.pendingItems.size) this.drained?.();
  }

  private fail(code: string): void {
    if (this.closed) return;
    this.emit({ type: 'transcription.failure', code, message: 'Live transcription could not complete. Check provider access or retry.' });
    this.rejected?.(transcriptionFailure(502));
    this.drainRejected?.(transcriptionFailure(502));
    this.cancel();
  }
}
