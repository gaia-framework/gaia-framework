import type { Knex } from 'knex';
import { authorizedMemoryConversation } from '../memory/AuthorizedMemoryConversation.js';

/** Called inside the transaction which has just authenticated and admitted the text or speech. */
export async function admitIdentitySource(
  tx: Knex.Transaction,
  userId: string,
  conversationId: string,
  messageId: string,
  observedAt: number,
): Promise<void> {
  const identity = await tx('adaptive_identities as i')
    .join('conversations as c', 'c.userId', 'i.userId')
    .where({ 'c.id': conversationId, 'i.userId': userId, 'i.mode': 'learn' })
    .where((builder) =>
      builder
        .whereRaw('?? = ??', ['i.assistantId', 'c.assistantId'])
        .orWhere((q) => q.whereNull('i.assistantId').whereNull('c.assistantId')),
    )
    .where('i.enabledSince', '<=', observedAt)
    .first('i.id', 'i.revision');
  if (identity) {
    await tx('adaptive_sources')
      .insert({
        messageId,
        identityId: identity.id,
        consentRevision: identity.revision,
        dueAt: observedAt,
      })
      .onConflict('messageId')
      .ignore();
  }
}

/** Constrain sources before ranking, counting, or joining their derived data. */
export function identitySources(db: Knex, requireRecall = true) {
  return db('adaptive_sources as a')
    .join('adaptive_identities as i', 'i.id', 'a.identityId')
    .join('memory_sources as s', 's.messageId', 'a.messageId')
    .join('conversations as c', 'c.id', 's.conversationId')
    .join('messages as m', 'm.id', 'a.messageId')
    .whereRaw('?? = ??', ['m.conversationId', 'c.id'])
    .whereRaw('?? = ??', ['s.userId', 'i.userId'])
    .whereRaw('?? = ??', ['c.userId', 'i.userId'])
    .where((q) =>
      q
        .whereRaw('?? = ??', ['s.projectId', 'c.projectId'])
        .orWhere((b) => b.whereNull('s.projectId').whereNull('c.projectId')),
    )
    .where((q) =>
      q
        .whereRaw('?? = ??', ['i.assistantId', 'c.assistantId'])
        .orWhere((b) => b.whereNull('i.assistantId').whereNull('c.assistantId')),
    )
    .where('m.role', 'user')
    .modify(authorizedMemoryConversation, requireRecall);
}

export function writableSources(db: Knex, historyDefault = true) {
  return identitySources(db)
    .modify((q) => {
      if (!historyDefault)
        q.whereExists(
          db('conversation_recall_preferences as permit')
            .whereRaw('?? = ??', ['permit.userId', 'i.userId'])
            .where('permit.enabled', true),
        );
    })
    .join('memory_learning as l', 'l.userId', 'i.userId')
    .where({ 'i.mode': 'learn', 'l.enabled': true })
    .whereRaw('?? = ??', ['a.consentRevision', 'i.revision'])
    .whereRaw('?? >= ??', ['s.observedAt', 'l.enabledSince']);
}
