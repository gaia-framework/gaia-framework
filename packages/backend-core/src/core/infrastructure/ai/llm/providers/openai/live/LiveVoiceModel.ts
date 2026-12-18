import type { ConfigService } from '@gaia-framework/config';
import type { VoiceModel } from '../../../../../../domain/models/voice/VoiceSession.js';
import { liveVoiceDisplayName, OPENAI_LIVE_MODEL, OPENAI_LIVE_VOICES } from './OpenAILiveConfig.js';

export function liveVoiceModel(
  config: ConfigService,
  provider: 'openai' | 'azure',
  configured: boolean,
  managed: boolean
): VoiceModel {
  const model: VoiceModel = {
    id: `${provider}:${OPENAI_LIVE_MODEL}`,
    displayName: provider === 'azure' ? 'GPT-Live-1.1 (Azure)' : 'GPT-Live-1.1',
    provider,
    providerModel: OPENAI_LIVE_MODEL,
    runtime: 'live',
    protocolVersion: 1,
    websocketRoute: '/live',
    defaultVoice: 'marin',
    defaultDelegationMode: config.getOptional('voiceMedia.delegationMode') ?? 'client',
    voices: OPENAI_LIVE_VOICES.map(id => ({ id, displayName: liveVoiceDisplayName(id) })),
    audio: { encoding: 'pcm16le', sampleRate: 24_000, channels: 1 },
    capabilities: {
      continuousAudio: true,
      delegatedWork: true,
      delegationModes: ['client', 'responses'],
      textContext: true,
      assistantRecording: config.getOptionalBoolean('objectStorage.enabled') ?? false,
      fullCallRecording: (config.getOptionalBoolean('ai.speech.live.fullCallRecordingEnabled') ?? false)
        && (config.getOptionalBoolean('objectStorage.enabled') ?? false)
    },
    availability: {
      configured,
      access: 'unverified'
    }
  };

  if (!managed) return model;

  model.appTransports = {
    supported: ['websocket', 'webrtc'],
    preferred: config.getOptionalString('ai.speech.live.clientTransport') === 'webrtc' ? 'webrtc' : 'websocket',
    websocketFallbackEnabled: config.getOptionalBoolean('ai.speech.live.websocketFallbackEnabled') ?? true
  };
  // Azure WebRTC delivers speech on the media track without a timed copy on the sideband.
  model.capabilities.alignedAssistantRecording = provider === 'openai';

  return model;
}
