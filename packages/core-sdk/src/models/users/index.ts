export * from "./User";
export * from "./UserEvent";
export * from "./AccountEmailChange";

export interface UserInstructionsPreference {
  instructions: string | null;
  updatedAt: string | null;
}
