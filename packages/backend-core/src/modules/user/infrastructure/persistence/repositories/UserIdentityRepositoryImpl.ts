import { inject, injectable } from "inversify";
import { UserIdentity } from "../../../domain/models/UserIdentity.js";
import { UserIdentityRepository } from "../../../domain/ports/repositories/UserIdentityRepository.js";
import type { ProviderIdentityLocator } from '../../../domain/models/UserIdentity.js';
import UserTypes from "../../di/types.js";
import { UserIdentityDao } from "../dao/UserIdentityDao.js";
import type { DatabaseTransactionContext } from "../../../../../shared/persistence/DatabaseUnitOfWork.js";

@injectable()
export class UserIdentityRepositoryImpl implements UserIdentityRepository {
  constructor(
    @inject(UserTypes.UserIdentityDao) private readonly userIdentityDao: UserIdentityDao,
  ) {}

  async getUserProviderSummaries(): Promise<Pick<UserIdentity, 'userId' | 'provider'>[]> {
    return this.userIdentityDao.getUserProviderSummaries();
  }

  async findById(identityId: string): Promise<UserIdentity | null> {
    return this.userIdentityDao.findById(identityId);
  }

  async findByProviderUserId(provider: string, providerUserId: string, transaction?: DatabaseTransactionContext): Promise<UserIdentity | null> {
    return this.userIdentityDao.findByProviderUserId(provider, providerUserId, transaction);
  }

  async findByLocator(locator: ProviderIdentityLocator, transaction?: DatabaseTransactionContext): Promise<UserIdentity | null> {
    return this.userIdentityDao.findByLocator(locator, transaction);
  }

  async findByProviderEmail(provider: string, email: string, transaction?: DatabaseTransactionContext): Promise<UserIdentity | null> {
    return this.userIdentityDao.findByProviderEmail(provider, email, transaction);
  }

  async findAllByProviderEmail(provider: string, email: string, transaction?: DatabaseTransactionContext): Promise<UserIdentity[]> {
    return this.userIdentityDao.findAllByProviderEmail(provider, email, transaction);
  }

  async findByUserId(userId: string): Promise<UserIdentity[]> {
    return this.userIdentityDao.findByUserId(userId);
  }

  async save(identity: UserIdentity, transaction?: DatabaseTransactionContext): Promise<void> {
    await this.userIdentityDao.save(identity, transaction);
  }

  async transferOwnership(identity: UserIdentity, expectedUserId: string): Promise<UserIdentity | null> {
    return this.userIdentityDao.transferOwnership(identity, expectedUserId);
  }

  async delete(identityId: string): Promise<void> {
    await this.userIdentityDao.delete(identityId);
  }
}
