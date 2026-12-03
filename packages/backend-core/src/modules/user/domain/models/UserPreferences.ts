export type UserPreferenceDocument = Record<string, unknown>;

export interface UserPreferences {
  userId: string;
  preferences: UserPreferenceDocument;
  customInstructionsId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}
