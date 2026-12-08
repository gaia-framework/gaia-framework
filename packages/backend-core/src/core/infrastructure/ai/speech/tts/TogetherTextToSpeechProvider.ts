import { requestSpeechWav } from './requestSpeechWav.js';
import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../di/types.js';
import type { TextToSpeechProvider } from '../../../../domain/ports/speech/TextToSpeechProvider.js';
import type { TextToSpeechModelInfo } from '../../../../domain/models/speech/SpeechModelInfo.js';
import type { SpeechSynthesisOptions } from '../../../../domain/models/speech/SpeechSynthesis.js';
import { createAIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';

const model: TextToSpeechModelInfo = {
  id: 'togetherai/hexgrad/Kokoro-82M', providerModel: 'hexgrad/Kokoro-82M',
  displayName: 'Kokoro', provider: 'togetherai', type: 'text_to_speech',
};
const voices = [
  { name: 'af_heart', gender: 'female', language: 'en-US' },
  { name: 'am_michael', gender: 'male', language: 'en-US' },
];

@injectable()
export class TogetherTextToSpeechProvider implements TextToSpeechProvider {
  readonly id = 'togetherai';

  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  private get key() {
    return this.config.getOptionalBoolean('ai.speech.providers.togetherai.enabled')
      ? this.config.getOptionalString('ai.speech.providers.togetherai.apiKey')?.trim() : undefined;
  }

  getModels() {
    return this.key ? [model] : [];
  }

  async listVoices() {
    return { name: this.id, voices: this.key ? voices : [] };
  }

  async synthesizeSpeech(text: string, voice?: string, selected?: string, instructions?: string, options?: SpeechSynthesisOptions) {
    return (await this.synthesizeSpeechResult(text, voice, selected, instructions, options)).audio;
  }

  async synthesizeSpeechResult(
    text: string, voice = voices[0].name, selected = model.providerModel,
    instructions?: string, options?: SpeechSynthesisOptions,
  ) {
    const key = this.key;
    if (!key) throw createAIExecutionFailure('provider_unavailable');
    if (![model.id, model.providerModel].includes(selected) || !voices.some(info => info.name === voice)
      || instructions?.trim() || !text.trim()) throw createAIExecutionFailure('provider_request_rejected');

    return requestSpeechWav('https://api.together.ai/v1/audio/speech', key, model.providerModel, text, voice, options?.abortSignal);
  }
}
