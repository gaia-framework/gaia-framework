import { inject, injectable } from 'inversify';
import { SpeechToTextProvider } from '../../../../domain/ports/speech/SpeechToTextProvider.js';
import type { ElevenLabs } from "@elevenlabs/elevenlabs-js";
import type { SpeechToTextConvertResponse } from '@elevenlabs/elevenlabs-js/api/index.js';
import { ElevenLabsClientLoader } from '../ElevenLabsClientLoader.js';
import CoreTypes from '../../../di/types.js';
import { ConfigService } from '@gaia-framework/config';
import { SpeechToTextModelInfo } from '../../../../domain/models/speech/SpeechModelInfo.js';
import { SpeechRecognitionOptions } from '../../../../domain/ports/speech/SpeechToTextProvider.js';
import { TranscriptionProviderCapability, TranscriptionResult } from '../../../../domain/models/speech/Transcription.js';
import { resolveTranscriptionModel, validateTranscriptionContext } from '../../../../domain/services/media/TranscriptionPolicy.js';
import { normalizeTranscriptionFailure, transcriptionFile, transcriptionSignal } from './TranscriptionHttp.js';

const ELEVENLABS_SPEECH_TO_TEXT_MODELS = [
  { id: 'elevenlabs/scribe_v1', providerModel: 'scribe_v1', displayName: 'Scribe v1', provider: 'elevenlabs', type: 'speech_to_text' },
] as const satisfies readonly SpeechToTextModelInfo[];

@injectable()
export default class ElevenLabsSpeechToTextProvider implements SpeechToTextProvider {
  id: string;

  private readonly elevenlabs: ElevenLabsClientLoader;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    this.id = "elevenlabs";
    this.elevenlabs = new ElevenLabsClientLoader({
      apiKey: this.configService.getOptionalString("ai.speech.providers.elevenlabs.apiKey") ?? ''
    });
  }

  private isConfigured(): boolean {
    return !!this.configService.getOptionalString('ai.speech.providers.elevenlabs.apiKey')?.trim();
  }

  getModels(): readonly SpeechToTextModelInfo[] {
    return this.isConfigured() ? ELEVENLABS_SPEECH_TO_TEXT_MODELS : [];
  }

  getTranscriptionCapabilities(): TranscriptionProviderCapability {
    return { id: this.id, configured: this.isConfigured(), access: 'unverified', models: ELEVENLABS_SPEECH_TO_TEXT_MODELS.map(model => ({ ...model, modes: ['file'], settings: ['languages'], languageHintMode: 'single', formats: ['mp3', 'mp4', 'm4a', 'wav', 'webm', 'flac', 'ogg'], maxUploadBytes: 25 * 1024 * 1024 })) };
  }

  async recognizeSpeech(
    audioBuffer: Buffer,
    model?: string,
    options: SpeechRecognitionOptions = {},
  ): Promise<string> {
    return (await this.transcribe(audioBuffer, model, options)).text;
  }

  async transcribe(audioBuffer: Buffer, model?: string, options: SpeechRecognitionOptions = {}): Promise<TranscriptionResult> {
    const capability = resolveTranscriptionModel(this.getTranscriptionCapabilities().models, model, 'scribe_v1');
    validateTranscriptionContext(options, capability);
    const signal = transcriptionSignal(options);
    try {
      const client = await this.elevenlabs.getClient(signal);
      const transcription: SpeechToTextConvertResponse = await client.speechToText.convert({
        file: transcriptionFile(audioBuffer, options),
        modelId: 'scribe_v1',
        tagAudioEvents: true,
        languageCode: options.languages?.[0] ?? "eng",
        diarize: true,
      }, { abortSignal: signal, timeoutInSeconds: 120, maxRetries: 0 });

      if (this.isSpeechToTextChunkResponseModel(transcription)) {
        return { text: transcription.text, languages: [{ code: transcription.languageCode }] };
      }

      throw new Error("Unsupported transcription response type");
    } catch (error) {
      throw normalizeTranscriptionFailure(error, signal);
    }
  }

  isSpeechToTextChunkResponseModel(obj: any): obj is ElevenLabs.SpeechToTextChunkResponseModel {
    return (
      obj &&
      typeof obj.languageCode === "string" &&
      typeof obj.languageProbability === "number" &&
      typeof obj.text === "string"
    );
  }
}
