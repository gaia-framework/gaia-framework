import type { DatabaseTransactionContext } from '../../../../shared/persistence/DatabaseUnitOfWork.js';
import type { ApiKey } from '../../domain/models/ApiKey.js';

export interface BotServiceApiKeyStore {
  create(apiKey: ApiKey, transaction: DatabaseTransactionContext): Promise<void>;
  activeScopedCredentialExists(
    userId: string,
    keyId: string,
    transaction: DatabaseTransactionContext,
  ): Promise<boolean>;
  revokeExpected(
    userId: string,
    keyId: string,
    transaction: DatabaseTransactionContext,
  ): Promise<boolean>;
  deleteByUserId(userId: string, transaction: DatabaseTransactionContext): Promise<void>;
}
