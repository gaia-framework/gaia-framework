import { inject, injectable, multiInject, optional } from 'inversify';
import { SpeechVoices } from '../../models/speech/SpeechVoices.js';
import { TextToSpeechProvider } from '../../ports/speech/TextToSpeechProvider.js';
import CoreTypes from '../../../infrastructure/di/types.js';
import { VoiceService } from './VoiceService.js';
import { SpeechProviderFactory } from '../../factories/speech/SpeechProviderFactory.js';
import { VoiceCloneFile } from '../../models/speech/VoiceCloneFile.js';
import { UserVoice } from '../../models/voices/UserVoice.js';
import { v4 as uuidv4 } from 'uuid';
import { VoiceRepository } from '../../ports/repositories/media/VoiceRepository.js';

import { LoggerService } from '../../ports/services/LoggerService.js';
import {
  VoiceCloningAvailability,
  VoiceManagementError,
} from '../../models/voices/VoiceCloning.js';

@injectable()
export default class VoiceServiceImpl implements VoiceService {
  constructor(
    @multiInject(CoreTypes.TextToSpeechProvider) private readonly speechServices: TextToSpeechProvider[],
    @inject(CoreTypes.SpeechProviderFactory) private readonly speechProviderFactory: SpeechProviderFactory,
    @inject(CoreTypes.VoiceRepository) private readonly voiceRepository: VoiceRepository,
    @inject(CoreTypes.LoggerService) @optional() private readonly loggerService?: LoggerService,
  ) {}

  async listVoices(userId: string, providers?: readonly string[]): Promise<SpeechVoices> {
    const platforms = [];

    for (const service of this.speechServices) {
      if (providers && !providers.includes(service.id)) continue;

      // ElevenLabs exposes an account-wide catalog. Only registered voices
      // belonging to this user may be shown, even if provider discovery fails.
      const elevenLabsVoices = service.id === 'elevenlabs'
        ? (await this.voiceRepository.getVoicesByUser(userId)).filter(
            (voice) => voice.userId === userId && voice.provider === service.id && voice.externalVoiceId,
          )
        : undefined;
      if (elevenLabsVoices?.length === 0) {
        platforms.push({ name: service.id, voices: [] });
        continue;
      }

      // A missing credential or provider outage must not hide healthy providers.
      // Ownership/database failures below still fail closed.
      const platformVoices = await service
        .listVoices()
        .catch(() => ({ name: service.id, voices: [] }));
      let voices = platformVoices.voices;

      if (elevenLabsVoices) {
        const owned = new Map(elevenLabsVoices.map((voice) => [voice.externalVoiceId, voice]));
        voices = voices.flatMap((voice) => {
          const saved = voice.id && owned.get(voice.id);
          if (!saved) return [];
          return [{
            ...voice,
            name: saved.name ?? voice.name,
            metadata: saved.metadata,
            description: saved.description,
          }];
        });
      }

      if (service.supportsPersonalAndSystemVoices) {
        const owned = await this.voiceRepository.getVoicesByUser(userId);
        const personal = owned
          .filter((voice) => voice.userId === userId && voice.provider === service.id)
          .map((voice) => ({ name: voice.name, gender: 'unknown', language: 'Multilingual' }));
        const personalNames = new Set(personal.map((voice) => voice.name));

        // Synthesis resolves the owner's saved name first. Show that choice once in the picker.
        voices = [
          ...voices.filter((voice) => !personalNames.has(voice.name)),
          ...personal,
        ];
      }

      platforms.push({ ...platformVoices, voices });
    }

    return { platforms };
  }

  async listOwnedVoices(userId: string): Promise<UserVoice[]> {
    return this.voiceRepository.getVoicesByUser(userId);
  }

  async cloningAvailability(providerId = 'elevenlabs'): Promise<VoiceCloningAvailability> {
    try {
      const provider = this.speechProviderFactory.getCloningProvider(providerId);
      return (await provider.getAvailability?.()) ?? { available: false };
    } catch {
      return { available: false, reason: 'Voice cloning is currently unavailable.' };
    }
  }

  async deleteVoice(userId: string, id: string): Promise<void> {
    const voice = await this.voiceRepository.getVoiceById(id);
    if (!voice || voice.userId !== userId) {
      throw new VoiceManagementError(404, 'Voice not found.');
    }

    const provider = this.speechProviderFactory.getCloningProvider(voice.provider);
    if (!provider.deleteVoice) {
      throw new VoiceManagementError(503, 'This provider does not support deleting voices.');
    }

    await provider.deleteVoice(voice.externalVoiceId);
    await this.voiceRepository.deleteVoice(voice.id);
  }

  async cloneVoice(
    userId: string,
    description: string,
    name: string,
    files: VoiceCloneFile[],
    labels?: string,
    provider: string = 'elevenlabs',
  ): Promise<UserVoice> {
    const reservationId = uuidv4();
    const reserved = await this.voiceRepository.reserveVoiceName(userId, name, reservationId);
    if (!reserved) {
      throw new VoiceManagementError(409, 'A voice with this name is already being created.');
    }

    try {
      return await this.createReservedVoice(userId, description, name, files, labels, provider);
    } finally {
      // Cleanup must not hide a saved voice or replace the original provider/persistence error.
      await this.voiceRepository.releaseVoiceName(reservationId).catch(() =>
        this.loggerService?.error(
          'Could not release a voice name reservation. Administrator reconciliation is required.',
        ),
      );
    }
  }

  private async createReservedVoice(
    userId: string,
    description: string,
    name: string,
    files: VoiceCloneFile[],
    labels: string | undefined,
    provider: string,
  ): Promise<UserVoice> {
    const duplicate = await this.voiceRepository.getVoiceByNameAndUserId(name, userId);
    if (duplicate) {
      throw new VoiceManagementError(
        409,
        'You already have a voice with this name. Choose another name.',
      );
    }

    // Parse before contacting the provider. Ownership comes from the authenticated user, not labels.
    const metadata = labels ? JSON.parse(labels) : undefined;
    const cloningProvider = this.speechProviderFactory.getCloningProvider(provider);
    const result = await cloningProvider.cloneVoice({ name, files, description, metadata: labels });

    const userVoice: UserVoice = {
      id: uuidv4(),
      userId,
      provider,
      externalVoiceId: result.externalVoiceId,
      name,
      description,
      metadata: { ...metadata, requiresVerification: result.requiresVerification === true },
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    try {
      await this.voiceRepository.saveVoice(userVoice);
    } catch (error) {
      // Only compensate a confirmed creation; never retry an uncertain provider operation.
      await cloningProvider
        .deleteVoice?.(result.externalVoiceId)
        .catch(() =>
          this.loggerService?.error(
            'Could not remove an unpersisted voice after failed creation. Administrator reconciliation is required.',
          ),
        );
      throw error;
    }

    return userVoice;
  }
}
