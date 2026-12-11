import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import type {
  ReflectionTask,
  TendencyCandidate,
  ReflectionQueue,
} from '../../../../application/services/identity/IdentityReflection.js';
import type { ReflectionProposal } from '../../../../domain/models/identity/AdaptiveIdentity.js';
import { hashConversationRecallText } from '../../../../domain/services/conversation-recall/ConversationRecallPolicy.js';
import { sourceText } from '../memory/MemorySourceAdmission.js';
import { writableSources } from './AdaptiveSources.js';
import { identityEntries } from './IdentityEntryQuery.js';
import { insertProposals } from './InsertIdentityProposals.js';

export class KnexReflectionQueue implements ReflectionQueue {
  constructor(
    private readonly db: Knex,
    private readonly historyDefault = true,
  ) {}

  async claim(now: number, dailyLimit: number) {
    return this.db.transaction(async (tx) => {
      const utcDay = Math.floor(now / 86_400_000);
      const row = await writableSources(tx, this.historyDefault)
        .where('a.dueAt', '<=', now)
        .whereNotExists(
          tx('adaptive_usage as u')
            .whereRaw('?? = ??', ['u.userId', 'i.userId'])
            .where('u.utcDay', utcDay)
            .where('u.requests', '>=', dailyLimit),
        )
        .whereNotExists(
          tx('runs as pending')
            .whereRaw('?? = CAST(?? AS text)', ['pending.triggerMessageId', 'a.messageId'])
            .whereRaw('?? = ??', ['pending.conversationId', 's.conversationId'])
            .whereIn('pending.status', ['queued', 'running']),
        )
        .orderBy('a.priority', 'desc')
        .orderBy('a.dueAt')
        .orderBy('a.messageId')
        .forUpdate()
        .first(
          'i.userId',
          'i.assistantId',
          'i.id as identityId',
          'a.messageId',
          's.contentHash',
          'm.content',
          's.projectId',
          's.conversationId',
        );
      if (!row) return;
      const source = sourceText(row.content, true);
      const job = tx('adaptive_sources').where({ messageId: row.messageId });
      if (!source || hashConversationRecallText(source) !== row.contentHash) {
        await job.update({ lease: null, dueAt: null });
        return;
      }
      const key = { userId: row.userId, utcDay };
      await tx('adaptive_usage')
        .insert({ ...key, requests: 0 })
        .onConflict(['userId', 'utcDay'])
        .ignore();
      if (!(await tx('adaptive_usage').where(key).where('requests', '<', dailyLimit).increment('requests')))
        return;
      const lease = randomUUID();
      await job.update({ lease, dueAt: now + 90_000, priority: false, attempts: tx.raw('attempts + 1') });
      const project =
        row.projectId &&
        (await tx('projects').where({ id: row.projectId, userId: row.userId }).first('memoryMode'));
      // Cross-project wording is used solely by the comparison pass. It cannot enter a new journal entry.
      const comparisonCandidates: TendencyCandidate[] = (
        await identityEntries(
          tx,
          { userId: row.userId, assistantId: row.assistantId },
          {
            version: 1,
            projectId: row.projectId,
            mode: project?.memoryMode === 'project-only' ? 'project-only' : 'default',
          },
        )
          .where({ 'a.identityId': row.identityId, 'e.retired': false })
          .whereIn('e.kind', ['experience', 'preference', 'reflection', 'lesson'])
          .whereNot('e.author', 'shared')
          .whereNot('a.messageId', row.messageId)
          .orderBy('e.recordedAt', 'desc')
          .orderBy('e.id')
          .limit(64)
          .select(
            'e.id',
            'e.revision',
            'e.kind',
            'e.content',
            'e.evidence',
            'm.content as message',
            's.projectId',
            's.conversationId',
          )
      ).map(
        (
          candidate: TendencyCandidate & {
            message: unknown;
            projectId: string | null;
            conversationId: string;
          },
        ) => ({
          id: candidate.id,
          revision: candidate.revision,
          kind: candidate.kind,
          content: candidate.content,
          evidence: candidate.evidence,
          occasion: sourceText(candidate.message, true)?.slice(0, 1000),
          sameDestination: candidate.projectId === row.projectId,
          independentConversation: candidate.conversationId !== row.conversationId,
        }),
      );
      const reserveComparison = (candidates: readonly Pick<TendencyCandidate, 'id' | 'revision'>[]) =>
        this.db.transaction(async (check) => {
          if (!candidates.length || candidates.length > 16) return false;
          const current = await writableSources(check, this.historyDefault)
            .where({ 'a.messageId': row.messageId, 'a.identityId': row.identityId, 'a.lease': lease })
            .first('m.content', 's.contentHash');
          const text = current && sourceText(current.content, true);
          if (
            !current ||
            !text ||
            text !== source ||
            hashConversationRecallText(text) !== current.contentHash
          )
            return false;
          const location =
            row.projectId &&
            (await check('projects').where({ id: row.projectId, userId: row.userId }).first('memoryMode'));
          const permitted = await identityEntries(
            check,
            { userId: row.userId, assistantId: row.assistantId },
            {
              version: 1,
              projectId: row.projectId,
              mode: location?.memoryMode === 'project-only' ? 'project-only' : 'default',
            },
          )
            .where({ 'e.retired': false, 'a.identityId': row.identityId })
            .whereNot('e.author', 'shared')
            .whereIn(
              'e.id',
              candidates.map((candidate) => candidate.id),
            )
            .select('e.id', 'e.revision');
          const versions = new Map(
            permitted.map((item: Pick<TendencyCandidate, 'id' | 'revision'>) => [item.id, item.revision]),
          );
          if (!candidates.every((candidate) => versions.get(candidate.id) === candidate.revision))
            return false;
          return !!(await check('adaptive_usage')
            .where(key)
            .where('requests', '<', dailyLimit)
            .increment('requests'));
        });
      const actions = await tx('runs as r')
        .join('tool_invocations as v', 'v.runId', 'r.id')
        .where({
          'r.userId': row.userId,
          'r.conversationId': row.conversationId,
          'r.origin': 'interactive',
          'r.triggerMessageId': String(row.messageId),
          'v.conversationId': row.conversationId,
        })
        .orderBy('v.createdAt')
        .limit(8)
        .select('v.functionName', 'v.status');
      const reply = await tx('runs as r')
        .join('messages as reply', function () {
          this.on('r.resultMessageId', '=', tx.raw('CAST(?? AS text)', ['reply.id'])).andOn(
            'r.conversationId',
            '=',
            'reply.conversationId',
          );
        })
        .where({
          'r.userId': row.userId,
          'r.triggerMessageId': row.messageId,
          'r.origin': 'interactive',
          'r.conversationId': row.conversationId,
          'r.status': 'completed',
          'reply.role': 'assistant',
        })
        .first('reply.content');
      const assistantReply = reply && sourceText(reply.content)?.slice(0, 2000);
      return {
        assistantReply,
        messageId: row.messageId,
        userId: row.userId,
        lease,
        source,
        actions,
        comparisonCandidates,
        reserveComparison,
      };
    });
  }

  async finish(task: ReflectionTask, proposals: ReflectionProposal[], now: number) {
    return this.db.transaction(async (tx) => {
      const row = await writableSources(tx, this.historyDefault)
        .where({ 'a.messageId': task.messageId, 'a.lease': task.lease })
        .forUpdate()
        .first('m.content', 's.contentHash');
      const current = row && sourceText(row.content, true);
      if (!current || current !== task.source || hashConversationRecallText(current) !== row.contentHash)
        return 0;
      const compared = proposals.map((item) => {
        const target = item.corroborates;
        if (
          !target ||
          task.comparisonCandidates?.some((row) => row.id === target.id && row.revision === target.revision)
        )
          return item;
        const { corroborates: _unavailable, ...rest } = item;
        return rest;
      });
      const accepted = await insertProposals(tx, task.messageId, compared, current, now, true);
      await tx('adaptive_sources')
        .where({ messageId: task.messageId, lease: task.lease })
        .update({ lease: null, dueAt: null });
      return accepted;
    });
  }

  async retry(task: ReflectionTask, now: number) {
    const query = this.db('adaptive_sources').where({ messageId: task.messageId, lease: task.lease });
    const row = await query.clone().first('attempts');
    if (row)
      await query.update({ lease: null, dueAt: row.attempts >= 6 ? null : now + 1000 * 2 ** row.attempts });
  }
}
