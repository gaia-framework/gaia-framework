import type { ConfigService } from '@gaia-framework/config';
import type { VoiceModel } from '../../../../../../domain/models/voice/VoiceSession.js';
import type { VoiceProvider, VoiceProviderEvent, VoiceProviderStart } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import type { VoiceMediaWorkerDirectory } from '../../../../../services/voice/media/VoiceMediaWorkerDirectory.js';
import { connectVoiceMediaWorker } from '../../../../../services/voice/media/connectVoiceMediaWorker.js';
import { GOOGLE_LIVE_VOICES, googleLiveKey, googleVideoEnabled, type GoogleLiveModel } from './GoogleLiveConfig.js';

export class GoogleLiveProvider implements VoiceProvider {
  constructor(
    private readonly config: ConfigService,
    private readonly workers: VoiceMediaWorkerDirectory,
    private readonly modelId: GoogleLiveModel,
  ) {}

  model(): VoiceModel {
    const duplex = this.modelId === 'gemini-live-duplex-1';
    const storage = this.config.getOptionalBoolean('objectStorage.enabled') ?? false;

    return {
      id: `google:${this.modelId}`,
      displayName: duplex ? 'Gemini Live Duplex 1' : 'Gemini Live 1',
      provider: 'google',
      providerModel: this.modelId,
      runtime: 'live',
      protocolVersion: 1,
      websocketRoute: '/live',
      defaultVoice: 'Fola',
      defaultDelegationMode: 'client',
      voices: GOOGLE_LIVE_VOICES.map(voice => ({ ...voice })),
      audio: { encoding: 'pcm16le', sampleRate: 24_000, channels: 1 },
      appTransports: {
        supported: ['websocket', 'webrtc'],
        preferred: this.config.getOptionalString('ai.speech.live.clientTransport') === 'webrtc' ? 'webrtc' : 'websocket',
        websocketFallbackEnabled: this.config.getOptionalBoolean('ai.speech.live.websocketFallbackEnabled') ?? true,
      },
      capabilities: {
        continuousAudio: true,
        continuousVideo: googleVideoEnabled(this.config),
        delegatedWork: true,
        delegationModes: ['client'],
        textContext: !duplex,
        assistantRecording: storage,
        alignedAssistantRecording: true,
        fullCallRecording: storage && !!this.config.getOptionalBoolean('ai.speech.live.fullCallRecordingEnabled'),
      },
      availability: { configured: !!googleLiveKey(this.config) && this.workers.available, access: 'unverified' },
    };
  }

  connect(input: VoiceProviderStart, receive: (event: VoiceProviderEvent) => void) {
    if (input.model !== this.modelId || !this.model().availability.configured || input.responsesPlan || input.responsesBackend)
      throw new Error('The selected Google Live configuration is unavailable.');

    return connectVoiceMediaWorker(this.workers, input, receive);
  }
}
