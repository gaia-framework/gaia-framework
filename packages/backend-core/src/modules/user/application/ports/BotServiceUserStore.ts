import type { DatabaseTransactionContext } from '../../../../shared/persistence/DatabaseUnitOfWork.js';
import type { User } from '../../domain/models/User.js';

export interface BotServiceUserStore {
  create(user: User, transaction: DatabaseTransactionContext): Promise<void>;
  exists(
    userId: string,
    transaction: DatabaseTransactionContext,
    options?: { activeOnly?: boolean },
  ): Promise<boolean>;
  delete(userId: string, transaction: DatabaseTransactionContext): Promise<boolean>;
}
