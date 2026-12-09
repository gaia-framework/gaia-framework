import { trimTrailingSlashes } from '../../../../../shared/utils/trimSlashes.js';
import { EMPERO_API_URL } from '../../llm/providers/empero/EmperoCatalog.js';
import { requestSpeechWav } from './requestSpeechWav.js';
import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../di/types.js';
import { SingleModelTextToSpeechProvider } from './SingleModelTextToSpeechProvider.js';
import type { TextToSpeechModelInfo } from '../../../../domain/models/speech/SpeechModelInfo.js';
import type { SpeechSynthesisOptions } from '../../../../domain/models/speech/SpeechSynthesis.js';
import { SpeechSynthesisError } from '../../../../domain/errors/SpeechSynthesisError.js';

const model: TextToSpeechModelInfo = {
  id: 'empero/pivo-v1', providerModel: 'empero/pivo-v1',
  displayName: 'PiVo v1', provider: 'empero', type: 'text_to_speech',
};
const voices = [
  { name: 'Pi', gender: 'unspecified', language: 'en' },
  { name: 'Vo', gender: 'unspecified', language: 'en' },
];

@injectable()
export class EmperoTextToSpeechProvider extends SingleModelTextToSpeechProvider {
  readonly id = 'empero';

  protected readonly model = model;
  protected readonly voices = voices;

  constructor(@inject(CoreTypes.ConfigService) config: ConfigService) {
    super(config);
  }

  async synthesizeSpeechResult(
    text: string, voice = voices[0].name, selected = model.providerModel,
    instructions?: string, options?: SpeechSynthesisOptions,
  ) {
    const key = this.key;
    if (!key) throw new SpeechSynthesisError('configuration');
    if (selected !== model.id || !voices.some(info => info.name === voice)
      || instructions?.trim() || !text.trim() || Array.from(text).length > 2000) {
      throw new SpeechSynthesisError('validation');
    }

    const baseURL = trimTrailingSlashes(this.config.getOptionalString('ai.speech.providers.empero.apiUrl') || EMPERO_API_URL);
    return requestSpeechWav(baseURL + '/audio/speech', key, model.providerModel, text, voice, options?.abortSignal);
  }
}
