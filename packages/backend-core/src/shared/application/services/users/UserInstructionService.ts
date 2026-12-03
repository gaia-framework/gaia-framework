export interface UserInstructionPreference {
  instructions: string | null;
  updatedAt: Date | null;
}

export interface UserInstructionService {
  get(userId: string): Promise<UserInstructionPreference>;
  replace(userId: string, instructions: string | null): Promise<UserInstructionPreference>;
}
