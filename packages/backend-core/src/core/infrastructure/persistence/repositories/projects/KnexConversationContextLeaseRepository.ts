import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import type { ConversationContextLeaseRepository } from '../../../../domain/ports/repositories/conversations/ConversationContextLeaseRepository.js';
import { ProjectError } from '../../../../domain/models/projects/Project.js';
import CoreTypes from '../../../di/types.js';

@injectable()
export class KnexConversationContextLeaseRepository implements ConversationContextLeaseRepository {
  constructor(@inject(CoreTypes.KnexClient) private readonly db: Knex) {}

  async acquire(id: string, conversationId: string, userId: string, expiresAt: number): Promise<void> {
    await this.db.transaction(async trx => {
      const conversation = await trx('conversations').where({ id: conversationId, userId }).forUpdate().first('id');
      if (!conversation) throw new ProjectError(404, 'Conversation not found');

      await trx('conversation_context_leases').where('expiresAt', '<=', Date.now()).del();
      await trx('conversation_context_leases').insert({ id, conversationId, userId, expiresAt });
    });
  }

  async renew(id: string, now: number, expiresAt: number): Promise<boolean> {
    return Boolean(await this.db('conversation_context_leases').where({ id }).andWhere('expiresAt', '>', now).update({ expiresAt }));
  }

  async release(id: string): Promise<void> {
    await this.db('conversation_context_leases').where({ id }).del();
  }
}
