import type { ConfigService } from '@gaia-framework/config';
import { VOICE_PROTOCOL_VERSION, VOICE_SAMPLE_RATE, type VoiceModel } from '../../../../../../domain/models/voice/VoiceSession.js';
import type { VoiceProvider, VoiceProviderEvent, VoiceProviderStart } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import type { VoiceMediaWorkerDirectory } from '../../../../../services/voice/media/VoiceMediaWorkerDirectory.js';
import { connectVoiceMediaWorker } from '../../../../../services/voice/media/connectVoiceMediaWorker.js';
import { META_LIVE_MODEL, META_LIVE_VOICES, metaLiveKey, metaLiveOptions } from './MetaLiveConfig.js';

export class MetaLiveProvider implements VoiceProvider {
  constructor(
    private readonly config: ConfigService,
    private readonly workers: VoiceMediaWorkerDirectory,
  ) {}

  private get configured(): boolean {
    return this.workers.available && !!metaLiveKey(this.config);
  }

  responsesModel(): string {
    return metaLiveOptions(this.config).responsesModel;
  }

  model(): VoiceModel {
    const storage = this.config.getOptionalBoolean('objectStorage.enabled') ?? false;
    const transport = this.config.getOptionalString('ai.speech.live.clientTransport');

    return {
      id: `meta:${META_LIVE_MODEL}`,
      displayName: 'Muse Realtime Voice 1.0',
      provider: 'meta',
      providerModel: META_LIVE_MODEL,
      runtime: 'live',
      protocolVersion: VOICE_PROTOCOL_VERSION,
      websocketRoute: '/live',
      defaultVoice: 'jade',
      defaultDelegationMode: this.config.getOptional('voiceMedia.delegationMode') ?? 'client',
      voices: META_LIVE_VOICES.map(voice => ({ ...voice })),
      audio: { encoding: 'pcm16le', sampleRate: VOICE_SAMPLE_RATE, channels: 1 },
      appTransports: {
        supported: ['websocket', 'webrtc'],
        preferred: transport === 'webrtc' ? 'webrtc' : 'websocket',
        websocketFallbackEnabled: this.config.getOptionalBoolean('ai.speech.live.websocketFallbackEnabled') ?? true,
      },
      capabilities: {
        continuousAudio: true,
        continuousVideo: false,
        delegatedWork: true,
        delegationModes: ['client', 'responses'],
        textContext: true,
        assistantRecording: storage,
        alignedAssistantRecording: true,
        fullCallRecording: storage && !!this.config.getOptionalBoolean('ai.speech.live.fullCallRecordingEnabled'),
      },
      availability: { configured: this.configured, access: 'unverified' },
    };
  }

  connect(input: VoiceProviderStart, receive: (event: VoiceProviderEvent) => void) {
    if (input.model !== META_LIVE_MODEL || !this.configured)
      throw new Error('The selected Muse Realtime Voice configuration is unavailable.');

    return connectVoiceMediaWorker(this.workers, input, receive);
  }
}
