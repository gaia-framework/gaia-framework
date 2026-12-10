import { inject, injectable, injectFromBase } from 'inversify';
import WebSocket from 'ws';
import { ConfigService } from '@gaia-framework/config';
import { LiveTranscriptionProvider, LiveTranscriptionSession, ProviderTranscriptionEvent } from '../../../../domain/ports/speech/LiveTranscriptionProvider.js';
import { LiveTranscriptionConfiguration, TranscriptionCapabilities, TranscriptionProviderCapability } from '../../../../domain/models/speech/Transcription.js';
import { resolveTranscriptionModel, transcriptionRejection, validateTranscriptionContext } from '../../../../domain/services/media/TranscriptionPolicy.js';
import { SpeechRecognitionError } from '../../../../domain/errors/SpeechRecognitionError.js';
import CoreTypes from '../../../di/types.js';
import { transcriptionFailure } from './TranscriptionHttp.js';
import { googleTranscriptionSettings } from './GoogleSpeechToTextProvider.js';
import { googleLiveModel, openGoogleLiveSocket } from '../../llm/providers/google/realtime/GoogleLiveSocket.js';
import { googleSpeechConnection } from '../GoogleSpeechConnection.js';
import { TranscriptionPcmResampler } from './TranscriptionPcmResampler.js';

const gemini35Live = { providerModel: 'gemini-3.5-transcribe-live', displayName: 'Gemini 3.5 Transcribe Live' };
const transcribeLive1 = { providerModel: 'gemini-transcribe-live-1', displayName: 'Gemini Transcribe Live 1' };

@injectable()
export class GoogleLiveTranscriptionProvider implements LiveTranscriptionProvider {
  readonly id: 'google' | 'vertex' = 'google';
  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}
  limits(): TranscriptionCapabilities['limits'] {
    return {
      sessionMs: Math.min(600_000, this.config.getOptionalNumber('ai.speech.transcription.live.sessionMs') ?? 900_000),
      idleMs: this.config.getOptionalNumber('ai.speech.transcription.live.idleMs') ?? 120_000,
      finalizationMs: this.config.getOptionalNumber('ai.speech.transcription.live.finalizationMs') ?? 30_000,
      maxFrameBytes: 65_536,
    };
  }
  capability(): TranscriptionProviderCapability {
    const profiles = this.id === 'google' ? [gemini35Live, transcribeLive1] : [gemini35Live];
    return { id: this.id, configured: !!googleSpeechConnection(this.config, this.id), access: 'unverified', models: profiles.map(profile => ({
      ...profile, id: `${this.id}/${profile.providerModel}`,
      modes: ['live'], settings: [...googleTranscriptionSettings], languageHintMode: 'multiple', languageHintFormat: 'bcp47', maxKeywords: 1000,
      formats: ['pcm16le-24000-mono'], liveBehavior: 'continuous', turnDetections: ['server_vad', 'manual'], maxSessionMs: this.limits().sessionMs,
    })) };
  }
  async connect(config: LiveTranscriptionConfiguration, signal: AbortSignal, emit: (event: ProviderTranscriptionEvent) => void): Promise<LiveTranscriptionSession> {
    const model = resolveTranscriptionModel(this.capability().models, config.model, gemini35Live.providerModel);
    validateTranscriptionContext(config, model);
    if (config.delay !== undefined) throw transcriptionRejection('Gemini transcription does not support delay settings.');
    if (config.turnDetection && !model.turnDetections?.includes(config.turnDetection)) throw transcriptionRejection('Unsupported turn detection.');
    const connection = googleSpeechConnection(this.config, this.id);
    if (!connection) throw transcriptionFailure(503);
    if (signal.aborted) throw transcriptionFailure(408);
    const socket = openGoogleLiveSocket(this.config, this.id, 'speech', 1_048_576);
    const session = new GoogleLiveTranscriptionSession(socket, emit, this.limits().finalizationMs);
    const abort = () => session.cancel();
    signal.addEventListener('abort', abort, { once: true });
    socket.once('close', () => signal.removeEventListener('abort', abort));
    if (signal.aborted) session.cancel();
    await session.configure({ ...config, model: model.providerModel }, googleLiveModel(model.providerModel, connection));
    return session;
  }
}

@injectable()
@injectFromBase()
export class VertexLiveTranscriptionProvider extends GoogleLiveTranscriptionProvider {
  override readonly id = 'vertex' as const;
}

export function googleLiveTranscriptionSetup(config: LiveTranscriptionConfiguration, resource = `models/${config.model}`) {
  return { setup: {
    model: resource, generationConfig: { responseModalities: ['TEXT'] },
    inputAudioTranscription: {
      ...(config.languages && { languageCodes: config.languages.map(value => Intl.getCanonicalLocales(value)[0]) }),
      ...(config.keywords?.length && { customVocabulary: config.keywords }),
      mode: config.mode === 'smart' ? 'SMART' : 'VERBATIM',
    },
    ...(config.turnDetection === 'manual' && { realtimeInputConfig: { automaticActivityDetection: { disabled: true } } }),
  } };
}

type GoogleEvent = {
  setupComplete?: object;
  voiceActivity?: { type?: string; voiceActivityType?: string };
  error?: { code?: number };
  goAway?: object;
  serverContent?: {
    interimInputTranscription?: { text?: string };
    inputTranscription?: { text?: string };
    generationComplete?: boolean;
    turnComplete?: boolean;
  };
};

export class GoogleLiveTranscriptionSession implements LiveTranscriptionSession {
  private resampler = new TranscriptionPcmResampler();
  private ready = false;
  private closed = false;
  private stopping = false;
  private manual = false;
  private activeAudio = false;
  private pendingFinal = false;
  private generationComplete = false;
  private speechActive = false;
  private detectedTurns = 0;
  private finalizedTurns = 0;
  private stopInputSettled = false;
  private awaitingManualBoundary = false;
  private queuedAudio: (Uint8Array | null)[] = [];
  private queuedBytes = 0;
  private totalBytes = 0;
  private item = 1;
  private previous: string | null = null;
  private resolveReady?: () => void;
  private rejectReady?: (error: Error) => void;
  private resolveDrain?: () => void;
  private rejectDrain?: (error: Error) => void;
  private setupTimer?: ReturnType<typeof setTimeout>;
  private drainTimer?: ReturnType<typeof setTimeout>;
  private inputSettleTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly socket: WebSocket, private readonly emit: (event: ProviderTranscriptionEvent) => void, private readonly drainMs: number) {
    socket.on('message', raw => {
      try { this.receive(JSON.parse(raw.toString()) as GoogleEvent); } catch { this.fail(transcriptionFailure(502)); }
    });
    socket.on('error', () => this.fail(transcriptionFailure(503)));
    socket.on('close', () => { if (!this.closed) this.fail(transcriptionFailure(503)); });
  }

  configure(config: LiveTranscriptionConfiguration, resource?: string): Promise<void> {
    if (this.closed) return Promise.reject(transcriptionFailure(408));
    this.manual = config.turnDetection === 'manual';
    return new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
      this.setupTimer = setTimeout(() => this.fail(transcriptionFailure(504)), 10_000);
      this.socket.once('open', () => {
        try {
          this.send(googleLiveTranscriptionSetup(config, resource));
        } catch {
          this.fail(transcriptionFailure(503));
        }
      });
    });
  }

  append(audio: Uint8Array): void {
    if (!this.ready || this.stopping || this.closed) throw transcriptionRejection('Transcription is not accepting audio.');
    if (!audio.byteLength || audio.byteLength % 2 || audio.byteLength > 65_536) throw transcriptionRejection('Invalid PCM16 audio frame.');
    this.totalBytes += audio.byteLength;
    if (this.totalBytes > 600 * 48000) throw transcriptionRejection('Google transcription audio exceeds ten minutes.');
    if (this.awaitingManualBoundary) {
      if (this.queuedBytes + audio.byteLength > 524288) throw transcriptionRejection('Google transcription pending-turn audio queue is full.');
      this.queuedAudio.push(new Uint8Array(audio)); this.queuedBytes += audio.byteLength;
      return;
    }
    this.appendUpstream(audio);
  }

  private appendUpstream(audio: Uint8Array): void {
    if (!this.activeAudio && this.manual) this.send({ realtimeInput: { activityStart: {} } });
    this.activeAudio = true;
    // Continuous PCM includes quiet microphone frames. Only speech events reopen an
    // automatic turn; inputTranscription already finalized the preceding speech.
    if (this.manual || !this.finalizedTurns) {
      this.pendingFinal = true;
      this.generationComplete = false;
    }
    this.sendPcm(this.resampler.append(audio));
  }

  commit(): void {
    if (!this.ready || this.closed || this.stopping) throw transcriptionRejection('Transcription is not accepting commits.');
    if (this.awaitingManualBoundary) {
      if (this.queuedAudio.length && this.queuedAudio.at(-1) !== null) this.queuedAudio.push(null);
      return;
    }
    this.endAudio();
  }

  private endAudio(): void {
    if (!this.activeAudio) return;
    this.sendPcm(this.resampler.flush());
    this.resampler = new TranscriptionPcmResampler();
    this.activeAudio = false;
    if (this.manual) this.awaitingManualBoundary = true;
    this.send({ realtimeInput: this.manual ? { activityEnd: {} } : { audioStreamEnd: true } });
  }

  async stop(): Promise<void> {
    if (this.closed || this.stopping) throw transcriptionRejection('Transcription session already stopped.');
    this.stopping = true;
    const drain = new Promise<void>((resolve, reject) => {
      this.resolveDrain = resolve;
      this.rejectDrain = reject;
      this.drainTimer = setTimeout(() => this.fail(new SpeechRecognitionError({ code: 'speech_finalization_timeout', category: 'timeout', message: 'Google transcription did not confirm final output before the deadline.', statusCode: 504, retryable: true })), this.drainMs);
    });
    try {
      this.endAudio();
      // Give already-sent audio's in-flight VAD/transcript events a receive window.
      // This never finalizes a missing transcript: checkDrain still requires finals.
      this.inputSettleTimer = setTimeout(() => {
        this.stopInputSettled = true;
        this.checkDrain();
      }, this.manual ? 0 : Math.min(2000, this.drainMs / 2));
      if (!this.totalBytes) this.finish();
      else this.checkDrain();
    } catch { this.fail(transcriptionFailure(503)); }
    return drain;
  }

  cancel(): void {
    if (this.closed) return;
    this.rejectReady?.(transcriptionFailure(408));
    this.rejectDrain?.(transcriptionFailure(408));
    this.cleanup();
  }

  private receive(event: GoogleEvent): void {
    if (this.closed) return;
    if (event.error) { this.fail(transcriptionFailure(event.error.code ?? 503)); return; }
    if (event.goAway) { this.fail(transcriptionFailure(503)); return; }
    if (event.setupComplete) {
      this.ready = true;
      clearTimeout(this.setupTimer);
      this.resolveReady?.();
    }
    this.receiveVoiceActivity(event.voiceActivity);
    const content = event.serverContent;
    if (!content) { this.checkDrain(); return; }
    const partial = content.interimInputTranscription?.text;
    if (partial !== undefined) this.transcript(partial, false);
    const final = content.inputTranscription?.text;
    if (final !== undefined) this.transcript(final, true);
    if (content.generationComplete) this.generationComplete = true;
    this.advanceManualTurn();
    this.checkDrain();
  }

  private transcript(text: string, final: boolean): void {
    if (typeof text !== 'string' || text.length > 262144) throw transcriptionFailure(502);
    const itemId = `google-${this.item}`;
    if (!final) {
      this.pendingFinal = true;
      this.emit({ type: 'transcription.partial', itemId, previousItemId: this.previous, text }); return;
    }
    this.emit({ type: 'transcription.committed', itemId, previousItemId: this.previous });
    this.emit({ type: 'transcription.final', itemId, previousItemId: this.previous, text });
    this.previous = itemId;
    this.item++;
    this.finalizedTurns++;
    this.pendingFinal = false;
  }

  private receiveVoiceActivity(activity: GoogleEvent['voiceActivity']): void {
    if (this.manual) return;
    // Raw Bidi frames use type; SDK-normalized frames use voiceActivityType.
    const type = activity?.type ?? activity?.voiceActivityType;
    if (type === 'ACTIVITY_START') {
      if (!this.speechActive) this.detectedTurns++;
      this.speechActive = true;
      this.pendingFinal = this.finalizedTurns < this.detectedTurns;
    } else if (type === 'ACTIVITY_END') this.speechActive = false;
  }

  private checkDrain(): void {
    const confirmed = this.manual ? this.generationComplete : this.finalizedTurns > 0 && this.finalizedTurns >= this.detectedTurns && !this.speechActive;
    if (this.stopping && this.stopInputSettled && !this.pendingFinal && !this.queuedAudio.length && confirmed) this.finish();
  }
  private advanceManualTurn(): void {
    if (!this.awaitingManualBoundary || this.pendingFinal || !this.generationComplete) return;
    this.awaitingManualBoundary = false;
    // Starting another manual activity before finalization can interrupt the preceding turn.
    while (this.queuedAudio.length && !this.awaitingManualBoundary) {
      const audio = this.queuedAudio.shift();
      if (audio) { this.queuedBytes -= audio.byteLength; this.appendUpstream(audio); }
      else this.endAudio();
    }
    if (this.stopping && !this.awaitingManualBoundary) this.endAudio();
  }
  private finish(): void { this.resolveDrain?.(); this.cleanup(); }
  private sendPcm(audio: Uint8Array): void {
    if (audio.byteLength) this.send({ realtimeInput: { audio: { data: Buffer.from(audio).toString('base64'), mimeType: 'audio/pcm;rate=16000' } } });
  }
  private send(message: object): void {
    if (this.closed || this.socket.readyState !== WebSocket.OPEN || this.socket.bufferedAmount > 524288) {
      this.fail(transcriptionFailure(503));
      throw transcriptionFailure(503);
    }
    this.socket.send(JSON.stringify(message));
  }
  private fail(error: SpeechRecognitionError): void {
    if (this.closed) return;
    this.rejectReady?.(error);
    this.rejectDrain?.(error);
    this.cleanup();
    this.emit({ type: 'transcription.failure', code: error.code, message: error.message });
  }
  private cleanup(): void {
    this.closed = true;
    clearTimeout(this.setupTimer);
    clearTimeout(this.drainTimer);
    clearTimeout(this.inputSettleTimer);
    this.queuedAudio = []; this.queuedBytes = 0;
    this.socket.terminate();
  }
}
