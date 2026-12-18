import { inject, injectable } from 'inversify';
import OpenAI from 'openai';
import CoreTypes from '../../../../../di/types.js';
import type { ConfigService } from '@gaia-framework/config';
import type { VoiceProvider, VoiceProviderEvent, VoiceProviderStart } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { OpenAILiveConnection } from './OpenAILiveConnection.js';
import { liveVoiceModel } from './LiveVoiceModel.js';
import { OPENAI_LIVE_MODEL, OPENAI_LIVE_VIDEO_MODEL, type OpenAILiveModel } from './OpenAILiveConfig.js';
import type { VoiceModel } from '../../../../../../domain/models/voice/VoiceSession.js';

@injectable()
export class OpenAILiveProvider implements VoiceProvider {
  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  model(managed = false, version: OpenAILiveModel = OPENAI_LIVE_MODEL): VoiceModel {
    const configured = !!this.config.getOptionalBoolean('ai.speech.live.enabled')
      && !!this.config.getOptionalString('ai.llm.providers.openai.apiKey')?.trim();
    return liveVoiceModel(this.config, 'openai', configured, managed, version);
  }

  connect(input: VoiceProviderStart, receive: (event: VoiceProviderEvent) => void) {
    if (input.model !== OPENAI_LIVE_MODEL && input.model !== OPENAI_LIVE_VIDEO_MODEL)
      throw new Error('The selected Live model is unavailable.');

    return new OpenAILiveConnection(
      new OpenAI({
        apiKey: this.config.getString('ai.llm.providers.openai.apiKey'),
        maxRetries: 0
      }),
      input,
      receive
    );
  }
}
