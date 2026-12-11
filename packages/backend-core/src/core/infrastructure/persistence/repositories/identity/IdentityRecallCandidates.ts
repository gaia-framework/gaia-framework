import type { Knex } from 'knex';
import {
  PERSONAL_CONTEXT_SCOPE,
  type ContextScope,
} from '../../../../domain/models/projects/ContextScope.js';
import { identityEntries } from './IdentityEntryQuery.js';

/** Journal-only recall narrows source chunks before either ranking stage, including explicit shared lessons. */
export function restrictToJournal(
  query: Knex.QueryBuilder,
  db: Knex,
  input: {
    userId: string;
    identityAssistantId?: string | null;
    contextScope?: ContextScope;
  },
): void {
  if (input.identityAssistantId === undefined) return;
  const allowed = identityEntries(
    db,
    { userId: input.userId, assistantId: input.identityAssistantId },
    input.contextScope ?? PERSONAL_CONTEXT_SCOPE,
  )
    .join('conversation_recall_chunk_sources as hits', 'hits.messageId', 'e.messageId')
    .where('e.retired', false)
    .select('hits.chunkId');
  query.whereIn('c.id', allowed);
}
