import { User } from "../../../domain/models/User.js";
import { UserIdentity } from "../../../domain/models/UserIdentity.js";
import {
  DuplicateAccountSummary,
  EmailSignInMethodRegistrationResult,
  FirstPartyUserRegistrationResult,
} from '../../../domain/ports/repositories/UserRepository.js';

/**
 * Data Access Object (DAO) interface for user-related operations.
 * Provides methods to interact with the user data in the persistence layer.
 */
export interface UserDao {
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
   * @param userId - The unique identifier of the user.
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
   * Saves a user to the persistence layer.
   * 
   * @param user - The user object to save.
   * @returns A promise that resolves when the user has been saved.
   */
  save(user: User): Promise<void>;

  /**
   * Gets the total count of users in the system.
   * 
   * @returns A promise that resolves to the number of users.
   */
  getUserCount(): Promise<number>;

  /**
   * Retrieves all users from the persistence layer.
   * 
   * @returns A promise that resolves to an array of users.
   */
  getUsers(): Promise<User[]>;

  getActiveBotServiceUserIds(): Promise<string[]>;

  purgeAndDeleteUser(userId: string): Promise<void>;

  getDuplicateAccountSummary(userId: string): Promise<DuplicateAccountSummary>;

  findUsersPendingDeletionBefore(date: Date, limit: number): Promise<User[]>;

  deferUserDeletion(userId: string, retryAt: Date): Promise<void>;

  /**
   * Deletes a user from the persistence layer.
   * 
   * @param userId - The unique identifier of the user to delete.
   * @returns A promise that resolves when the user has been deleted.
   */
  deleteUser(userId: string): Promise<void>;
}
