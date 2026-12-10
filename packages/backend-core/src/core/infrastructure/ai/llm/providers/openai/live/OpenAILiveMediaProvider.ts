import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../../di/types.js';
import type { ConfigService } from '@gaia-framework/config';
import type { VoiceProvider, VoiceProviderEvent, VoiceProviderStart } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { OpenAILiveProvider } from './OpenAILiveProvider.js';
import { VoiceMediaWorkerDirectory } from '../../../../../services/voice/media/VoiceMediaWorkerDirectory.js';
import { connectVoiceMediaWorker } from '../../../../../services/voice/media/connectVoiceMediaWorker.js';

@injectable()
export class OpenAILiveMediaProvider implements VoiceProvider {
  private readonly legacy: OpenAILiveProvider;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.VoiceMediaWorkerDirectory) private readonly workers: VoiceMediaWorkerDirectory
  ) {
    this.legacy = new OpenAILiveProvider(config);
  }

  model() {
    const model = this.legacy.model();

    if (this.rollback)
      return model;

    model.appTransports = {
      supported: ['websocket', 'webrtc'],
      preferred: this.config.getOptionalString('ai.speech.live.clientTransport') === 'webrtc' ? 'webrtc' : 'websocket',
      websocketFallbackEnabled: this.config.getOptionalBoolean('ai.speech.live.websocketFallbackEnabled') ?? true
    };
    model.capabilities.alignedAssistantRecording = true;
    model.availability.configured &&= this.workers.available;

    return model;
  }

  private get rollback(): boolean {
    return this.config.getOptionalBoolean('voiceMedia.primaryWebSocketRollback') ?? false;
  }

  connect(input: VoiceProviderStart, receive: (event: VoiceProviderEvent) => void) {
    if (this.rollback)
      return this.legacy.connect(input, receive);

    return connectVoiceMediaWorker(this.workers, input, receive);
  }
}
