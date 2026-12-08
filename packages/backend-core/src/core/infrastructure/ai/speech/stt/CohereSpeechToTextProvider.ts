import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import { z } from 'zod';
import type { TranscriptionProviderCapability, TranscriptionResult } from '../../../../domain/models/speech/Transcription.js';
import type { AudioProcessingService } from '../../../../domain/ports/services/media/AudioProcessingService.js';
import type { SpeechRecognitionOptions, SpeechToTextProvider } from '../../../../domain/ports/speech/SpeechToTextProvider.js';
import { resolveTranscriptionModel, transcriptionRejection, validateTranscriptionContext } from '../../../../domain/services/media/TranscriptionPolicy.js';
import CoreTypes from '../../../di/types.js';
import { boundedResponseText, normalizeTranscriptionFailure, transcriptionFailure, transcriptionFile, transcriptionSignal } from './TranscriptionHttp.js';

const models = [
  { providerModel: 'cohere-transcribe-2.0', displayName: 'Transcribe 2' },
  { providerModel: 'cohere-transcribe-2.0-nano', displayName: 'Transcribe 2 Nano' },
].map(model => ({ ...model, id: `cohere/${model.providerModel}`, provider: 'cohere', type: 'speech_to_text' as const }));

const nativeFormats = ['flac', 'mp3', 'mpeg', 'mpga', 'ogg', 'wav'];
const convertedFormats = ['webm', 'mp4', 'm4a'];
const maxUploadBytes = 25_000_000;
const languages = {
  en: 'English', fr: 'French', de: 'German', it: 'Italian', es: 'Spanish', pt: 'Portuguese',
  el: 'Greek', nl: 'Dutch', pl: 'Polish', zh: 'Chinese (Mandarin)', ja: 'Japanese',
  ko: 'Korean', vi: 'Vietnamese', ar: 'Arabic',
};

const transcriptSchema = z.object({
  text: z.string(),
  words: z.array(z.object({
    word: z.string(),
    start: z.number().nonnegative(),
    end: z.number().nonnegative(),
  }).refine(word => word.end >= word.start)).optional(),
});

async function readTranscript(response: Response, timestamps: boolean): Promise<TranscriptionResult> {
  let json = '';
  for await (const chunk of boundedResponseText(response)) json += chunk;

  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw transcriptionFailure(502);
  }

  const parsed = transcriptSchema.safeParse(value);
  if (!parsed.success) throw transcriptionFailure(502);

  const { text, words } = parsed.data;
  if (!timestamps) return { text };
  if (text.trim() && !words?.length) throw transcriptionFailure(502);

  return { text, words: (words ?? []).map(word => ({
    text: word.word, startSeconds: word.start, endSeconds: word.end,
  })) };
}

@injectable()
export class CohereSpeechToTextProvider implements SpeechToTextProvider {
  readonly id = 'cohere';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.AudioService) private readonly audio: Pick<AudioProcessingService, 'toTranscriptionWav'>,
  ) {}

  private apiKey(): string | undefined {
    if (!this.config.getOptionalBoolean('ai.speech.providers.cohere.enabled')) return undefined;
    return this.config.getOptionalString('ai.speech.providers.cohere.apiKey')?.trim();
  }

  getModels() {
    return this.apiKey() ? models : [];
  }

  getTranscriptionCapabilities(): TranscriptionProviderCapability {
    return {
      id: this.id,
      access: 'unverified',
      configured: !!this.apiKey(),
      models: models.map(model => ({
        ...model, modes: ['file'], settings: ['mode', 'languages', 'timestamps'],
        languageHintMode: 'single', timestampGranularity: 'word', annotationsWithSmart: true,
        supportedLanguages: Object.entries(languages).map(([code, name]) => ({ code, name })),
        formats: [...nativeFormats, ...convertedFormats], maxUploadBytes,
      })),
    };
  }

  private async prepareFile(buffer: Buffer, options: SpeechRecognitionOptions, signal: AbortSignal): Promise<File> {
    const limit = Math.min(maxUploadBytes, this.config.getOptionalNumber('ai.speech.transcription.maxUploadBytes') ?? maxUploadBytes);
    if (!buffer.length || buffer.length > limit) throw transcriptionRejection('Invalid Cohere audio upload size.');

    const name = options.fileName?.split(/[\\/]/).pop() || 'audio.mp3';
    const extension = name.split('.').pop()?.toLowerCase() ?? '';
    if (nativeFormats.includes(extension)) return transcriptionFile(buffer, { ...options, fileName: 'audio.' + extension });
    if (!convertedFormats.includes(extension)) throw transcriptionRejection('Unsupported Cohere audio format.');
    if (!this.audio.toTranscriptionWav) throw transcriptionFailure(503);

    const wav = await this.audio.toTranscriptionWav(buffer, signal);
    if (wav.length > limit) throw transcriptionRejection('Converted WAV exceeds the upload limit. Try FLAC or a shorter recording.');

    return new File([new Uint8Array(wav)], 'recording.wav', { type: 'audio/wav' });
  }

  async recognizeSpeech(buffer: Buffer, model?: string, options: SpeechRecognitionOptions = {}): Promise<string> {
    return (await this.transcribe(buffer, model, options)).text;
  }

  async transcribe(buffer: Buffer, model?: string, options: SpeechRecognitionOptions = {}): Promise<TranscriptionResult> {
    const selected = resolveTranscriptionModel(this.getTranscriptionCapabilities().models, model, models[0].providerModel);
    validateTranscriptionContext(options, selected);
    const key = this.apiKey();
    if (!key) throw transcriptionFailure(503);

    const signal = transcriptionSignal(options);
    try {
      signal.throwIfAborted();
      const form = new FormData();
      form.set('model', selected.providerModel);
      form.set('language', options.languages?.[0] ?? 'auto');
      form.set('transcript_mode', options.mode === 'smart' ? 'clean' : 'verbatim');
      if (options.timestamps) {
        form.set('response_format', 'verbose_json');
        form.set('timestamp_granularities[]', 'word');
      }

      // Cohere reads settings before it begins consuming the file part.
      form.set('file', await this.prepareFile(buffer, options, signal));
      const response = await fetch('https://api.cohere.com/v2/audio/transcriptions', {
        method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, signal, redirect: 'error',
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw transcriptionFailure(response.status === 498 ? 401 : response.status);
      }

      return await readTranscript(response, !!options.timestamps);
    } catch (error) {
      throw normalizeTranscriptionFailure(error, signal);
    }
  }
}
