import { inject, injectable } from 'inversify';
import type {
  UserInstructionPreference,
  UserInstructionService,
} from '../../../../shared/application/services/users/UserInstructionService.js';
import type { UserPreferencesRepository } from '../../domain/ports/repositories/UserPreferencesRepository.js';
import UserTypes from '../../infrastructure/di/types.js';

@injectable()
export class UserInstructionServiceImpl implements UserInstructionService {
  constructor(
    @inject(UserTypes.UserPreferencesRepository)
    private readonly repository: UserPreferencesRepository,
  ) {}

  get(userId: string): Promise<UserInstructionPreference> {
    return this.repository.getCustomInstructions(userId);
  }

  replace(userId: string, instructions: string | null): Promise<UserInstructionPreference> {
    return this.repository.replaceCustomInstructions(userId, instructions?.trim() || null);
  }
}
