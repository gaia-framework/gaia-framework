import { AudioTranscriptionConfigMode, type GenerateContentResponse } from '@google/genai';
import { createGoogleGenAiClient } from '../../google/GoogleGenAiConnection.js';
import { googleSpeechConnection } from '../GoogleSpeechConnection.js';
import { randomUUID } from 'node:crypto';
import { inject, injectable, injectFromBase } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { SpeechRecognitionOptions, SpeechToTextProvider } from '../../../../domain/ports/speech/SpeechToTextProvider.js';
import { TranscriptionProviderCapability, TranscriptionResult } from '../../../../domain/models/speech/Transcription.js';
import { resolveTranscriptionModel, validateTranscriptionContext, transcriptionRejection } from '../../../../domain/services/media/TranscriptionPolicy.js';
import CoreTypes from '../../../di/types.js';
import { normalizeTranscriptionFailure, transcriptionFailure, transcriptionFile, transcriptionSignal } from './TranscriptionHttp.js';

export const googleTranscriptionSettings = ['keywords', 'languages', 'mode'] as const;

const gemini35 = { providerModel: 'gemini-3.5-transcribe', displayName: 'Gemini 3.5 Transcribe' };
const transcribe1 = { providerModel: 'gemini-transcribe-1', displayName: 'Gemini Transcribe 1' };

@injectable()
export class GoogleSpeechToTextProvider implements SpeechToTextProvider {
  readonly id: 'google' | 'vertex' = 'google';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
  ) {}

  private get models() {
    const profiles = this.id === 'google' ? [gemini35, transcribe1] : [gemini35];
    return profiles.map(profile => ({
      ...profile,
      provider: this.id,
      id: `${this.id}/${profile.providerModel}`,
      type: 'speech_to_text' as const,
    }));
  }

  private isConfigured(): boolean {
    return !!googleSpeechConnection(this.config, this.id);
  }

  getModels() {
    return this.isConfigured() ? this.models : [];
  }

  getTranscriptionCapabilities(): TranscriptionProviderCapability {
    return { id: this.id, configured: this.isConfigured(), access: 'unverified', models: this.models.map(model => ({
      ...model, modes: ['file'], settings: [...googleTranscriptionSettings, 'diarization', 'timestamps'],
      languageHintMode: 'multiple', languageHintFormat: 'bcp47', maxKeywords: 1000,
      diarizationRequiresTimestamps: true,
      annotationExcludesKeywords: true, timestampGranularity: 'word',
      formats: ['wav', 'mp3', 'aiff', 'aac', 'ogg', 'flac', 'mpeg', 'm4a', 'opus', 'webm'],
      maxUploadBytes: 26_214_400,
      maxAudioSeconds: model.providerModel === transcribe1.providerModel ? 8 * 3600 : 3600,
      maxAnnotatedAudioSeconds: model.providerModel === transcribe1.providerModel ? 900 : 1800,
    })) };
  }

  async recognizeSpeech(audio: Buffer, modelId?: string, options: SpeechRecognitionOptions = {}): Promise<string> {
    return (await this.transcribe(audio, modelId, options)).text;
  }

  async transcribe(audio: Buffer, modelId?: string, options: SpeechRecognitionOptions = {}): Promise<TranscriptionResult> {
    const selected = resolveTranscriptionModel(this.getTranscriptionCapabilities().models, modelId, gemini35.providerModel);
    validateTranscriptionContext(options, selected);
    if (!audio.length || audio.length > Math.min(26_214_400, this.config.getOptionalNumber('ai.speech.transcription.maxUploadBytes') ?? 26_214_400)) throw transcriptionRejection('Audio exceeds the Google upload limit or is empty.');
    const connection = googleSpeechConnection(this.config, this.id);
    if (!connection) throw transcriptionFailure(503);
    const file = transcriptionFile(audio, options);
    if (!/^audio\/(wav|x-wav|mpeg|mp3|aiff|aac|ogg|flac|m4a|mp4|opus|webm)$/.test(file.type)) throw transcriptionRejection('Unsupported Google transcription audio type.');
    const mimeType = file.type.replace('audio/x-wav', 'audio/wav').replace('audio/mp4', 'audio/m4a');
    const signal = transcriptionSignal(options);
    // Configure the HTTP version on the client; per-upload options can duplicate it in the URL.
    const client = createGoogleGenAiClient(connection, { httpOptions: { apiVersion: connection.kind === 'vertex' ? 'v1' : 'v1beta', timeout: 120_000 } });
    if (connection.kind === 'vertex') {
      try {
        signal.throwIfAborted();

        const response = await client.models.generateContent({
          model: selected.providerModel,
          contents: [{ role: 'user', parts: [{ inlineData: { data: audio.toString('base64'), mimeType } }] }],
          config: {
            abortSignal: signal,
            audioTranscriptionConfig: {
              mode: options.mode === 'smart' ? AudioTranscriptionConfigMode.SMART : AudioTranscriptionConfigMode.VERBATIM,
              languageCodes: options.languages?.map(value => Intl.getCanonicalLocales(value)[0]),
              customVocabulary: options.keywords,
              wordTimestamp: options.timestamps,
              diarization: options.diarization,
            },
          },
        });

        return requireRequestedAnnotations(parseVertexTranscription(response), options);
      } catch (error) {
        throw normalizeTranscriptionFailure(error, signal);
      }
    }
    const name = `files/gaia-${randomUUID().replaceAll('-', '')}`;
    if (signal.aborted) throw normalizeTranscriptionFailure(signal.reason, signal);
    try {
      signal.throwIfAborted();
      const uploaded = await client.files.upload({ file, config: { name, mimeType, displayName: file.name, abortSignal: signal } });
      if (!uploaded.uri) throw transcriptionFailure(502);
      const response = await client.interactions.create({
        model: selected.providerModel, store: false,
        input: [{ type: 'audio', uri: uploaded.uri, mime_type: mimeType }],
        generation_config: { transcription_config: googleFileTranscriptionConfig(options) },
      }, { signal, timeout: 120_000, maxRetries: 0 });
      if (response.model && response.model !== selected.providerModel) throw transcriptionFailure(502);
      return requireRequestedAnnotations(parseGoogleTranscription(response), options);
    } catch (error) {
      throw normalizeTranscriptionFailure(error, signal);
    } finally {
      // A known request-owned name also permits cleanup after an ambiguous upload cancellation.
      await client.files.delete({ name, config: { abortSignal: AbortSignal.timeout(10_000) } }).catch(error => {
        if (error?.status !== 404) this.logger.warn('Google transcription temporary upload cleanup failed', { category: 'provider_cleanup_failure' });
      });
    }
  }
}

@injectable()
@injectFromBase()
export class VertexSpeechToTextProvider extends GoogleSpeechToTextProvider {
  override readonly id = 'vertex' as const;
}

function requireRequestedAnnotations(result: TranscriptionResult, options: SpeechRecognitionOptions): TranscriptionResult {
  if (result.text && options.timestamps && !result.words?.some(word => word.startSeconds !== undefined)) throw transcriptionFailure(502);
  if (result.text && options.diarization && !result.words?.some(word => word.speaker !== undefined)) throw transcriptionFailure(502);

  return result;
}

export function parseVertexTranscription(response: GenerateContentResponse): TranscriptionResult {
  const parts = response.candidates?.[0]?.content?.parts;
  if (!parts?.some(part => typeof part.text === 'string' || part.audioTranscription)) throw transcriptionFailure(502);

  const transcripts = parts.flatMap(part => part.audioTranscription ? [part.audioTranscription] : []);
  const text = parts.map(part => part.text ?? '').join('') || transcripts.map(entry => entry.text ?? '').join(' ');
  if (text.length > 4_194_304) throw transcriptionFailure(502);

  const words = transcripts.flatMap(entry => (entry.words ?? []).map(word => parseWord({
    text: word.word, start_offset: word.startOffset, end_offset: word.endOffset, speaker: entry.speakerLabel,
  })));

  return { text, ...(words.length && { words }) };
}

export function googleFileTranscriptionConfig(options: SpeechRecognitionOptions) {
  return {
    ...(options.languages && { language_codes: options.languages.map(value => Intl.getCanonicalLocales(value)[0]) }),
    ...(options.keywords?.length && { custom_vocabulary: options.keywords }),
    mode: options.mode === 'smart' ? { type: 'smart' as const } : {
      type: 'verbatim' as const,
      ...(options.diarization && { diarization_mode: 'speaker' }),
      ...(options.timestamps && { timestamp_granularities: ['word'] }),
    },
  };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

export function parseGoogleTranscription(value: unknown): TranscriptionResult {
  const response = record(value);
  if (response.status !== 'completed') throw transcriptionFailure(502);
  const steps = Array.isArray(response.steps) ? response.steps : [];
  const contents = steps.flatMap(step => Array.isArray(record(step).content) ? record(step).content as unknown[] : []).map(record);
  const text = typeof response.output_text === 'string' ? response.output_text : contents.filter(content => content.type === 'text').map(content => typeof content.text === 'string' ? content.text : '').join('');
  if (text.length > 4_194_304) throw transcriptionFailure(502);
  if (typeof response.output_text !== 'string' && !contents.some(content => content.type === 'text')) throw transcriptionFailure(502);
  const words = contents.flatMap(content => Array.isArray(content.annotations) ? content.annotations : []).map(record).filter(annotation => annotation.type === 'word_info').map(parseWord);
  return { text, ...(words.length && { words }) };
}

function parseWord(word: Record<string, unknown>): NonNullable<TranscriptionResult['words']>[number] {
  if (typeof word.text !== 'string') throw transcriptionFailure(502);
  return { text: word.text, ...(typeof word.speaker === 'string' && { speaker: word.speaker }),
    ...(word.start_offset !== undefined && { startSeconds: duration(word.start_offset) }),
    ...(word.end_offset !== undefined && { endSeconds: duration(word.end_offset) }),
  };
}

function duration(value: unknown): number {
  if (typeof value !== 'string' || !/^\d+(?:\.\d+)?s$/.test(value)) throw transcriptionFailure(502);
  return Number(value.slice(0, -1));
}
