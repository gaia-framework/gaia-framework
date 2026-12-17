import { inject, injectable } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import type { VoiceProvider, VoiceProviderEvent, VoiceProviderStart } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import CoreTypes from '../../../../../di/types.js';
import { VoiceMediaWorkerDirectory } from '../../../../../services/voice/media/VoiceMediaWorkerDirectory.js';
import { connectVoiceMediaWorker } from '../../../../../services/voice/media/connectVoiceMediaWorker.js';
import { liveVoiceModel } from '../../openai/live/LiveVoiceModel.js';
import { OPENAI_LIVE_MODEL } from '../../openai/live/OpenAILiveConfig.js';
import { AZURE_LIVE_ID, azureLiveConfig } from './AzureLiveConfig.js';

@injectable()
export class AzureLiveProvider implements VoiceProvider {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.VoiceMediaWorkerDirectory) private readonly workers: VoiceMediaWorkerDirectory
  ) {}

  model() {
    return liveVoiceModel(this.config, 'azure', !!azureLiveConfig(this.config) && this.workers.available, true);
  }

  connect(input: VoiceProviderStart, receive: (event: VoiceProviderEvent) => void) {
    if (input.model !== OPENAI_LIVE_MODEL || input.session?.modelId !== AZURE_LIVE_ID || !this.model().availability.configured)
      throw new Error('The selected Azure Live model is unavailable.');

    return connectVoiceMediaWorker(this.workers, { ...input, model: AZURE_LIVE_ID }, receive);
  }
}
