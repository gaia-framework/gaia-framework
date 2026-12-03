import Groq, { toFile } from "groq-sdk";
import { ConfigService } from '@gaia-framework/config';
import { injectable, inject } from 'inversify';
import { SpeechToTextProvider, SpeechRecognitionOptions } from '../../../../domain/ports/speech/SpeechToTextProvider.js';
import CoreTypes from '../../../di/types.js';
import { SpeechToTextModelInfo } from '../../../../domain/models/speech/SpeechModelInfo.js';
import { TranscriptionProviderCapability, TranscriptionResult } from '../../../../domain/models/speech/Transcription.js';
import { resolveTranscriptionModel, validateTranscriptionContext } from '../../../../domain/services/media/TranscriptionPolicy.js';
import { normalizeTranscriptionFailure, parseTranscriptionResult, transcriptionFile, transcriptionSignal } from './TranscriptionHttp.js';

const GROQ_SPEECH_TO_TEXT_MODELS = [
  { id: 'groq/whisper-large-v3', providerModel: 'whisper-large-v3', displayName: 'Whisper Large v3', provider: 'groq', type: 'speech_to_text' },
] as const satisfies readonly SpeechToTextModelInfo[];

@injectable()
export default class GroqSpeechToTextProvider implements SpeechToTextProvider {
  private groq?: Groq;
  readonly id = 'groq';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {}

  private getClient(): Groq {
    this.groq ??= new Groq({ apiKey: this.configService.getString('ai.llm.providers.groq.apiKey') });
    return this.groq;
  }

  private isConfigured(): boolean {
    return !!this.configService.getOptionalString('ai.llm.providers.groq.apiKey')?.trim();
  }

  getModels(): readonly SpeechToTextModelInfo[] {
    return this.isConfigured() ? GROQ_SPEECH_TO_TEXT_MODELS : [];
  }

  getTranscriptionCapabilities(): TranscriptionProviderCapability {
    return { id: this.id, configured: this.isConfigured(), access: 'unverified', models: GROQ_SPEECH_TO_TEXT_MODELS.map(model => ({ ...model, modes: ['file'], settings: ['prompt', 'languages'], languageHintMode: 'single', formats: ['mp3', 'mp4', 'mpeg', 'mpga', 'm4a', 'wav', 'webm', 'flac', 'ogg'], maxUploadBytes: 25 * 1024 * 1024 })) };
  }

  async recognizeSpeech(
    audioBuffer: Buffer,
    model?: string,
    options: SpeechRecognitionOptions = {},
  ): Promise<string> {
    return (await this.transcribe(audioBuffer, model, options)).text;
  }

  async transcribe(audioBuffer: Buffer, model?: string, options: SpeechRecognitionOptions = {}): Promise<TranscriptionResult> {
    const capability = resolveTranscriptionModel(this.getTranscriptionCapabilities().models, model, 'whisper-large-v3');
    validateTranscriptionContext(options, capability);
    const signal = transcriptionSignal(options);
    try {
      const upload = transcriptionFile(audioBuffer, options);
      const file = await toFile(audioBuffer, upload.name, { type: upload.type });
      const transcription = await this.getClient().audio.transcriptions.create({
        file: file,
        model: capability.providerModel,
        prompt: options.prompt,
        language: options.languages?.[0],
      }, { signal, timeout: 120_000, maxRetries: 0 });

      return parseTranscriptionResult(transcription);
    } catch (error) {
      throw normalizeTranscriptionFailure(error, signal);
    }
  }

  async translate(filename: string, audioBuffer: Buffer) {
    try {
      const file = await toFile(audioBuffer, filename, { type: "audio/mpeg" });

      const translation = await this.getClient().audio.translations.create({
        file: file,
        model: "whisper-large-v3",
      });

      return translation;
    } catch (error: any) {
      throw new Error(`Error translating audio: ${error.message}`, { cause: error });
    }
  }
}
