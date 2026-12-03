import { ProviderIdentityLocator, UserIdentity } from "../../../domain/models/UserIdentity.js";
import type { DatabaseTransactionContext } from "../../../../../shared/persistence/DatabaseUnitOfWork.js";

export interface UserIdentityDao {
  getUserProviderSummaries(): Promise<Pick<UserIdentity, 'userId' | 'provider'>[]>;
  findById(identityId: string): Promise<UserIdentity | null>;
  findByProviderUserId(provider: string, providerUserId: string, transaction?: DatabaseTransactionContext): Promise<UserIdentity | null>;
  findByLocator(locator: ProviderIdentityLocator, transaction?: DatabaseTransactionContext): Promise<UserIdentity | null>;
  findByProviderEmail(provider: string, email: string, transaction?: DatabaseTransactionContext): Promise<UserIdentity | null>;
  findAllByProviderEmail(provider: string, email: string, transaction?: DatabaseTransactionContext): Promise<UserIdentity[]>;
  findByUserId(userId: string): Promise<UserIdentity[]>;
  save(identity: UserIdentity, transaction?: DatabaseTransactionContext): Promise<void>;
  transferOwnership(identity: UserIdentity, expectedUserId: string): Promise<UserIdentity | null>;
  delete(identityId: string): Promise<void>;
}
