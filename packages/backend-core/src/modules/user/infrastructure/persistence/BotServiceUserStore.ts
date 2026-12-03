import { injectable } from 'inversify';
import type { BotServiceUserStore as BotServiceUserStorePort } from '../../application/ports/BotServiceUserStore.js';
import type { User } from '../../domain/models/User.js';
import type { DatabaseTransactionContext } from '../../../../shared/persistence/DatabaseUnitOfWork.js';
import { getKnexTransaction } from '../../../../shared/persistence/knex/KnexDatabaseUnitOfWork.js';

@injectable()
export class KnexBotServiceUserStore implements BotServiceUserStorePort {
  async create(user: User, context: DatabaseTransactionContext): Promise<void> {
    if (user.type !== 'service' || user.servicePurpose !== 'bot') {
      throw new Error('Invalid bot service user');
    }
    await getKnexTransaction(context)('users').insert({
      id: user.id,
      email: user.email ?? null,
      name: user.name ?? null,
      status: user.status,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      role: user.role,
      createdBy: user.createdBy ?? null,
      type: user.type,
      servicePurpose: user.servicePurpose,
      stateVersion: user.stateVersion ?? 0,
    });
  }

  async exists(
    userId: string,
    context: DatabaseTransactionContext,
    options: { activeOnly?: boolean } = {},
  ): Promise<boolean> {
    const query = getKnexTransaction(context)('users').where({
      id: userId,
      type: 'service',
      servicePurpose: 'bot',
    });
    if (options.activeOnly) query.andWhere({ status: 'active' });
    return Boolean(await query.first('id'));
  }

  async delete(userId: string, context: DatabaseTransactionContext): Promise<boolean> {
    return (await getKnexTransaction(context)('users').where({
      id: userId,
      type: 'service',
      servicePurpose: 'bot',
    }).del()) === 1;
  }
}
