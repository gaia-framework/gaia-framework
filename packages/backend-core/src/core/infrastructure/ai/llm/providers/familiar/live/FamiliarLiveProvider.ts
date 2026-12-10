import { inject, injectable } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import type { VoiceModel } from '../../../../../../domain/models/voice/VoiceSession.js';
import type { VoiceProvider, VoiceProviderEvent, VoiceProviderStart } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import CoreTypes from '../../../../../di/types.js';
import { VoiceMediaWorkerDirectory } from '../../../../../services/voice/media/VoiceMediaWorkerDirectory.js';
import { connectVoiceMediaWorker } from '../../../../../services/voice/media/connectVoiceMediaWorker.js';
import { familiarLiveEnabled, FAMILIAR_LIVE_MODEL, FAMILIAR_LIVE_VOICES } from './FamiliarLiveConfig.js';

@injectable()
export class FamiliarLiveProvider implements VoiceProvider {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.VoiceMediaWorkerDirectory) private readonly workers: VoiceMediaWorkerDirectory,
  ) {}

  model(): VoiceModel {
    return {
      id: `familiar:${FAMILIAR_LIVE_MODEL}`,
      provider: 'familiar',
      providerModel: FAMILIAR_LIVE_MODEL,
      displayName: 'Familiar-1',
      runtime: 'live',
      protocolVersion: 1,
      websocketRoute: '/live',
      defaultVoice: 'leo',
      voices: FAMILIAR_LIVE_VOICES.map(id => ({ id, displayName: id[0].toUpperCase() + id.slice(1) })),
      audio: { encoding: 'pcm16le', sampleRate: 24_000, channels: 1 },
      appTransports: {
        supported: ['websocket', 'webrtc'],
        preferred: this.config.getOptionalString('ai.speech.live.clientTransport') === 'webrtc' ? 'webrtc' : 'websocket',
        websocketFallbackEnabled: this.config.getOptionalBoolean('ai.speech.live.websocketFallbackEnabled') ?? true,
      },
      capabilities: {
        continuousAudio: true,
        delegatedWork: false,
        textContext: false,
        assistantRecording: false,
        fullCallRecording: false,
      },
      availability: {
        configured: familiarLiveEnabled(this.config) && this.workers.available
          && !!this.config.getOptionalString('ai.speech.live.familiar.apiKey')?.trim(),
        access: 'unverified',
      },
    };
  }

  connect(input: VoiceProviderStart, receive: (event: VoiceProviderEvent) => void) {
    if (input.model !== FAMILIAR_LIVE_MODEL || !this.model().availability.configured)
      throw new Error('The selected Familiar model is unavailable.');

    return connectVoiceMediaWorker(this.workers, input, receive);
  }
}
