import { inject, injectable } from "inversify";
import { User } from "../../../domain/models/User.js";
import { UserIdentity } from "../../../domain/models/UserIdentity.js";
import { UserDao } from "../dao/UserDao.js";
import UserTypes from "../../di/types.js";
import {
  DuplicateAccountSummary,
  EmailSignInMethodRegistrationResult,
  FirstPartyUserRegistrationResult,
  UserRepository,
} from "../../../domain/ports/repositories/UserRepository.js";

@injectable()
export class UserRepositoryImpl implements UserRepository {
  constructor(
    @inject(UserTypes.UserDao) private readonly userDAO: UserDao
  ) {
  }

  async findByEmail(email: string): Promise<User | null> {
    return this.userDAO.findByEmail(email);
  }

  async findByUserId(userId: string): Promise<User | null> {
    return this.userDAO.findByUserId(userId);
  }

  async findByRole(role: string): Promise<User[] | null> {
    return this.userDAO.findByRole(role);
  }

  resolveExternalUser(
    provider: string,
    providerUserId: string,
    providerUsername?: string,
  ): Promise<User> {
    return this.userDAO.resolveExternalUser(
      provider,
      providerUserId,
      providerUsername,
    );
  }

  registerFirstPartyUser(
    user: User,
    identity: UserIdentity,
  ): Promise<FirstPartyUserRegistrationResult> {
    return this.userDAO.registerFirstPartyUser(user, identity);
  }

  addEmailSignInMethod(
    user: User,
    identity: UserIdentity,
  ): Promise<EmailSignInMethodRegistrationResult> {
    return this.userDAO.addEmailSignInMethod(user, identity);
  }

  async save(user: User): Promise<void> {
    await this.userDAO.save(user);
  }

  async getUserCount(): Promise<number> {
    return this.userDAO.getUserCount();
  }

  async getUsers(): Promise<User[]> {
    return this.userDAO.getUsers();
  }

  async getActiveBotServiceUserIds(): Promise<string[]> {
    return this.userDAO.getActiveBotServiceUserIds();
  }

  async purgeAndDeleteUser(userId: string): Promise<void> {
    await this.userDAO.purgeAndDeleteUser(userId);
  }

  async getDuplicateAccountSummary(userId: string): Promise<DuplicateAccountSummary> {
    return this.userDAO.getDuplicateAccountSummary(userId);
  }

  async findUsersPendingDeletionBefore(date: Date, limit: number): Promise<User[]> {
    return this.userDAO.findUsersPendingDeletionBefore(date, limit);
  }

  async deferUserDeletion(userId: string, retryAt: Date): Promise<void> {
    await this.userDAO.deferUserDeletion(userId, retryAt);
  }

  async deleteUser(userId: string): Promise<void> {
    await this.userDAO.deleteUser(userId);
  }
}
