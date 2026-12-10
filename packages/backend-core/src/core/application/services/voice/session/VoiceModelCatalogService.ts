import { inject, injectable, multiInject } from 'inversify';
import CoreTypes from '../../../../infrastructure/di/types.js';
import type { VoiceProvider } from '../../../../domain/ports/speech/VoiceProvider.js';
import type { VoiceModel } from '../../../../domain/models/voice/VoiceSession.js';
import { SpeechProviderFactory } from '../../../../domain/factories/speech/SpeechProviderFactory.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

@injectable()
export class VoiceModelCatalogService {
  constructor(
    @inject(CoreTypes.SpeechProviderFactory) private readonly legacy: SpeechProviderFactory,
    @multiInject(CoreTypes.LiveVoiceProvider) private readonly live: readonly VoiceProvider[]
  ) {}

  list(): VoiceModel[] {
    const models = this.legacy.listRealtimeProviders().flatMap(provider => provider.models.map((model): VoiceModel => ({
      id: `${provider.name}:${model.id}`,
      displayName: model.displayName,
      provider: provider.name,
      providerModel: model.id,
      runtime: 'realtime',
      protocolVersion: 0,
      websocketRoute: '/realtime',
      voices: provider.voices,
      defaultVoice: provider.defaultVoice,
      isDefault: model.id === provider.defaultModel,
      audio: { encoding: 'pcm16le', sampleRate: 24_000, channels: 1 },
      capabilities: {
        continuousAudio: false,
        delegatedWork: false,
        textContext: true,
        assistantRecording: true,
        fullCallRecording: false
      },
      availability: { configured: provider.enabled, access: 'unverified' },
    })));

    return [...models, ...this.live.map(provider => provider.model())];
  }

  resolveLive(modelId: string, voice?: string): { model: VoiceModel; voice: string; provider: VoiceProvider } {
    const selection = this.live.map(provider => ({ provider, model: provider.model() }))
      .find(({ model }) => model.id === modelId && model.availability.configured);

    if (!selection) {
      throw new AppError(400, 'The selected Live model is unavailable.', { code: 'voice_model_unavailable' });
    }

    const { model } = selection;
    const selectedVoice = voice ?? model.defaultVoice;

    if (!model.voices.some(candidate => candidate.id === selectedVoice)) {
      throw new AppError(400, 'The selected voice is unavailable for this model.', { code: 'voice_invalid_voice' });
    }

    return { ...selection, voice: selectedVoice };
  }
}
