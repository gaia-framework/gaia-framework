import { OPENAI_LIVE_MODEL, type OpenAILiveModel } from './OpenAILiveConfig.js';
import type { ConfigService } from '@gaia-framework/config';
import type { VoiceProvider, VoiceProviderEvent, VoiceProviderStart } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { OpenAILiveProvider } from './OpenAILiveProvider.js';
import { VoiceMediaWorkerDirectory } from '../../../../../services/voice/media/VoiceMediaWorkerDirectory.js';
import { connectVoiceMediaWorker } from '../../../../../services/voice/media/connectVoiceMediaWorker.js';

export class OpenAILiveMediaProvider implements VoiceProvider {
  private readonly legacy: OpenAILiveProvider;

  constructor(
    private readonly config: ConfigService,
    private readonly workers: VoiceMediaWorkerDirectory,
    private readonly version: OpenAILiveModel = OPENAI_LIVE_MODEL
  ) {
    this.legacy = new OpenAILiveProvider(config);
  }

  model() {
    const model = this.legacy.model(!this.rollback, this.version);
    if (!this.rollback) model.availability.configured &&= this.workers.available;

    return model;
  }

  private get rollback(): boolean {
    return this.config.getOptionalBoolean('voiceMedia.primaryWebSocketRollback') ?? false;
  }

  connect(input: VoiceProviderStart, receive: (event: VoiceProviderEvent) => void) {
    if (input.model !== this.version)
      throw new Error('The selected Live model is unavailable.');

    if (this.rollback)
      return this.legacy.connect(input, receive);

    return connectVoiceMediaWorker(this.workers, input, receive);
  }
}
