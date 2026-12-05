import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../di/types.js';
import type { SpeechRecognitionOptions, SpeechToTextProvider } from '../../../../domain/ports/speech/SpeechToTextProvider.js';
import type { SpeechToTextModelInfo } from '../../../../domain/models/speech/SpeechModelInfo.js';
import type { TranscriptionModelCapability, TranscriptionProviderCapability } from '../../../../domain/models/speech/Transcription.js';
import { resolveTranscriptionModel, validateTranscriptionContext, transcriptionRejection } from '../../../../domain/services/media/TranscriptionPolicy.js';
import { normalizeTranscriptionFailure, readTranscriptionJson, transcriptionFailure, transcriptionFile, transcriptionSignal } from './TranscriptionHttp.js';

const maxUploadBytes = 25 * 1024 * 1024;
const model: TranscriptionModelCapability & SpeechToTextModelInfo = {
  id: 'togetherai/openai/whisper-large-v3', providerModel: 'openai/whisper-large-v3',
  displayName: 'Whisper Large v3', provider: 'togetherai', type: 'speech_to_text',
  modes: ['file'], settings: ['languages', 'prompt'], languageHintMode: 'single',
  formats: ['wav', 'mp3', 'm4a', 'mp4', 'webm', 'ogg', 'flac'],
  maxUploadBytes,
};

@injectable()
export class TogetherSpeechToTextProvider implements SpeechToTextProvider {
  readonly id = 'togetherai';

  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  private get key() {
    return this.config.getOptionalBoolean('ai.speech.providers.togetherai.enabled')
      ? this.config.getOptionalString('ai.speech.providers.togetherai.apiKey')?.trim() : undefined;
  }

  getModels() {
    return this.key ? [model] : [];
  }

  getTranscriptionCapabilities(): TranscriptionProviderCapability {
    return { id: this.id, configured: Boolean(this.key), access: 'unverified', models: [model] };
  }

  async recognizeSpeech(audio: Buffer, selected?: string, options?: SpeechRecognitionOptions) {
    return (await this.transcribe(audio, selected, options)).text;
  }

  async transcribe(audio: Buffer, selected?: string, options: SpeechRecognitionOptions = {}) {
    const key = this.key;
    if (!key) throw transcriptionFailure(503);

    const capability = resolveTranscriptionModel([model], selected, model.providerModel);
    validateTranscriptionContext(options, capability);
    if (!audio.length || audio.length > maxUploadBytes) {
      throw transcriptionRejection('Audio exceeds the Together AI upload limit or is empty.');
    }

    const body = new FormData();
    body.set('file', transcriptionFile(audio, options));
    body.set('model', capability.providerModel);
    if (options.prompt) body.set('prompt', options.prompt);
    if (options.languages?.[0]) body.set('language', options.languages[0]);

    const signal = transcriptionSignal(options);

    try {
      const response = await fetch('https://api.together.ai/v1/audio/transcriptions', {
        method: 'POST', headers: { Authorization: 'Bearer ' + key }, body, signal, redirect: 'error',
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw transcriptionFailure(response.status);
      }

      return await readTranscriptionJson(response);
    } catch (error) {
      throw normalizeTranscriptionFailure(error, signal);
    }
  }
}
