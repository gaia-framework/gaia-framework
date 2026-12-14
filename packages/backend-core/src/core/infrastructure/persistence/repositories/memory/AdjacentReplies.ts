import type { Knex } from 'knex';
import type { MemoryFollowUp } from '../../../../domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import { hashConversationRecallText } from '../../../../domain/services/conversation-recall/ConversationRecallPolicy.js';
import { sourceText } from './MemorySourceAdmission.js';

type Row = {
  statementId: string;
  conversationId: string;
  statement: unknown;
  statementHash: string;
  question: unknown;
  nextCaption: unknown;
  answerId: string;
  answer: unknown;
  answerHash: string;
  observedAt: number | string;
};

function checked(row: Row): MemoryFollowUp[] {
  const statement = sourceText(row.statement, true);
  const answer = sourceText(row.answer, true);
  const question = sourceText(row.question, true);
  const nextCaption = row.nextCaption == null ? null : sourceText(row.nextCaption, true);
  if (row.nextCaption != null && (!nextCaption || nextCaption.length > 80)) return [];
  if (!statement || !answer || !question || question.length > 100 || answer.length > 80) return [];
  if (
    hashConversationRecallText(statement) !== row.statementHash ||
    hashConversationRecallText(answer) !== row.answerHash
  )
    return [];
  return [
    {
      statementId: row.statementId,
      conversationId: row.conversationId,
      statement,
      question,
      ...(nextCaption ? { nextCaption } : {}),
      answerId: row.answerId,
      answer,
      observedAt: Number(row.observedAt),
    },
  ];
}

// One bounded, read-only snapshot. Both owner turns must still be admitted
// memory sources. A skipped sequence or a different voice session breaks the link.
export async function adjacentReplies(
  db: Knex,
  eligible: () => Knex.QueryBuilder,
  ids: string[],
): Promise<MemoryFollowUp[]> {
  if (!ids.length || ids.length > 300) return [];
  const answers = eligible()
    .select(
      's.conversationId',
      's.messageId',
      's.contentHash',
      's.observedAt',
      'm.sequence',
      'm.realtimeSessionId',
      'm.content',
    )
    .as('r');
  const rows: Row[] = await eligible()
    .whereIn('s.messageId', ids)
    .join('messages as q', 'q.conversationId', 's.conversationId')
    .join(answers, function () {
      this.on('r.conversationId', 's.conversationId').andOn(
        db.raw('?? BETWEEN ?? + 2 AND ?? + 3', ['r.sequence', 'm.sequence', 'm.sequence']),
      );
    })
    // Some speech providers finalize a brief acknowledgement separately.
    // Only a second consecutive assistant caption in this call may intervene.
    .leftJoin('messages as extra', function () {
      this.on('extra.conversationId', 'q.conversationId')
        .andOn('extra.realtimeSessionId', 'q.realtimeSessionId')
        .andOn('extra.role', 'q.role')
        .andOn(db.raw('?? = ?? + 1', ['extra.sequence', 'q.sequence']))
        .andOn(db.raw('?? = ?? + 1', ['r.sequence', 'extra.sequence']));
    })
    .where('q.role', 'assistant')
    .whereRaw('?? = ?? + 1', ['q.sequence', 'm.sequence'])
    .where((reply) => reply.whereRaw('?? = ?? + 2', ['r.sequence', 'm.sequence']).orWhereNotNull('extra.id'))
    .where((outer) =>
      outer
        .where((text) =>
          text
            .whereNull('m.realtimeSessionId')
            .whereNull('q.realtimeSessionId')
            .whereNull('r.realtimeSessionId'),
        )
        .orWhere((voice) =>
          voice
            .whereRaw('?? = ??', ['m.realtimeSessionId', 'q.realtimeSessionId'])
            .whereRaw('?? = ??', ['m.realtimeSessionId', 'r.realtimeSessionId']),
        ),
    )
    .select(
      's.messageId as statementId',
      's.conversationId',
      's.contentHash as statementHash',
      'm.content as statement',
      'q.content as question',
      'r.messageId as answerId',
      'r.content as answer',
      'extra.content as nextCaption',
      'r.contentHash as answerHash',
      'r.observedAt',
    )
    .limit(ids.length);
  return rows.flatMap(checked);
}
