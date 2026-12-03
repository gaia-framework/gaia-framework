import { inject, injectable } from 'inversify';
import type { DatabaseUnitOfWork } from '../../../../shared/persistence/DatabaseUnitOfWork.js';
import { SharedTypes } from '../../../../shared/di/types.js';
import type { BotServiceApiKeyStore } from '../../../auth/application/ports/BotServiceApiKeyStore.js';
import type { ApiKey } from '../../../auth/domain/models/ApiKey.js';
import AuthTypes from '../../../auth/infrastructure/di/types.js';
import type { BotServiceUserStore } from '../../../user/application/ports/BotServiceUserStore.js';
import type { User } from '../../../user/domain/models/User.js';
import UserTypes from '../../../user/infrastructure/di/types.js';
import type { BotServiceCredentialStore } from '../ports/BotServiceCredentialStore.js';

@injectable()
export class BotServiceCredentialUnitOfWork implements BotServiceCredentialStore {
  constructor(
    @inject(SharedTypes.DatabaseUnitOfWork) private readonly transactions: DatabaseUnitOfWork,
    @inject(UserTypes.BotServiceUserStore) private readonly users: BotServiceUserStore,
    @inject(AuthTypes.BotServiceApiKeyStore) private readonly apiKeys: BotServiceApiKeyStore,
  ) {}

  provision(user: User, apiKey: ApiKey): Promise<void> {
    return this.transactions.execute(async transaction => {
      await this.users.create(user, transaction);
      await this.apiKeys.create(apiKey, transaction);
    });
  }

  rotate(serviceUserId: string, currentKeyId: string, replacement: ApiKey): Promise<void> {
    return this.transactions.execute(async transaction => {
      if (!await this.users.exists(serviceUserId, transaction, { activeOnly: true })) {
        throw new Error('Bot service not found');
      }
      if (!await this.apiKeys.activeScopedCredentialExists(serviceUserId, currentKeyId, transaction)) {
        throw new Error('Bot service key not found');
      }

      await this.apiKeys.create(replacement, transaction);
      if (!await this.apiKeys.revokeExpected(serviceUserId, currentKeyId, transaction)) {
        throw new Error('Bot service key changed concurrently');
      }
    });
  }

  deleteService(serviceUserId: string): Promise<boolean> {
    return this.transactions.execute(async transaction => {
      if (!await this.users.exists(serviceUserId, transaction)) return false;
      await this.apiKeys.deleteByUserId(serviceUserId, transaction);
      return this.users.delete(serviceUserId, transaction);
    });
  }
}
