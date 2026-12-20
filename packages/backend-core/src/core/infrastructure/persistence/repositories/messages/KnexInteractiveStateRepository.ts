import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import type {
  InteractiveAnswerScope,
  InteractiveAnswerState,
  InteractiveStateRepository,
} from '../../../../domain/ports/repositories/conversations/InteractiveStateRepository.js';
import CoreTypes from '../../../di/types.js';

const table = 'interactive_answer_state';

@injectable()
export class KnexInteractiveStateRepository implements InteractiveStateRepository {
  constructor(@inject(CoreTypes.KnexClient) private readonly db: Knex) {}

  async load(scope: InteractiveAnswerScope) {
    const row = await this.db('messages as m')
      .join('conversations as c', 'c.id', 'm.conversationId')
      .join('conversation_participants as p', function () {
        this.on('p.conversationId', 'c.id').andOn('p.userId', 'c.userId');
      })
      .leftJoin(table + ' as s', function () {
        this.on('s.messageId', 'm.id')
          .andOn('s.userId', 'p.userId')
          .andOn('s.conversationId', 'c.id')
          .andOnVal('s.invocationId', scope.invocationId);
      })
      .where({
        'c.id': scope.conversationId, 'c.userId': scope.userId, 'c.purpose': 'chat',
        'p.participantType': 'user', 'p.role': 'owner',
        'm.id': scope.messageId, 'm.role': 'assistant',
      })
      .first('m.content', 's.revision', 's.selections');

    if (!row) return;

    return {
      content: typeof row.content === 'string' ? JSON.parse(row.content) : row.content,
      state: {
        revision: row.revision ?? 0,
        values: typeof row.selections === 'string' ? JSON.parse(row.selections) : row.selections ?? {},
      },
    };
  }

  async replace(scope: InteractiveAnswerScope, expected: InteractiveAnswerState): Promise<boolean> {
    const next = { revision: expected.revision + 1, selections: JSON.stringify(expected.values) };
    if (expected.revision === 0) {
      const inserted = await this.db(table)
        .insert({ ...scope, ...next })
        .onConflict(['messageId', 'invocationId', 'userId']).ignore()
        .returning('revision');

      return inserted.length === 1;
    }

    const count = await this.db(table).where({ ...scope, revision: expected.revision }).update(next);
    return count === 1;
  }
}
