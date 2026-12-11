import type { Knex } from 'knex';

export function authorizedMemoryConversation(q: Knex.QueryBuilder, requireRecall = true) {
  q.join('conversation_participants as cp', function () {
    this.on('cp.conversationId', '=', 'c.id').andOn('cp.userId', '=', 'c.userId');
  })
    .where('cp.participantType', 'user')
    .where('c.purpose', 'chat')
    .where('c.fresh', false)
    .whereNotExists(
      q.client
        .queryBuilder()
        .from('conversation_participants as other')
        .whereRaw('?? = ??', ['other.conversationId', 'c.id'])
        .where('other.participantType', 'user')
        .whereRaw('?? <> ??', ['other.userId', 'c.userId']),
    );
  if (requireRecall)
    q.whereNotExists(
      q.client
        .queryBuilder()
        .from('conversation_recall_preferences as rp')
        .whereRaw('?? = ??', ['rp.userId', 'c.userId'])
        .where('rp.enabled', false),
    );
}
