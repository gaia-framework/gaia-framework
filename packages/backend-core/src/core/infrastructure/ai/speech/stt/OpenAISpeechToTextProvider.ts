import fetch from 'node-fetch';
import FormData from 'form-data';
import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import CoreTypes from '../../../di/types.js';
import { SpeechToTextProvider } from '../../../../domain/ports/speech/SpeechToTextProvider.js';
import type { SpeechRecognitionOptions } from '../../../../domain/ports/speech/SpeechToTextProvider.js';
import { SpeechToTextModelInfo } from '../../../../domain/models/speech/SpeechModelInfo.js';
import { TranscriptionEvent, TranscriptionProviderCapability, TranscriptionResult } from '../../../../domain/models/speech/Transcription.js';
import { resolveTranscriptionModel, validateTranscriptionContext, transcriptionRejection } from '../../../../domain/services/media/TranscriptionPolicy.js';
import { normalizeTranscriptionFailure, parseTranscriptionResult, readTranscriptionJson, transcriptionFailure, transcriptionFile, transcriptionSignal, transcriptionSseData } from './TranscriptionHttp.js';

const OPENAI_SPEECH_TO_TEXT_MODELS = [
  { id: 'openai/gpt-transcribe', providerModel: 'gpt-transcribe', displayName: 'GPT Transcribe', provider: 'openai', type: 'speech_to_text' },
  { id: 'openai/whisper-1', providerModel: 'whisper-1', displayName: 'Whisper', provider: 'openai', type: 'speech_to_text' },
  { id: 'openai/gpt-4o-transcribe', providerModel: 'gpt-4o-transcribe', displayName: 'GPT-4o Transcribe', provider: 'openai', type: 'speech_to_text' },
  { id: 'openai/gpt-4o-mini-transcribe', providerModel: 'gpt-4o-mini-transcribe', displayName: 'GPT-4o Mini Transcribe', provider: 'openai', type: 'speech_to_text' },
  { id: 'openai/gpt-4o-mini-transcribe-2025-12-15', providerModel: 'gpt-4o-mini-transcribe-2025-12-15', displayName: 'GPT-4o Mini Transcribe (2025-12-15)', provider: 'openai', type: 'speech_to_text' },
] as const satisfies readonly SpeechToTextModelInfo[];

@injectable()
export default class OpenAISpeechToTextProvider implements SpeechToTextProvider {
  private readonly TRANSCRIPTION_API_ENDPOINT = 'https://api.openai.com/v1/audio/transcriptions';
  private readonly TRANSLATION_API_ENDPOINT = 'https://api.openai.com/v1/audio/translations';

  id: string;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    this.id = "openai";
  }

  private isConfigured(): boolean {
    return !!this.configService.getOptionalString('ai.llm.providers.openai.apiKey')?.trim();
  }

  getModels(): readonly SpeechToTextModelInfo[] {
    return this.isConfigured() ? OPENAI_SPEECH_TO_TEXT_MODELS : [];
  }

  getTranscriptionCapabilities(): TranscriptionProviderCapability {
    return {
      id: this.id, configured: this.isConfigured(), access: 'unverified',
      models: OPENAI_SPEECH_TO_TEXT_MODELS.map(model => ({
        ...model,
        modes: model.providerModel === 'whisper-1' ? ['file'] : ['file', 'file-stream'],
        settings: model.providerModel === 'gpt-transcribe' ? ['prompt', 'keywords', 'languages'] : ['prompt', 'languages'],
        languageHintMode: model.providerModel === 'gpt-transcribe' ? 'multiple' : 'single',
        formats: ['mp3', 'mp4', 'mpeg', 'mpga', 'm4a', 'wav', 'webm'], maxUploadBytes: 25 * 1024 * 1024,
      })),
    };
  }

  async recognizeSpeech(
    audioBuffer: Buffer,
    model?: string,
    options?: SpeechRecognitionOptions,
  ): Promise<string> {
    return (await this.transcribe(audioBuffer, model, options)).text;
  }

  async transcribe(audio: Buffer, model?: string, options: SpeechRecognitionOptions = {}): Promise<TranscriptionResult> {
    const signal = transcriptionSignal(options);
    try {
      return await readTranscriptionJson(await this.request(audio, model, options, false, signal));
    } catch (error) { throw normalizeTranscriptionFailure(error, signal); }
  }

  async *streamTranscription(audio: Buffer, model?: string, options: SpeechRecognitionOptions = {}): AsyncIterable<TranscriptionEvent> {
    const signal = transcriptionSignal(options);
    let completed = false;
    try {
      const response = await this.request(audio, model, options, true, signal);
      for await (const payload of transcriptionSseData(response)) {
        if (!payload || typeof payload !== 'object' || !('type' in payload)) continue;
        if (payload.type === 'transcript.text.delta' && 'delta' in payload && typeof payload.delta === 'string') {
          yield { type: 'transcript.delta', delta: payload.delta };
        } else if (payload.type === 'transcript.text.done') {
          yield { type: 'transcript.completed', result: parseTranscriptionResult(payload) };
          completed = true;
        } else if (payload.type === 'error') throw transcriptionFailure(502);
      }
      if (!completed) throw transcriptionFailure(502);
    } catch (error) { throw normalizeTranscriptionFailure(error, signal); }
  }

  private async request(audio: Buffer, model: string | undefined, options: SpeechRecognitionOptions, stream: boolean, signal: AbortSignal): Promise<Response> {
    const capability = resolveTranscriptionModel(this.getTranscriptionCapabilities().models, model, 'gpt-4o-transcribe');
    validateTranscriptionContext(options, capability);
    if (stream && !capability.modes.includes('file-stream')) throw transcriptionRejection(`${capability.id} does not support streaming.`);
    if (!audio.length || audio.length > (capability.maxUploadBytes ?? 0)) throw transcriptionRejection('Invalid audio upload size.');
    const key = this.configService.getOptionalString('ai.llm.providers.openai.apiKey')?.trim();
    if (!key) throw transcriptionFailure(503);
    const form = new globalThis.FormData();
    form.append('file', transcriptionFile(audio, options));
    form.append('model', capability.providerModel);
    if (options.prompt !== undefined) form.append('prompt', options.prompt);
    if (capability.providerModel === 'gpt-transcribe') {
      for (const language of options.languages ?? []) form.append('languages[]', language);
      for (const keyword of options.keywords ?? []) form.append('keywords[]', keyword);
    } else if (options.languages?.[0]) form.append('language', options.languages[0]);
    if (stream) form.append('stream', 'true');
    const response = await globalThis.fetch(this.TRANSCRIPTION_API_ENDPOINT, { method: 'POST', body: form, headers: { Authorization: `Bearer ${key}` }, signal });
    if (!response.ok) { await response.body?.cancel(); throw transcriptionFailure(response.status); }
    return response;
  }

  async translate(
    audioBuffer: Buffer,
    filename: string,
    model?: string
  ) {
    let modelToUse = model && OPENAI_SPEECH_TO_TEXT_MODELS.some(info => info.providerModel === model)
      ? model
      : 'gpt-4o-transcribe';

    const form = new FormData();
    form.append('model', modelToUse);
    form.append('file', audioBuffer, {
      filename: filename,
      contentType: 'audio/mpeg',
    });

    try {
      const response = await fetch(`${this.TRANSLATION_API_ENDPOINT}`, {
        method: 'POST',
        body: form as any,
        headers: {
          'Authorization': `Bearer ${this.configService.getString('ai.llm.providers.openai.apiKey')}`,
          ...form.getHeaders()
        },
      });

      if (!response.ok) {
        return `Non 200 response from translation: ${response.statusText}`;
      }

      return response.json();
    } catch (error: any) {
      throw new Error(`Error translating audio: ${error.message}`, { cause: error });
    }
  }
}
