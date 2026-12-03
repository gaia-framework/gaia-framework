import { inject, injectable } from 'inversify';
import WebSocket from 'ws';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../di/types.js';
import type { LiveTranscriptionConfiguration, TranscriptionCapabilities, TranscriptionProviderCapability } from '../../../../domain/models/speech/Transcription.js';
import type { LiveTranscriptionProvider, LiveTranscriptionSession, ProviderTranscriptionEvent } from '../../../../domain/ports/speech/LiveTranscriptionProvider.js';
import { resolveTranscriptionModel, transcriptionRejection, validateTranscriptionContext } from '../../../../domain/services/media/TranscriptionPolicy.js';
import { SpeechRecognitionError } from '../../../../domain/errors/SpeechRecognitionError.js';
import { transcriptionFailure } from './TranscriptionHttp.js';
import { metaRecord, metaProtocolFailure, metaTranscriptionCapability, metaTranscriptionModel, metaTranscriptionSettings, MetaTranscriptReducer } from './MetaTranscriptionProtocol.js';

@injectable()
export class MetaLiveTranscriptionProvider implements LiveTranscriptionProvider {
  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}
  limits(): TranscriptionCapabilities['limits'] {
    return { sessionMs: Math.min(3_600_000, this.config.getOptionalNumber('ai.speech.transcription.live.sessionMs') ?? 900_000),
      idleMs: this.config.getOptionalNumber('ai.speech.transcription.live.idleMs') ?? 120_000,
      finalizationMs: this.config.getOptionalNumber('ai.speech.transcription.live.finalizationMs') ?? 30_000, maxFrameBytes: 65_536 };
  }
  capability(): TranscriptionProviderCapability {
    return { id: 'meta', configured: !!this.config.getOptionalBoolean('ai.speech.providers.meta.enabled') && !!this.config.getOptionalString('ai.speech.providers.meta.apiKey')?.trim(),
      access: 'unverified', models: [{ ...metaTranscriptionCapability(true), maxSessionMs: this.limits().sessionMs }] };
  }
  async connect(config: LiveTranscriptionConfiguration, signal: AbortSignal, emit: (event: ProviderTranscriptionEvent) => void): Promise<LiveTranscriptionSession> {
    const capability = this.capability();
    const model = resolveTranscriptionModel(capability.models, config.model, metaTranscriptionModel.providerModel);
    validateTranscriptionContext(config, model);
    if (config.delay !== undefined || (config.turnDetection && config.turnDetection !== 'server_vad')) throw transcriptionRejection('Meta supports automatic boundaries only; per-turn Commit and delay are unavailable.');
    if (!capability.configured || signal.aborted) throw transcriptionFailure(signal.aborted ? 408 : 503);
    const socket = new WebSocket('wss://api.meta.ai/v1/asr/realtime', { maxPayload: 1_048_576, handshakeTimeout: 10_000 });
    const session = new MetaLiveTranscriptionSession(socket, config, emit, this.limits().finalizationMs);
    const abort = () => session.cancel();
    signal.addEventListener('abort', abort, { once: true });
    socket.once('close', () => signal.removeEventListener('abort', abort));
    await session.configure(this.config.getString('ai.speech.providers.meta.apiKey'));
    if (signal.aborted) { session.cancel(); throw transcriptionFailure(408); }
    return session;
  }
}

export class MetaLiveTranscriptionSession implements LiveTranscriptionSession {
  private readonly reducer: MetaTranscriptReducer;
  private ready = false;
  private closed = false;
  private stopping = false;
  private sentBytes = 0;
  private receivedNonzeroSample = false;
  private startedAt?: number;
  private setupTimer?: ReturnType<typeof setTimeout>;
  private drainTimer?: ReturnType<typeof setTimeout>;
  private resolveReady?: () => void;
  private rejectReady?: (error: Error) => void;
  private resolveDrain?: () => void;
  private rejectDrain?: (error: Error) => void;
  private drain?: Promise<void>;
  constructor(private readonly socket: WebSocket, private readonly config: LiveTranscriptionConfiguration,
    private readonly emit: (event: ProviderTranscriptionEvent) => void, private readonly drainMs: number) {
    this.reducer = new MetaTranscriptReducer(config);
    socket.on('message', raw => { try { this.receive(JSON.parse(raw.toString())); } catch (error) { this.fail(error instanceof SpeechRecognitionError ? error : metaProtocolFailure('Malformed upstream message.')); } });
    socket.on('error', () => this.fail(transcriptionFailure(503)));
    socket.once('close', code => this.onClose(code));
  }
  configure(apiKey: string): Promise<void> {
    if (this.closed) return Promise.reject(transcriptionFailure(408));
    return new Promise((resolve, reject) => {
      this.resolveReady = resolve; this.rejectReady = reject;
      this.setupTimer = setTimeout(() => this.fail(transcriptionFailure(504)), 10_000);
      this.socket.once('open', () => {
        if (this.closed) return;
        this.socket.send(JSON.stringify({ ...metaTranscriptionSettings(this.config), audioEncoding: 'PCM_24KHZ',
          authorization: { accessToken: 'Bearer ' + apiKey }, zdrOverride: true }), error => { if (error) this.fail(transcriptionFailure(503)); });
      });
    });
  }
  append(audio: Uint8Array): void {
    if (!this.ready || this.closed || this.stopping || !audio.length || audio.length % 2 || audio.length > 65_536) throw transcriptionRejection('Invalid audio or inactive Meta transcription session.');
    this.startedAt ??= Date.now();
    const duration = (this.sentBytes + audio.length) / 48;
    if (this.socket.bufferedAmount + audio.length > 96_000 || duration - this.reducer.audioProcessedMs > 4_000
      || duration > Date.now() - this.startedAt + 2_000) throw transcriptionRejection('Meta audio cannot keep up or is arriving faster than real time.');
    this.sentBytes += audio.length;
    this.receivedNonzeroSample ||= audio.some(byte => byte !== 0);
    this.socket.send(audio, error => { if (error) this.fail(transcriptionFailure(503)); });
  }
  commit(): void { throw transcriptionRejection('Meta has no per-turn Commit. Use automatic boundaries, then Stop and finalize.'); }
  stop(): Promise<void> {
    if (this.drain) return this.drain;
    if (!this.ready || this.closed) return Promise.reject(transcriptionFailure(503));
    this.stopping = true;
    this.drain = new Promise((resolve, reject) => {
      this.resolveDrain = resolve; this.rejectDrain = reject;
      this.drainTimer = setTimeout(() => this.fail(new SpeechRecognitionError({ code: 'speech_finalization_timeout', category: 'timeout', statusCode: 504,
        retryable: false, message: 'Meta did not confirm final output before the deadline. Received text remains available.' })), this.drainMs);
      // WebSocket preserves order: this frame follows all previously accepted binary audio.
      this.socket.send(JSON.stringify({ type: 'endStream' }), error => { if (error) this.fail(transcriptionFailure(503)); });
    });
    return this.drain;
  }
  cancel(): void {
    if (this.closed) return;
    this.closed = true; this.clearTimers();
    this.rejectReady?.(transcriptionFailure(408)); this.rejectDrain?.(transcriptionFailure(408));
    this.socket.terminate();
  }
  private receive(payload: unknown): void {
    if (this.closed) return;
    const event = metaRecord(payload);
    if (!this.ready) {
      if (typeof event.sessionId !== 'string' || event.type !== undefined) throw transcriptionFailure(502);
      this.ready = true; clearTimeout(this.setupTimer); this.resolveReady?.(); return;
    }
    for (const normalized of this.reducer.receive(event)) {
      // Meta can emit hallucinated speech on all-zero PCM. This is exact digital silence,
      // not a VAD/volume heuristic: even the smallest nonzero sample disables this guard.
      this.emit('text' in normalized && !this.receivedNonzeroSample ? { ...normalized, text: '' } : normalized);
    }
  }
  private onClose(code: number): void {
    if (this.closed) return;
    if (code === 1000 && this.stopping) {
      try { this.reducer.assertComplete(); } catch { this.fail(transcriptionFailure(502)); return; }
      this.closed = true; this.clearTimers(); this.resolveDrain?.(); return;
    }
    this.fail(transcriptionFailure(code === 1013 ? 429 : code === 1008 ? 400 : 503));
  }
  private fail(error: SpeechRecognitionError): void {
    if (this.closed) return;
    this.closed = true; this.clearTimers();
    this.rejectReady?.(error); this.rejectDrain?.(error);
    this.emit({ type: 'transcription.failure', code: error.code, message: error.message });
    this.socket.terminate();
  }
  private clearTimers(): void { clearTimeout(this.setupTimer); clearTimeout(this.drainTimer); }
}
