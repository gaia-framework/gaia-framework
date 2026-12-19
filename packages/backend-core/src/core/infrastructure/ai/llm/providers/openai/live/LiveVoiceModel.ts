import type { ConfigService } from '@gaia-framework/config';
import type { VoiceModel } from '../../../../../../domain/models/voice/VoiceSession.js';
import {
  liveVoiceDisplayName,
  OPENAI_DEFAULT_LIVE_MODEL,
  OPENAI_LIVE_MODEL,
  OPENAI_LIVE_VIDEO_MODEL,
  OPENAI_LIVE_VOICES,
  type OpenAILiveModel
} from './OpenAILiveConfig.js';

export function liveVoiceModel(
  config: ConfigService,
  provider: 'openai' | 'azure',
  configured: boolean,
  managed: boolean,
  version: OpenAILiveModel = OPENAI_LIVE_MODEL
): VoiceModel {
  const providerModel = provider === 'azure' ? OPENAI_LIVE_MODEL : version;
  const model: VoiceModel = {
    id: `${provider}:${providerModel}`,
    displayName: provider === 'azure' ? 'GPT-Live-1.1 (Azure)' : `GPT-Live-${providerModel.slice('gpt-live-'.length)}`,
    provider,
    providerModel,
    runtime: 'live',
    ...(provider === 'openai' && { isDefault: providerModel === OPENAI_DEFAULT_LIVE_MODEL }),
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

  if (providerModel === OPENAI_LIVE_VIDEO_MODEL) {
    model.capabilities.continuousVideo = config.getOptionalBoolean('ai.speech.live.openai.videoEnabled') ?? true;
    if (model.capabilities.continuousVideo)
      model.capabilities.videoStreamFps = config.getOptionalNumber('ai.speech.live.openai.videoStreamFps') ?? 30;
  }

  model.appTransports = {
    supported: ['websocket', 'webrtc'],
    preferred: config.getOptionalString('ai.speech.live.clientTransport') === 'webrtc' ? 'webrtc' : 'websocket',
    websocketFallbackEnabled: config.getOptionalBoolean('ai.speech.live.websocketFallbackEnabled') ?? true
  };
  // Azure WebRTC delivers speech on the media track without a timed copy on the sideband.
  model.capabilities.alignedAssistantRecording = provider === 'openai';

  return model;
}
