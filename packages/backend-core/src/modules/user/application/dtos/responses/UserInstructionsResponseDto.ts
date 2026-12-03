import type { UserInstructionPreference } from '../../../../../shared/application/services/users/UserInstructionService.js';

export interface UserInstructionsResponseDto {
  instructions: string | null;
  updatedAt: string | null;
}

export function toUserInstructionsResponseDto(
  preference: UserInstructionPreference,
): UserInstructionsResponseDto {
  return {
    instructions: preference.instructions,
    updatedAt: preference.updatedAt?.toISOString() ?? null,
  };
}
