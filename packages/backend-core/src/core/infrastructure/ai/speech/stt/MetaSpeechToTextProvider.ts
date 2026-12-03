import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../di/types.js';
import type { AudioProcessingService } from '../../../../domain/ports/services/media/AudioProcessingService.js';
import type { SpeechRecognitionOptions, SpeechToTextProvider } from '../../../../domain/ports/speech/SpeechToTextProvider.js';
import type { TranscriptionEvent, TranscriptionProviderCapability } from '../../../../domain/models/speech/Transcription.js';
import { resolveTranscriptionModel, validateTranscriptionContext, transcriptionRejection } from '../../../../domain/services/media/TranscriptionPolicy.js';
import { boundedResponseText, normalizeTranscriptionFailure, transcriptionFailure, transcriptionSignal, transcriptionSseData } from './TranscriptionHttp.js';
import { metaTranscriptionCapability, metaTranscriptionModel, metaTranscriptionSettings, MetaTranscriptReducer, parseMetaFileResult } from './MetaTranscriptionProtocol.js';

@injectable()
export class MetaSpeechToTextProvider implements SpeechToTextProvider {
  readonly id = 'meta';
  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.AudioService) private readonly audio: AudioProcessingService) {}
  private isConfigured(): boolean {
    return !!this.config.getOptionalBoolean('ai.speech.providers.meta.enabled') && !!this.config.getOptionalString('ai.speech.providers.meta.apiKey')?.trim();
  }

  getModels() { return this.isConfigured() ? [metaTranscriptionModel] : []; }
  getTranscriptionCapabilities(): TranscriptionProviderCapability {
    return { id: this.id, configured: this.isConfigured(),
      access: 'unverified', models: [metaTranscriptionCapability(false)] };
  }
  async recognizeSpeech(audio: Buffer, model?: string, options: SpeechRecognitionOptions = {}) { return (await this.transcribe(audio, model, options)).text; }
  async transcribe(audio: Buffer, model?: string, options: SpeechRecognitionOptions = {}) {
    const signal = transcriptionSignal(options);
    try {
      const response = await this.request(audio, model, options, signal, false);
      let json = ''; for await (const chunk of boundedResponseText(response)) json += chunk;
      return parseMetaFileResult(JSON.parse(json), options);
    } catch (error) { throw normalizeTranscriptionFailure(error, signal); }
  }
  async *streamTranscription(audio: Buffer, model?: string, options: SpeechRecognitionOptions = {}): AsyncIterable<TranscriptionEvent> {
    const controller = new AbortController();
    const signal = AbortSignal.any([transcriptionSignal(options), controller.signal]);
    try {
      const response = await this.request(audio, model, options, signal, true);
      const reducer = new MetaTranscriptReducer(options);
      for await (const event of transcriptionSseData(response, true)) {
        if (reducer.receive(event).some(item => item.type === 'transcription.partial' || item.type === 'transcription.final')) {
          yield { type: 'transcript.snapshot', result: reducer.result() };
        }
      }
      if (!reducer.audioProcessedMs) throw transcriptionFailure(502);
      reducer.assertComplete();
      yield { type: 'transcript.completed', result: reducer.result() };
    } catch (error) { throw normalizeTranscriptionFailure(error, signal); }
    finally { controller.abort(); }
  }
  private async request(audio: Buffer, model: string | undefined, options: SpeechRecognitionOptions, signal: AbortSignal, stream: boolean) {
    const capability = this.getTranscriptionCapabilities();
    const selected = resolveTranscriptionModel(capability.models, model, metaTranscriptionModel.providerModel);
    validateTranscriptionContext(options, selected);
    if (!capability.configured || !this.audio.toTranscriptionWav) throw transcriptionFailure(503);
    const limit = Math.min(26_214_400, this.config.getOptionalNumber('ai.speech.transcription.maxUploadBytes') ?? 26_214_400);
    if (!audio.length || audio.length > limit) throw transcriptionRejection('Audio exceeds the GAIA Meta upload limit.');
    const wav = await this.audio.toTranscriptionWav(audio, signal);
    if (wav.length + 4096 > 32_000_000) throw transcriptionRejection('Converted audio exceeds the Meta request limit.');
    const body = new FormData();
    body.set('request', new Blob([JSON.stringify({ ...metaTranscriptionSettings(options), audioEncoding: 'WAV' })], { type: 'application/json' }));
    body.set('audio', new File([new Uint8Array(wav)], 'recording.wav', { type: 'audio/wav' }));
    const response = await fetch('https://api.meta.ai/v1/asr/transcribe', { method: 'POST', body, signal,
      headers: { Authorization: 'Bearer ' + this.config.getString('ai.speech.providers.meta.apiKey'), Accept: stream ? 'text/event-stream' : 'application/json' } });
    if (!response.ok) { await response.body?.cancel(); throw transcriptionFailure(response.status); }
    if (stream && !response.headers.get('content-type')?.includes('text/event-stream')) {
      await response.body?.cancel(); throw transcriptionFailure(502);
    }
    return response;
  }
}
