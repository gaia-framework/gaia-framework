import { inject, injectable } from 'inversify';
import OpenAI from 'openai';
import CoreTypes from '../../../../../di/types.js';
import type { ConfigService } from '@gaia-framework/config';
import type { VoiceProvider, VoiceProviderEvent, VoiceProviderStart } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { OpenAILiveConnection } from './OpenAILiveConnection.js';
import { liveVoiceDisplayName, OPENAI_LIVE_MODEL, OPENAI_LIVE_VOICES } from './OpenAILiveConfig.js';
import type { VoiceModel } from '../../../../../../domain/models/voice/VoiceSession.js';

@injectable()
export class OpenAILiveProvider implements VoiceProvider {
  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  model(): VoiceModel {
    return {
      id: `openai:${OPENAI_LIVE_MODEL}`,
      displayName: 'GPT-Live-1.1',
      provider: 'openai',
      providerModel: OPENAI_LIVE_MODEL,
      runtime: 'live',
      protocolVersion: 1,
      websocketRoute: '/live',
      defaultVoice: 'marin',
      defaultDelegationMode: this.config.getOptional('voiceMedia.delegationMode') ?? 'client',
      voices: OPENAI_LIVE_VOICES.map(id => ({ id, displayName: liveVoiceDisplayName(id) })),
      audio: { encoding: 'pcm16le', sampleRate: 24_000, channels: 1 },
      capabilities: {
        continuousAudio: true,
        delegatedWork: true,
        textContext: true,
        assistantRecording: this.config.getOptionalBoolean('objectStorage.enabled') ?? false,
        fullCallRecording: (this.config.getOptionalBoolean('ai.speech.live.fullCallRecordingEnabled') ?? false)
          && (this.config.getOptionalBoolean('objectStorage.enabled') ?? false)
      },
      availability: {
        configured: (this.config.getOptionalBoolean('ai.speech.live.enabled') ?? false)
          && Boolean(this.config.getOptionalString('ai.llm.providers.openai.apiKey')),
        access: 'unverified'
      }
    };
  }

  connect(input: VoiceProviderStart, receive: (event: VoiceProviderEvent) => void) {
    if (input.model !== OPENAI_LIVE_MODEL)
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
