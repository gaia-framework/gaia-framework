import { User } from "../../models/User.js";
import { UserIdentity } from "../../models/UserIdentity.js";

export interface DuplicateAccountSummary {
  conversations: number;
  integrations: number;
  apiKeys: number;
  workspaces: number;
}

export type FirstPartyUserRegistrationResult =
  | { status: "created"; user: User }
  | { status: "existing_identity"; user: User }
  | { status: "email_conflict" };

export type EmailSignInMethodRegistrationResult =
  | { status: "created"; identity: UserIdentity }
  | { status: "user_not_found" }
  | { status: "user_changed" }
  | { status: "already_enabled" }
  | { status: "email_conflict" };

/**
 * Interface representing a user repository.
 */
export interface UserRepository {
  /**
   * Finds a user by their email address.
   * 
   * @param email - The email address of the user to find.
   * @returns A promise that resolves to the user if found, or null if not found.
   */
  findByEmail(email: string): Promise<User | null>;

  /**
   * Finds a user by their user ID.
   * 
   * @param userId - The user ID of the user to find.
   * @returns A promise that resolves to the user if found, or null if not found.
   */
  findByUserId(userId: string): Promise<User | null>;

  findByRole(role: string): Promise<User[] | null>;

  resolveExternalUser(
    provider: string,
    providerUserId: string,
    providerUsername?: string,
  ): Promise<User>;

  registerFirstPartyUser(
    user: User,
    identity: UserIdentity,
  ): Promise<FirstPartyUserRegistrationResult>;

  addEmailSignInMethod(
    user: User,
    identity: UserIdentity,
  ): Promise<EmailSignInMethodRegistrationResult>;

  /**
   * Saves a user to the repository.
   * 
   * @param user - The user to save.
   * @returns A promise that resolves when the user has been saved.
   */
  save(user: User): Promise<void>;

  getUserCount(): Promise<number>;

  getUsers(): Promise<User[]>;

  getActiveBotServiceUserIds(): Promise<string[]>;

  purgeAndDeleteUser(userId: string): Promise<void>;

  getDuplicateAccountSummary(userId: string): Promise<DuplicateAccountSummary>;

  findUsersPendingDeletionBefore(date: Date, limit: number): Promise<User[]>;

  deferUserDeletion(userId: string, retryAt: Date): Promise<void>;

  /**
   * Deletes a user from the repository.
   * 
   * @param userId - The ID of the user to delete.
   * @returns A promise that resolves when the user has been deleted.
   */
  deleteUser(userId: string): Promise<void>;
}
