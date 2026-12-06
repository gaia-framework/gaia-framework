import { inject, injectable } from 'inversify';
import { VoiceService } from '../../../domain/services/media/VoiceService.js';
import CoreTypes from '../../../infrastructure/di/types.js';
import { SpeechVoicesDto } from '../../dtos/speech/index.js';
import { SpeechVoiceMapper } from '../../mappers/speech/SpeechVoiceMapper.js';
import { VoiceAppService } from './VoiceAppService.js';
import { VoiceCloneFile } from '../../../domain/models/speech/VoiceCloneFile.js';
import { UserVoice } from '../../../domain/models/voices/UserVoice.js';
import { SpeechVoices } from '../../../domain/models/speech/SpeechVoices.js';

@injectable()
export class VoiceAppServiceImpl implements VoiceAppService {
  constructor(@inject(CoreTypes.VoiceService) private readonly voiceService: VoiceService) {}

  async listOwnedVoices(userId: string): Promise<UserVoice[]> {
    return this.voiceService.listOwnedVoices(userId);
  }

  async cloningAvailability(provider?: string) {
    return this.voiceService.cloningAvailability(provider);
  }

  async deleteVoice(userId: string, id: string): Promise<void> {
    await this.voiceService.deleteVoice(userId, id);
  }

  async list(userId: string): Promise<SpeechVoicesDto> {
    const voices: SpeechVoices = await this.voiceService.listVoices(userId);
    return SpeechVoiceMapper.toSpeechVoicesDto(voices);
  }

  async cloneVoice(
    userId: string,
    description: string,
    name: string,
    files: VoiceCloneFile[],
    labels?: string,
    provider: string = 'elevenlabs',
  ): Promise<UserVoice> {
    return await this.voiceService.cloneVoice(userId, description, name, files, labels, provider);
  }
}
