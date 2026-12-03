import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import {
  CloneVoiceParams,
  SpeechCloningProvider,
} from '../../../../domain/ports/speech/SpeechCloningProvider.js';
import { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { ClonedVoiceResult } from '../../../../domain/models/voices/ClonedVoiceResult.js';
import {
  VoiceCloningAvailability,
  VoiceManagementError,
} from '../../../../domain/models/voices/VoiceCloning.js';
import CoreTypes from '../../../di/types.js';
import { ElevenLabsClientLoader } from '../ElevenLabsClientLoader.js';

@injectable()
export class ElevenLabsCloningProvider implements SpeechCloningProvider {
  readonly id = 'elevenlabs';
  private readonly client: ElevenLabsClientLoader;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {
    this.client = new ElevenLabsClientLoader({
      environment: 'https://api.elevenlabs.io',
      apiKey: this.configService.getOptionalString('ai.speech.providers.elevenlabs.apiKey') ?? '',
    });
  }

  async getAvailability(): Promise<VoiceCloningAvailability> {
    if (!this.configService.getOptionalString('ai.speech.providers.elevenlabs.apiKey')) {
      return { available: false, reason: 'ElevenLabs is not configured on this server.' };
    }

    try {
      const subscription = await this.getSubscription();
      if (!subscription.canUseInstantVoiceCloning || subscription.status !== 'active') {
        return {
          available: false,
          reason: 'The server ElevenLabs account does not currently support instant voice cloning.',
        };
      }

      if (subscription.voiceSlotsUsed >= subscription.voiceLimit) {
        return {
          available: false,
          reason: 'The server ElevenLabs account has no available voice slots.',
        };
      }

      return { available: true };
    } catch {
      return { available: false, reason: 'ElevenLabs voice cloning is temporarily unavailable.' };
    }
  }

  async cloneVoice(params: CloneVoiceParams): Promise<ClonedVoiceResult> {
    if (params.files.length === 0) {
      throw new Error('No files provided for cloning voice.');
    }

    const availability = await this.getAvailability();
    if (!availability.available) {
      throw new VoiceManagementError(503, availability.reason ?? 'Voice cloning is unavailable.');
    }

    try {
      const client = await this.client.getClient();
      const response = await client.voices.ivc.create(
        {
          name: params.name,
          description: params.description,
          labels: params.metadata,
          files: params.files.map((file) => ({ name: file.originalname, data: file.buffer })),
        },
        { maxRetries: 0, timeoutInSeconds: 120 },
      );

      if (!response.voiceId) {
        throw new Error('Missing voice identity.');
      }

      return {
        externalVoiceId: response.voiceId,
        provider: this.id,
        requiresVerification: response.requiresVerification,
      };
    } catch {
      this.loggerService.error('ElevenLabs voice creation failed; outcome may be uncertain.');
      throw new Error(
        'Voice creation could not be confirmed. Check My voices and contact the server administrator before trying again.',
      );
    }
  }

  async deleteVoice(voiceId: string): Promise<void> {
    try {
      const client = await this.client.getClient();
      await client.voices.delete(voiceId, { maxRetries: 0, timeoutInSeconds: 30 });
    } catch (error) {
      // A prior successful delete with a failed local save can be retried safely.
      if (error && typeof error === 'object' && 'statusCode' in error && error.statusCode === 404)
        return;

      this.loggerService.error('ElevenLabs voice deletion failed.');
      throw new Error('The voice could not be deleted. Please try again later.', { cause: error });
    }
  }

  /** Legacy provider helper. GAIA authorization always uses its own ownership repository. */
  async listVoices(userId?: string) {
    try {
      const client = await this.client.getClient();
      const response = await client.voices.search({ search: userId });

      return userId
        ? response.voices.filter((voice) => voice.labels?.userId === userId)
        : response.voices;
    } catch {
      this.loggerService.error('Could not list ElevenLabs cloning voices.');
      return [];
    }
  }

  async getSubscription() {
    const client = await this.client.getClient();
    return client.user.subscription.get({ maxRetries: 0, timeoutInSeconds: 10 });
  }
}
