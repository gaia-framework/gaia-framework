import type { UserPreferences } from "../../models/UserPreferences.js";
import type { UserInstructionPreference } from '../../../../../shared/application/services/users/UserInstructionService.js';

export interface UserPreferencesRepository {
  getByUserId(userId: string): Promise<UserPreferences | null>;
  save(preferences: UserPreferences): Promise<UserPreferences>;
  getCustomInstructions(userId: string): Promise<UserInstructionPreference>;
  replaceCustomInstructions(userId: string, instructions: string | null): Promise<UserInstructionPreference>;
}
