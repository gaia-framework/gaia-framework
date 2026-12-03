import { inject, injectable } from 'inversify';
import type { UserPreferencesRepository } from '../../../domain/ports/repositories/UserPreferencesRepository.js';
import type { UserPreferencesDao } from '../dao/UserPreferencesDao.js';
import type { UserPreferences } from '../../../domain/models/UserPreferences.js';
import type { UserInstructionPreference } from '../../../../../shared/application/services/users/UserInstructionService.js';
import UserTypes from '../../di/types.js';

@injectable()
export class UserPreferencesRepositoryImpl implements UserPreferencesRepository {
  constructor(
    @inject(UserTypes.UserPreferencesDao)
    private readonly userPreferencesDao: UserPreferencesDao,
  ) {}

  getByUserId(userId: string): Promise<UserPreferences | null> {
    return this.userPreferencesDao.getByUserId(userId);
  }

  save(preferences: UserPreferences): Promise<UserPreferences> {
    return this.userPreferencesDao.save(preferences);
  }

  getCustomInstructions(userId: string): Promise<UserInstructionPreference> {
    return this.userPreferencesDao.getCustomInstructions(userId);
  }

  replaceCustomInstructions(userId: string, instructions: string | null): Promise<UserInstructionPreference> {
    return this.userPreferencesDao.replaceCustomInstructions(userId, instructions);
  }
}
