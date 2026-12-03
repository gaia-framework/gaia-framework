import type { UserPreferences } from "../../../domain/models/UserPreferences.js";
import type { UserInstructionPreference } from '../../../../../shared/application/services/users/UserInstructionService.js';

export interface UserPreferencesDao {
  getByUserId(userId: string): Promise<UserPreferences | null>;
  save(preferences: UserPreferences): Promise<UserPreferences>;
  getCustomInstructions(userId: string): Promise<UserInstructionPreference>;
  replaceCustomInstructions(userId: string, instructions: string | null): Promise<UserInstructionPreference>;
}
