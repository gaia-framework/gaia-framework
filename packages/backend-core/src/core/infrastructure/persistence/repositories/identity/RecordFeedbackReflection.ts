import { hashConversationRecallText } from '../../../../domain/services/conversation-recall/ConversationRecallPolicy.js';
import { sourceText } from '../memory/MemorySourceAdmission.js';
import { insertProposals } from './InsertIdentityProposals.js';
import type { Knex } from 'knex';
import { v5 as uuid } from 'uuid';
import type { ConfigService } from '@gaia-framework/config';
import { writableSources } from './AdaptiveSources.js';

export interface FeedbackReflection {
  userId: string;
  assistantId: string | null;
  projectId: string | null;
  itemId: string;
  at: number;
  record?: { messageId: string; conversationId: string; excerpt: string; content: string };
}

// One entry per reviewed decision. No synthetic conversation, repeated prompts,
// model call, capability grant or invented quote. The owner can edit, retire or
// forget this reflection like any other journal entry.
export async function recordFeedbackReflection(
  tx: Knex.Transaction,
  event: FeedbackReflection,
  config: ConfigService,
) {
  const { userId, assistantId, projectId, record, at } = event;
  const id = uuid('gaia/insights/' + userId + '/' + event.itemId, uuid.URL);
  if (!record) {
    // An owner edit is an independent assertion. Undo only the automatic entry.
    await tx('adaptive_entries').where({ id, author: 'identity', revision: 1 }).delete();
    return;
  }
  if (
    !config.getOptionalBoolean('adaptiveIdentity.enabled') ||
    config.getOptionalBoolean('adaptiveIdentity.shadow') ||
    config.getOptionalBoolean('conversationRecall.enabled') === false ||
    config.getOptionalBoolean('memory.consolidation.shadow') ||
    !config.getOptionalBoolean('memory.consolidation.enabled')
  )
    return;
  const { messageId, conversationId, excerpt, content } = record;
  const source = await writableSources(
    tx,
    config.getOptionalBoolean('conversationRecall.userDefaultEnabled') ?? true,
  )
    .where({
      'i.userId': userId,
      'i.assistantId': assistantId,
      's.projectId': projectId,
      'a.messageId': messageId,
      's.conversationId': conversationId,
    })
    .forUpdate()
    .first('m.content', 's.contentHash');
  const text = source && sourceText(source.content, true);
  if (!text || hashConversationRecallText(text) !== source.contentHash) return;
  await insertProposals(
    tx,
    messageId,
    [{ kind: 'reflection', content, evidence: excerpt }],
    text,
    at,
    false,
    id,
  );
}
