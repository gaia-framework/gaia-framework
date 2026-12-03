import { inject, injectable } from "inversify";
import { VoiceDao } from "../../dao/VoiceDao.js";
import { UserVoice } from "../../../../domain/models/voices/UserVoice.js";
import CoreTypes from "../../../di/types.js";
import { VoiceRepository } from "../../../../domain/ports/repositories/media/VoiceRepository.js";

@injectable()
export class VoiceRepositoryImpl implements VoiceRepository {
  constructor(
    @inject(CoreTypes.VoiceDao) private readonly voiceDao: VoiceDao
  ) {}

  async reserveVoiceName(userId: string, name: string, reservationId: string): Promise<boolean> {
    return this.voiceDao.reserveVoiceName(userId, name, reservationId);
  }

  async releaseVoiceName(reservationId: string): Promise<void> {
    await this.voiceDao.releaseVoiceName(reservationId);
  }

  async saveVoice(voice: UserVoice): Promise<UserVoice> {
    return await this.voiceDao.saveVoice(voice);
  }

  async getVoiceById(id: string): Promise<UserVoice | null> {
    return await this.voiceDao.getVoiceById(id);
  }

  async getVoicesByUser(userId: string): Promise<UserVoice[]> {
    return await this.voiceDao.getVoicesByUser(userId);
  }

  async getVoicesByProvider(provider: string): Promise<UserVoice[]> {
    return await this.voiceDao.getVoicesByProvider(provider);
  }

  async getVoiceByExternalId(provider: string, externalVoiceId: string): Promise<UserVoice | null> {
    return await this.voiceDao.getVoiceByExternalId(provider, externalVoiceId);
  }

  async getVoiceByNameAndUserId(name: string, userId: string): Promise<UserVoice | null> {
    return await this.voiceDao.getVoiceByNameAndUserId(name, userId);
  }

  async updateVoice(id: string, updates: Partial<UserVoice>): Promise<UserVoice | null> {
    return await this.voiceDao.updateVoice(id, updates);
  }

  async deleteVoice(id: string): Promise<void> {
    await this.voiceDao.deleteVoice(id);
  }
}
