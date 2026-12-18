import {scheduleChange,scheduledSubject} from '../../../../domain/models/memories/CommitmentChange.js';
import { mayCaptureIdentity } from '../identity/IdentityCapturePolicy.js';
import { authorizedMemoryConversation, sourceText, openRealtimeSpeech, captureRealtimeSpeech } from './MemorySourceAdmission.js';
import { computeMemoryContentHash } from '../../../../domain/services/memory/MemoryPolicy.js';
import {
  mayReplace,
  commitmentSubject,
  explicitOutcome,
  temporalReference,
  sameMemoryEnvironment,
  sharesMemorySubject,
} from '../../../../domain/models/memories/ConsolidatedMemory.js';
import { storedEvidenceNeighbors } from './storedEvidenceNeighbors.js';
import { adjacentReplies } from './AdjacentReplies.js';
import { announceMemoryWork } from './MemoryWorkNotification.js';
import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@gaia-framework/config';
import { inject, injectable, optional } from 'inversify';
import type { Knex } from 'knex';
import type {
  LearnedMemory,
  MemoryClaim,
  MemoryEvidence,
  MemoryActionKind,
  MemoryActionLink,
} from '../../../../domain/models/memories/ConsolidatedMemory.js';
import type { CognitiveMemoryStore, RealtimeSpeechPermit, FinalCallerTranscript } from '../../../../domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import type { ContextScope } from '../../../../domain/models/projects/ContextScope.js';
import {
  hashConversationRecallText,
} from '../../../../domain/services/conversation-recall/ConversationRecallPolicy.js';
import { applyContextScope } from '../../dao/knex/ContextScopeQuery.js';
import { readDatabaseTimestamp } from '../../dao/knex/DatabaseTimestamp.js';
import CoreTypes from '../../../di/types.js';

const STOP_WORDS = new Set([
  'the',
  'was',
  'were',
  'what',
  'did',
  'that',
  'and',
  'for',
  'how',
  'with',
  'have',
  'does',
  'still',
  'need',
  'which',
  'from',
  'are',
  'this',
  'our',
  'you',
  'about',
  'memory',
]);

interface CallerEntry {
  messageId: string;
  conversationId: string;
  sequence: number | string | null;
  realtimeSessionId: string | null;
  realtimeEntryId: string | null;
}

function previousSequence(row: CallerEntry): number | undefined {
  const sequence = Number(row.sequence);
  if (!row.realtimeSessionId || !row.realtimeEntryId || !Number.isSafeInteger(sequence) || sequence < 1)
    return;
  return sequence - 1;
}

// A qualifier such as "what if" may have no words in common with the next
// caption. Preserve adjacency before the relevance sort and evidence limit.
function prioritizePreviousCaller(q: Knex.QueryBuilder, row: CallerEntry & { observedAt: number | string }) {
  const sequence = previousSequence(row);
  if (sequence === undefined) {
    q.whereNull('s.availableAt');
    return;
  }
  // The lease queue breaks timestamp ties by UUID. An authorized adjacent
  // caption in the same millisecond may still be queued behind this one.
  const adjacent = {
    's.conversationId': row.conversationId,
    'm.realtimeSessionId': row.realtimeSessionId,
    'm.sequence': sequence,
  };
  q.where((available) => available.whereNull('s.availableAt').orWhere({ ...adjacent, 's.observedAt': row.observedAt }));
  q.orderByRaw('CASE WHEN ?? = ? AND ?? = ? AND ?? = ? THEN 0 ELSE 1 END', Object.entries(adjacent).flat());
}

function previousCaller(row: CallerEntry, recent: CallerEntry[]) {
  const sequence = previousSequence(row);
  if (sequence === undefined) return;
  return recent.find(
    (candidate) =>
      candidate.conversationId === row.conversationId &&
      candidate.realtimeSessionId === row.realtimeSessionId &&
      candidate.realtimeEntryId &&
      candidate.realtimeEntryId !== row.realtimeEntryId &&
      candidate.sequence != null &&
      Number(candidate.sequence) === sequence,
  )?.messageId;
}

// Rank within the authorized destination before applying the model's evidence budget.
function relevantFirst(q: Knex.QueryBuilder, column: string, text: string) {
  const terms = [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])]
    .filter((t) => t.length > 2 && !STOP_WORDS.has(t))
    .sort((a, b) => b.length - a.length)
    .slice(0, 16);
  if (terms.length)
    q.orderByRaw(
      '(' +
        terms.map(() => '(CASE WHEN LOWER(CAST(?? AS TEXT)) LIKE ? THEN 1 ELSE 0 END)').join('+') +
        ') DESC',
      terms.flatMap((t) => [column, '%' + t + '%']),
    );
}
const preferencePrefixes = [
          'i prefer ',
          'i always prefer ',
          'my preference is ',
          'prefers ',
          'user prefers ',
          'the user prefers ',
        ];

@injectable()
export class KnexCognitiveMemoryStore implements CognitiveMemoryStore {
  constructor(
    @inject(CoreTypes.KnexClient) private readonly db: Knex,
    @inject(CoreTypes.ConfigService) @optional() private readonly config?: ConfigService,
  ) {}

  openRealtimeSpeech(userId: string, conversationId: string) {
    return this.db.transaction(tx => openRealtimeSpeech(tx,userId,conversationId));
  }

  async captureRealtimeSpeech(permit: RealtimeSpeechPermit,
    source: FinalCallerTranscript) {
    if (await this.db.transaction(async tx => captureRealtimeSpeech(tx, permit, source,
      await mayCaptureIdentity(tx, this.config, permit.userId)))) announceMemoryWork(this.db);
  }

  async chatDefault(userId: string) {
    return !!(await this.db('memory_chat_defaults').where({ userId }).first('fresh'))?.fresh;
  }

  async setChatDefault(userId: string, fresh: boolean) {
    await this.db('memory_chat_defaults').insert({ userId, fresh }).onConflict('userId').merge({ fresh });
  }

  async privateChat(userId: string, conversationId: string) {
    const query = this.db('conversations as c').where({ 'c.id': conversationId, 'c.userId': userId });
    authorizedMemoryConversation(query, false);
    return Boolean(await query.first('c.id'));
  }

  async canLearnFrom(userId: string, conversationId: string) {
    const query = this.db('conversations as c')
      .join('memory_learning as p', 'p.userId', 'c.userId')
      .where({ 'c.id': conversationId, 'c.userId': userId, 'p.enabled': true });
    authorizedMemoryConversation(query);
    return Boolean(await query.first('c.id'));
  }

  adjacentReplies(userId: string, statementIds: string[]) {
    const eligible = () => this.sources(this.db).where({ 's.userId': userId, 's.allowSupport': true });
    return adjacentReplies(this.db, eligible, statementIds);
  }

  async learning(userId: string) {
    return !!(await this.db('memory_learning').where({ userId }).first('enabled'))?.enabled;
  }

  async setLearning(userId: string, enabled: boolean) {
    await this.db.transaction(async (tx) => {
      const now = Date.now();
      await tx('memory_learning')
        .insert({ userId, enabled, enabledSince: now })
        .onConflict('userId')
        .ignore();
      const row = await tx('memory_learning').where({ userId }).forUpdate().first();
      if (!!row.enabled !== enabled) {
        await tx('memory_learning').where({ userId }).update({ enabled, enabledSince: now });
      }
      if (!enabled) await tx('memory_sources').where({ userId }).whereNotNull('availableAt').delete();
    });
  }

  // Check the entire live open set in the same project and assistant. A
  // cancellation or move never follows a fuzzy match, a hidden chat, or an
  // earlier match if another candidate appeared while extraction was running.
  private async changeTarget(
    tx: Knex,
    owner: { userId: string; projectId: string | null; conversationId: string },
    text: string,
  ) {
    const change = scheduleChange(text);
    if (!change) return;
    const chat = await tx('conversations')
      .where({ id: owner.conversationId, userId: owner.userId })
      .first('assistantId');
    if (!chat) return;
    const open = await this.sources(tx)
      .join('learned_memories as l', 'l.messageId', 's.messageId')
      .where({
        's.userId': owner.userId,
        's.projectId': owner.projectId,
        'c.assistantId': chat.assistantId,
        'l.kind': 'prospective',
        'l.state': 'open',
      })
      .whereNull('l.supersededAt')
      .modify((q) => this.withAccessibleSupport(q, tx, owner.userId))
      .select('l.id', 'l.quote');
    const matching = open.filter((row: { quote: string }) => scheduledSubject(row.quote) === change.subject);
    return matching.length === 1 ? (matching[0].id as string) : undefined;
  }

  private sources(tx: Knex) {
    return tx('memory_sources as s')
      .join('conversations as c', 'c.id', 's.conversationId')
      .join('messages as m', 'm.id', 's.messageId')
      .whereRaw('?? = ??', ['c.userId', 's.userId'])
      .whereRaw('?? = ??', ['m.conversationId', 'c.id'])
      .where('m.role', 'user')
      .modify(authorizedMemoryConversation)
      .whereNotExists(
        tx('memory_assertions as a')
          .where('a.revoked', true)
          .whereRaw('?? = ??', ['a.userId', 's.userId'])
          .whereRaw('?? = ??', ['a.messageId', 's.messageId']),
      )
      .where((q) =>
        q
          .whereRaw('?? = ??', ['c.projectId', 's.projectId'])
          .orWhere((n) => n.whereNull('c.projectId').whereNull('s.projectId')),
      );
  }

  private withAccessibleSupport(q: Knex.QueryBuilder, db: Knex, userId: string) {
    q.whereNotExists(
      db('memory_support as ms')
        .whereRaw('?? = ??', ['ms.memoryId', 'l.id'])
        .whereNotIn(
          'ms.sourceId',
          this.sources(db).where({ 's.userId': userId, 's.allowSupport': true }).select('s.messageId'),
        ),
    );
  }

  // Read terminal execution state from its owner. Only an admitted human turn can expose its Run.
  // A completed execution does not establish success of a physical action or complete a commitment.
  async runReceipts(userId: string, scope: ContextScope, query?: string) {
    const trigger = this.db.raw('CAST(?? AS TEXT)', ['s.messageId']);
    const q = this.sources(this.db)
      .join('runs as r', function () {
        this.on('r.conversationId', '=', 's.conversationId')
          .andOn('r.userId', '=', 's.userId')
          .andOn('r.triggerMessageId', '=', trigger);
      })
      .where({ 's.userId': userId, 's.allowSupport': true, 'r.origin': 'interactive' })
      .modify((q) => applyContextScope(q, 's.projectId', userId, scope))
      .whereIn('r.status', ['completed', 'failed', 'cancelled'])
      .whereNotNull('r.completedAt');
    if (query?.trim()) {
      const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])]
        .filter((t) => t.length > 2 && !STOP_WORDS.has(t))
        .slice(0, 12);
      if (!terms.length) return [];
      q.where((b) =>
        terms.forEach((t) => b.orWhereRaw('LOWER(CAST(?? AS TEXT)) LIKE ?', ['m.content', '%' + t + '%'])),
      );
    }
    const rows: {
      runId: string;
      messageId: string;
      conversationId: string;
      status: string;
      completedAt: Date | string;
    }[] = await q
      .orderBy('r.completedAt', 'desc')
      .orderBy('r.id')
      .limit(10)
      .select('r.id as runId', 's.conversationId', 's.messageId', 'r.status', 'r.completedAt');
    return rows.map((r) => ({
      runId: String(r.runId),
      messageId: String(r.messageId),
      conversationId: String(r.conversationId),
      status: String(r.status),
      at: readDatabaseTimestamp(r.completedAt).toISOString(),
    }));
  }

  async explicitPreferences(
    userId: string,
    scope: ContextScope,
    query?: string,
  ): ReturnType<CognitiveMemoryStore['explicitPreferences']> {
    const q = this.db('eligible_memories as f')
      .where('f.userId', userId)
      .modify((q) => applyContextScope(q, 'f.projectId', userId, scope))
      .where((b) => {
        for (const prefix of preferencePrefixes)
          b.orWhereRaw('LOWER(??) LIKE ?', ['f.content', prefix + '%']);
      });
    if (query?.trim()) {
      const terms =
        query
          .toLowerCase()
          .match(/[\p{L}\p{N}]+/gu)
          ?.filter((w) => !STOP_WORDS.has(w))
          .slice(0, 12) ?? [];
      if (terms.length)
        q.where((b) => terms.forEach((t) => b.orWhereRaw('LOWER(??) LIKE ?', ['f.content', '%' + t + '%'])));
    }
    return q
      .orderBy('f.updatedAt', 'desc')
      .orderBy('f.id')
      .limit(10)
      .select('f.id', 'f.content', 'f.projectId', 'f.sourceConversationId');
  }

  async prioritize(userId: string, projectId: string | null, now: number) {
    const ids = this.sources(this.db)
      .join('memory_learning as prefs', 'prefs.userId', 's.userId')
      .where({ 's.userId': userId, 's.projectId': projectId, 'prefs.enabled': true })
      .whereNull('s.token')
      .where('s.attempts', '<', 5)
      .where('s.availableAt', '<=', now)
      .orderBy('s.observedAt')
      .orderBy('s.messageId')
      .limit(16)
      .select('s.messageId');
    const queued = await this.db('memory_sources').whereIn('messageId', ids).update({ priority: true });
    if (queued) announceMemoryWork(this.db);
    return queued;
  }

  async lease(now: number, dailyLimit = 100, useStoredEmbeddings = false): Promise<MemoryEvidence | null> {
    return this.db.transaction(async (tx) => {
      const q = this.sources(tx)
        .join('memory_learning as p', 'p.userId', 's.userId')
        .where('p.enabled', true)
        .whereNotExists(
          tx
            .from(this.sources(tx).select('s.*').as('older'))
            .select('older.messageId')
            .whereRaw('?? = ??', ['older.userId', 's.userId'])
            .whereRaw("COALESCE(??, '') = COALESCE(??, '')", ['older.projectId', 's.projectId'])
            .whereNotNull('older.availableAt')
            .where((b) =>
              b
                .whereRaw('?? < ??', ['older.observedAt', 's.observedAt'])
                .orWhere((n) =>
                  n
                    .whereRaw('?? = ??', ['older.observedAt', 's.observedAt'])
                    .whereRaw('?? < ??', ['older.messageId', 's.messageId']),
                ),
            ),
        )
        .where('s.availableAt', '<=', now)
        .orderBy('s.priority', 'desc')
        .orderBy('s.availableAt')
        .orderBy('s.messageId')
        .select('s.*', 'm.content', 'm.sequence', 'm.realtimeSessionId', 'm.realtimeEntryId');
      if (tx.client.config.client === 'pg') q.forUpdate('s').skipLocked();
      const row = await q.first();
      if (!row) return null;
      const text = sourceText(row.content, true);
      if (!text || hashConversationRecallText(text) !== row.contentHash || row.attempts >= 5) {
        await tx('memory_sources')
          .where({ messageId: row.messageId })
          .update({ availableAt: null, token: null });
        return null;
      }
      const day = Math.floor(now / 86400000);
      await tx('memory_consolidation_usage')
        .insert({ userId: row.userId, day, requests: 0 })
        .onConflict(['userId', 'day'])
        .ignore();
      const budget = await tx('memory_consolidation_usage')
        .where({ userId: row.userId, day })
        .where('requests', '<', dailyLimit)
        .increment('requests');
      if (!budget) {
        await tx('memory_sources')
          .where({ messageId: row.messageId })
          .update({ availableAt: (day + 1) * 86400000, token: null });
        return null;
      }
      const token = randomUUID();
      await tx('memory_sources')
        .where({ messageId: row.messageId })
        .update({ token, attempts: row.attempts + 1, availableAt: now + 120000 });
      const destination = this.sources(tx)
        .where({ 's.userId': row.userId, 's.projectId': row.projectId, 's.allowSupport': true })
        .where('s.observedAt', '<=', Number(row.observedAt));
      const neighbors = useStoredEmbeddings ? await storedEvidenceNeighbors(destination, row.messageId) : [];
      const promoteNeighbors = (q: Knex.QueryBuilder) => {
        if (neighbors.length)
          q.orderByRaw('CASE WHEN ?? IN (' + neighbors.map(() => '?').join(',') + ') THEN 0 ELSE 1 END', [
            's.messageId',
            ...neighbors,
          ]);
      };
      const target = await this.changeTarget(tx, row, text);
      const outcomeKeys = [...new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(text)]
        .map((s) => s.segment.trim())
        .filter((s) => explicitOutcome(s))
        .map(commitmentSubject)
        .filter((s): s is string => !!s)
        .slice(0, 12)
        .map(hashConversationRecallText);
      const prior = await this.sources(tx)
        .join('learned_memories as l', 'l.messageId', 's.messageId')
        .where({ 's.userId': row.userId, 's.projectId': row.projectId })
        .whereNull('l.supersededAt')
        .whereNot('l.state', 'uncertain')
        .where('s.observedAt', '<=', Number(row.observedAt))
        .modify((q) => this.withAccessibleSupport(q, tx, row.userId))
        .modify((q) => {
          if (target) q.orderByRaw('CASE WHEN ?? = ? THEN 0 ELSE 1 END', ['l.id', target]);
          if (outcomeKeys.length)
            q.orderByRaw(
              'CASE WHEN ?? = ? AND ?? IN (' + outcomeKeys.map(() => '?').join(',') + ') THEN 0 ELSE 1 END',
              ['l.state', 'open', 'l.commitmentKey', ...outcomeKeys],
            );
        })
        .modify(promoteNeighbors)
        .modify((q) => relevantFirst(q, 'l.quote', text))
        .select('l.*', 's.conversationId', 's.projectId', 's.observedAt')
        .orderBy('s.observedAt', 'desc')
        .orderBy('l.id')
        .limit(16);
      const recent = await this.sources(tx)
        .where({ 's.userId': row.userId, 's.projectId': row.projectId, 's.allowSupport': true })
        .whereNot('s.messageId', row.messageId)
        .where('s.observedAt', '<=', Number(row.observedAt))
        .modify((q) => prioritizePreviousCaller(q, row))
        .modify(promoteNeighbors)
        .modify((q) => relevantFirst(q, 'm.content', text))
        .select('s.messageId', 's.conversationId', 's.observedAt', 'm.content',
          'm.sequence', 'm.realtimeSessionId', 'm.realtimeEntryId')
        .orderBy('s.observedAt', 'desc')
        .limit(6);
      const precedingCallerId = previousCaller(row, recent);
      const sources = recent.flatMap(
        (r: { content: unknown; messageId: string; conversationId: string; observedAt: number | string }) => {
          const t = sourceText(r.content, true);
          return t
            ? [
                {
                  messageId: r.messageId,
                  conversationId: r.conversationId,
                  observedAt: Number(r.observedAt),
                  text: t.slice(0, 1600),
                },
              ]
            : [];
        },
      );
      const saved = await tx('eligible_memories as f')
        .leftJoin('memory_assertion_versions as v', 'v.memoryId', 'f.id')
        .where({ 'f.userId': row.userId, 'f.projectId': row.projectId })
        .where('updatedAt', '<=', new Date(Number(row.observedAt)))
        .modify((q) => relevantFirst(q, 'f.content', text))
        .orderBy('updatedAt', 'desc')
        .orderBy('id')
        .limit(16)
        .select('f.id', 'f.content', 'f.contentHash', tx.raw('COALESCE(??, 0) AS version', ['v.version']));
      return {
        saved,
        sources,
        ...(precedingCallerId && { precedingCallerId }),
        userId: row.userId,
        conversationId: row.conversationId,
        projectId: row.projectId,
        messageId: row.messageId,
        token,
        text,
        observedAt: Number(row.observedAt),
        prior: prior.map((r: LearnedMemory) => ({ ...r, observedAt: Number(r.observedAt) })),
      };
    });
  }

  async finish(e: MemoryEvidence, items: MemoryClaim[], now: number, shadow = false) {
    return this.db.transaction(async (tx) => {
      const p = await tx('memory_learning').where({ userId: e.userId, enabled: true }).forUpdate().first();
      if (!p) return false;
      const row = await this.sources(tx)
        .where({ 's.messageId': e.messageId, 's.token': e.token, 's.userId': e.userId })
        .where('s.availableAt', '>', now)
        .first('m.content');
      if (!row || sourceText(row.content, true) !== e.text) return false;
      const updated = await tx('memory_sources')
        .where({ messageId: e.messageId, token: e.token })
        .update({ token: null, availableAt: null });
      if (!updated) return false;
      if (shadow) {
        await tx('memory_shadow_decisions').insert({
          messageId: e.messageId,
          proposals: JSON.stringify(
            items.map((i) => ({
              kind: i.kind,
              state: i.state,
              quoteHash: hashConversationRecallText(i.quote),
              supportCount: i.support?.length ?? 0,
            })),
          ),
          createdAt: now,
        });
        return true;
      }
      const amendment = scheduleChange(e.text);
      const target = amendment ? await this.changeTarget(tx, e, e.text) : undefined;
      for (const item of items) {
        if (
          amendment &&
          item.kind === 'prospective' &&
          (!target || item.previousId !== target || item.state !== amendment.state || item.quote !== e.text.trim())
        ) continue;
        const { support = [], replaceSavedId: proposedSavedId, ...claim } = item;
        let replaceSavedId = proposedSavedId;
        let remaining: string | null = null;
        let authorizedSupport = true;
        for (const link of support) {
          const q = this.sources(tx).where({
            's.messageId': link.messageId,
            's.userId': e.userId,
            's.projectId': e.projectId,
            's.allowSupport': true,
          });
          if (tx.client.config.client === 'pg') q.forShare('s');
          const r = await q.first('m.content');
          if (!r || !sourceText(r.content, true)?.includes(link.quote)) {
            authorizedSupport = false;
            break;
          }
        }
        if (!authorizedSupport) continue;
        if (item.state === 'uncertain') {
          if (!['semantic', 'user_model'].includes(item.kind)) continue;
          // Retain the owner's actual uncertainty separately. Never use a dispute to end or replace a fact.
          const prior =
            item.previousId && e.prior.find((r) => r.id === item.previousId && r.kind === item.kind);
          const saved = replaceSavedId && e.saved.find((r) => r.id === replaceSavedId);
          const same = (priorText: string) =>
            sameMemoryEnvironment(priorText, item.quote) && sharesMemorySubject(priorText, item.quote);
          const currentPrior =
            prior &&
            same(prior.quote) &&
            (await this.sources(tx)
              .join('learned_memories as l', 'l.messageId', 's.messageId')
              .where({ 's.userId': e.userId, 's.projectId': e.projectId, 'l.id': prior.id })
              .whereNull('l.supersededAt')
              .modify((q) => this.withAccessibleSupport(q, tx, e.userId))
              .first('l.id'));
          const currentSaved =
            saved &&
            same(saved.content) &&
            (await tx('eligible_memories')
              .where({
                id: saved.id,
                userId: e.userId,
                projectId: e.projectId,
                contentHash: saved.contentHash,
              })
              .first('id'));
          if (currentPrior || currentSaved)
            await tx('learned_memories').insert({
              id: randomUUID(),
              messageId: e.messageId,
              kind: item.kind,
              state: 'uncertain',
              quote: item.quote,
              verification: '',
              previousId: currentPrior?.id ?? null,
              conflictSavedId: currentSaved?.id ?? null,
              recordedAt: now,
            });
          continue;
        }
        // Repeated independent assertions add evidence to the same fact without creating a new belief.
        if (
          !replaceSavedId &&
          (item.kind === 'semantic' || (item.kind === 'user_model' && item.state === 'stated'))
        ) {
          const same = await this.sources(tx)
            .join('learned_memories as l', 'l.messageId', 's.messageId')
            .where({
              's.userId': e.userId,
              's.projectId': e.projectId,
              'l.kind': item.kind,
              'l.state': item.state,
              'l.quote': item.quote,
            })
            .whereNull('l.supersededAt')
            .whereNot('s.messageId', e.messageId)
            .modify((q) => this.withAccessibleSupport(q, tx, e.userId))
            .orderBy('l.recordedAt', 'asc')
            .orderBy('l.id')
            .first('l.id');
          if (same && (!item.previousId || item.previousId === same.id)) {
            await tx('memory_corroborations')
              .insert({ memoryId: same.id, sourceId: e.messageId, quote: item.quote })
              .onConflict(['memoryId', 'sourceId'])
              .ignore();
            continue;
          }
        }
        if (replaceSavedId) {
          const previous = e.saved.find((s) => s.id === replaceSavedId);
          const prior = e.prior.find((p) => p.id === item.previousId);
          if (
            !previous ||
            !['semantic', 'user_model'].includes(item.kind) ||
            item.state === 'observed' ||
            previous.content === item.quote
          )
            replaceSavedId = null;
          else {
            const spans = [
              ...new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(previous.content),
            ]
              .map((x) => x.segment.trim())
              .filter(Boolean);
            if (spans.length > 1) {
              const matching = prior
                ? spans.filter((s) => s.toLowerCase() === prior.quote.toLowerCase())
                : [];
              if (matching.length === 1 && sameMemoryEnvironment(matching[0], item.quote))
                remaining = spans.filter((s) => s !== matching[0]).join(' ');
              else replaceSavedId = null;
            } else if (
              !sameMemoryEnvironment(previous.content, item.quote) ||
              !sharesMemorySubject(previous.content, item.quote)
            )
              replaceSavedId = null;
            if (replaceSavedId) {
              const current = await tx('memories')
                .where({ id: previous.id, userId: e.userId, projectId: e.projectId })
                .forUpdate()
                .first('id');
              const eligible = await tx('eligible_memories')
                .where({ id: previous.id, contentHash: previous.contentHash })
                .first('id');
              const assertion = await tx('memory_assertion_versions')
                .where({ memoryId: previous.id })
                .first('version');
              if (!current || !eligible || Number(assertion?.version ?? 0) !== Number(previous.version))
                continue;
            }
          }
        }
        const subject = item.kind === 'prospective' ? commitmentSubject(item.quote) : null;
        if (!amendment && subject && item.previousId && explicitOutcome(item.quote)) {
          const candidates = await this.sources(tx)
            .join('learned_memories as l', 'l.messageId', 's.messageId')
            .where({
              's.userId': e.userId,
              's.projectId': e.projectId,
              'l.kind': 'prospective',
              'l.state': 'open',
              'l.commitmentKey': hashConversationRecallText(subject),
            })
            .whereNull('l.supersededAt')
            .modify((q) => this.withAccessibleSupport(q, tx, e.userId))
            .limit(2)
            .select('l.id');
          if (candidates.length && (candidates.length !== 1 || candidates[0].id !== item.previousId))
            continue;
        }
        const id = randomUUID();
        if (item.previousId) {
          const prior = e.prior.find((r) => r.id === item.previousId);
          if (
            item.state === 'observed' &&
            (!prior || prior.state !== 'observed' || prior.messageId === e.messageId)
          )
            continue;
          if (!prior || !mayReplace(prior, item, e.observedAt)) continue;
          const permitted = this.sources(tx)
            .join('learned_memories as l', 'l.messageId', 's.messageId')
            .where({ 's.userId': e.userId, 's.projectId': e.projectId, 'l.id': prior.id })
            .modify((q) => this.withAccessibleSupport(q, tx, e.userId))
            .select('s.messageId');
          const changed = await tx('learned_memories')
            .where({ id: prior.id, kind: item.kind, pinned: false, basis: 'owner_statement' })
            .whereNull('supersededAt')
            .whereIn('messageId', permitted)
            .update({ supersededAt: e.observedAt });
          if (!changed) continue;
          await tx('learned_memories')
            .where({ state: 'uncertain', previousId: prior.id })
            .whereNull('supersededAt')
            .update({ supersededAt: e.observedAt });
        }
        await tx('learned_memories').insert({
          ...claim,
          commitmentKey: subject ? hashConversationRecallText(subject) : null,
          messageId: e.messageId,
          id,
          recordedAt: now,
        });
        if (replaceSavedId) {
          await tx('memory_supersessions')
            .insert({
              memoryId: replaceSavedId,
              replacementId: id,
              supersededAt: e.observedAt,
              remaining,
              remainingHash: remaining ? computeMemoryContentHash(remaining) : null,
            })
            .onConflict('memoryId')
            .merge();
          await tx('learned_memories')
            .where({ state: 'uncertain', conflictSavedId: replaceSavedId })
            .whereNull('supersededAt')
            .update({ supersededAt: e.observedAt });
          const last = await tx('memory_revisions')
            .where({ memoryId: replaceSavedId })
            .orderBy('sequence', 'desc')
            .first('sequence');
          if (last)
            await tx('memory_revisions').where({ sequence: last.sequence }).update({ endedAt: e.observedAt });
          if (remaining)
            await tx('memory_revisions').insert({
              memoryId: replaceSavedId,
              content: remaining,
              recordedAt: new Date(now),
            });
        }
        if (item.previousId)
          await tx('memory_supersessions')
            .where({ replacementId: item.previousId })
            .update({ replacementId: id });
        if (support.length)
          await tx('memory_support').insert(
            support.map((link) => ({
              memoryId: id,
              sourceId: link.messageId,
              quote: link.quote,
              role: link.role,
            })),
          );
        if (item.previousId)
          await tx('memory_actions').where({ memoryId: item.previousId }).update({ memoryId: id });
      }
      return true;
    });
  }

  async retry(e: MemoryEvidence, now: number) {
    await this.db('memory_sources')
      .where({ messageId: e.messageId, token: e.token })
      .update({ token: null, availableAt: now + 300000 });
  }

  async list(
    userId: string,
    scope?: ContextScope,
    kind?: MemoryClaim['kind'],
    query?: string,
    history = false,
    messageIds?: readonly string[],
    state?: MemoryClaim['state'],
    linkedOnly?: boolean,
    page?: { limit: number; after?: { time: number; id: string } },
  ): Promise<LearnedMemory[]> {
    const q = this.sources(this.db)
      .join('learned_memories as l', 'l.messageId', 's.messageId')
      .where('s.userId', userId)
      .modify((q) => applyContextScope(q, 's.projectId', userId, scope));
    this.withAccessibleSupport(q, this.db, userId);
    if (linkedOnly) q.whereExists(this.db('memory_actions as a').whereRaw('?? = ??', ['a.memoryId', 'l.id']));
    if (messageIds) q.whereIn('s.messageId', [...messageIds].slice(0, 64));
    if (!history) {
      if (state !== 'uncertain') q.whereNot('l.state', 'uncertain');
      q.whereNull('l.supersededAt');
      const corroborated = this.sources(this.db)
        .join('learned_memories as earlier', 'earlier.messageId', 's.messageId')
        .whereRaw('?? = ??', ['earlier.id', 'l.previousId'])
        .where('earlier.state', 'observed')
        .select('earlier.id');
      q.where((n) => n.whereNot('l.state', 'observed').orWhereExists(corroborated));
    }
    if (kind) q.where('l.kind', kind);
    if (state) q.where('l.state', state);
    if (query?.trim()) {
      const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])]
        .filter((w) => w.length > 1 && !STOP_WORDS.has(w))
        .slice(0, 12);
      if (!words.length) return [];
      // Bind every term. Rank multi-part questions across old and recent records before limiting.
      const matches = words
        .map(() => '(CASE WHEN LOWER(??) LIKE ? OR LOWER(??) LIKE ? THEN 1 ELSE 0 END)')
        .join(' + ');
      const bindings = words.flatMap((w) => ['l.quote', '%' + w + '%', 'l.verification', '%' + w + '%']);
      q.whereRaw('(' + matches + ') > 0', bindings);
      if (!page) q.orderByRaw('(' + matches + ') DESC', bindings);
    }
    const after = page?.after;
    if (after)
      q.where((b) =>
        b
          .where('l.recordedAt', '<', after.time)
          .orWhere((n) => n.where('l.recordedAt', after.time).where('l.id', '>', after.id)),
      );
    if (!page) q.orderBy('l.pinned', 'desc');
    const rows = await q
      .select('l.*', 's.conversationId', 's.projectId', 's.observedAt')
      .orderBy('l.recordedAt', 'desc')
      .orderBy('l.id')
      .limit(page ? Math.min(101, Math.max(1, page.limit)) : 50);
    const support = rows.length
      ? await this.db('memory_support as ms')
          .join('memory_sources as s', 's.messageId', 'ms.sourceId')
          .whereIn(
            'ms.memoryId',
            rows.map((r: LearnedMemory) => r.id),
          )
          .select(
            'ms.memoryId',
            's.conversationId',
            's.observedAt',
            'ms.sourceId as messageId',
            'ms.role',
            'ms.quote',
          )
          .orderBy('s.observedAt')
          .orderBy('ms.sourceId')
      : [];
    if (rows.length) {
      const corroborations = await this.sources(this.db)
        .join('memory_corroborations as co', 'co.sourceId', 's.messageId')
        .where({ 's.userId': userId, 's.allowSupport': true })
        .whereIn(
          'co.memoryId',
          rows.map((r: LearnedMemory) => r.id),
        )
        .modify((q) => applyContextScope(q, 's.projectId', userId, scope))
        .select('co.memoryId', 's.conversationId', 's.observedAt', 's.messageId', 'co.quote')
        .orderBy('s.observedAt', 'desc')
        .limit(50);
      support.push(...corroborations.map((r: Record<string, unknown>) => ({ ...r, role: 'corroboration' })));
    }
    const links: (MemoryActionLink & { memoryId: string })[] = rows.length
      ? await this.db('memory_actions')
          .whereIn(
            'memoryId',
            rows.map((r: LearnedMemory) => r.id),
          )
          .select('memoryId', 'kind', 'status', 'resourceId')
      : [];
    const reminderIds = links.filter((a) => a.kind === 'reminder').map((a) => a.resourceId);
    if (reminderIds.length) {
      const ranked = this.db('task_delivery_attempts as da')
        .join('task_executions as ex', 'ex.id', 'da.taskExecutionId')
        .where('ex.userId', userId)
        .whereIn('ex.taskDefinitionId', reminderIds)
        .select(
          'ex.taskDefinitionId',
          'da.status',
          'da.id as receiptId',
          'da.updatedAt as receiptTime',
          this.db.raw('ROW_NUMBER() OVER (PARTITION BY ?? ORDER BY ?? DESC, ?? DESC) AS rn', [
            'ex.taskDefinitionId',
            'da.updatedAt',
            'da.id',
          ]),
        );
      const deliveries = await this.db
        .from(ranked.as('attempt'))
        .where('rn', 1)
        .select('taskDefinitionId', 'status', 'receiptId', 'receiptTime');
      for (const a of links) {
        const attempt = deliveries.find((d) => d.taskDefinitionId === a.resourceId);
        if (attempt) {
          a.deliveryStatus = attempt.status;
          a.deliveryReceipt = {
            id: attempt.receiptId,
            status: attempt.status,
            at: readDatabaseTimestamp(attempt.receiptTime).toISOString(),
          };
        }
      }
    }
    // Owning subsystems remain authoritative. A recorded check or execution never completes a commitment.
    for (const kind of ['watcher', 'workflow_draft'] as const) {
      const subset = links.filter((a) => a.kind === kind);
      if (!subset.length) continue;
      const ids = subset.map((a) => a.resourceId);
      const q =
        kind === 'watcher'
          ? this.db('watcher_checks as x')
              .join('watchers as w', 'w.id', 'x.watcherId')
              .where('w.userId', userId)
              .whereIn('x.watcherId', ids)
              .whereNotNull('x.completedAt')
              .select('x.id', 'x.status', 'x.watcherId as resourceId', 'x.completedAt as at')
          : this.db('workflow_executions as x')
              .where('x.userId', userId)
              .whereIn('x.workflowId', ids)
              .select('x.id', 'x.status', 'x.workflowId as resourceId', 'x.updatedAt as at');
      const ranked = this.db
        .from(q.as('result'))
        .select(
          '*',
          this.db.raw('ROW_NUMBER() OVER (PARTITION BY ?? ORDER BY ?? DESC, ?? DESC) AS rn', [
            'resourceId',
            'at',
            'id',
          ]),
        );
      const results = await this.db.from(ranked.as('checked')).where('rn', 1);
      for (const link of subset) {
        const r = results.find((r) => r.resourceId === link.resourceId);
        if (r) link.executionReceipt = { id: r.id, status: r.status, at: r.at };
      }
    }
    if (!rows.length) return [];
    // Receipt and evidence hydration span several statements. Recheck learned IDs and required
    // source access after those reads so a revocation during hydration drops the whole record.
    const stillCurrent = await q
      .clone()
      .clearSelect()
      .clearOrder()
      .whereIn(
        'l.id',
        rows.map((r: LearnedMemory) => r.id),
      )
      .pluck('l.id');
    const eligibleIds = new Set(stillCurrent);
    const witnessIds = support.filter((s) => s.role === 'corroboration').map((s) => s.messageId);
    const allowedWitnesses = new Set(
      witnessIds.length
        ? await this.sources(this.db)
            .where({ 's.userId': userId, 's.allowSupport': true })
            .whereIn('s.messageId', witnessIds)
            .modify((q) => applyContextScope(q, 's.projectId', userId, scope))
            .pluck('s.messageId')
        : [],
    );
    return rows
      .filter((row: LearnedMemory) => eligibleIds.has(row.id))
      .map((row: LearnedMemory) => ({
        id: row.id,
        kind: row.kind,
        state: row.state,
        quote: row.quote,
        recordedAt: Number(row.recordedAt),
        temporalReference: temporalReference(row.quote),
        verification: row.verification,
        previousId: row.previousId,
        basis: row.basis,
        messageId: row.messageId,
        conversationId: row.conversationId,
        projectId: row.projectId,
        support: support
          .filter(
            (link) =>
              link.memoryId === row.id &&
              (link.role !== 'corroboration' || allowedWitnesses.has(link.messageId)),
          )
          .map(({ memoryId: _id, ...link }) => ({ ...link, observedAt: Number(link.observedAt) })),
        pinned: !!row.pinned,
        actions: links
          .filter((a) => a.memoryId === row.id)
          .map(({ kind, status, resourceId, deliveryStatus, deliveryReceipt, executionReceipt }) => ({
            kind,
            status,
            resourceId,
            ...(deliveryStatus && { deliveryStatus }),
            ...(deliveryReceipt && { deliveryReceipt }),
            ...(executionReceipt && { executionReceipt }),
          })),
        observedAt: Number(row.observedAt),
        supersededAt: row.supersededAt === null ? null : Number(row.supersededAt),
      }));
  }

  async historicalFacts(userId: string, scope: ContextScope, query?: string, page?: {offset:number;limit:number;preferencesOnly?:boolean}) {
    const q = this.db('memory_revisions as r')
      .join('memories as m', 'm.id', 'r.memoryId')
      .where('m.userId', userId)
      .modify((q) => applyContextScope(q, 'm.projectId', userId, scope));
    if (page?.preferencesOnly) q.where(b => {
      for (const prefix of preferencePrefixes) b.orWhereRaw('LOWER(??) LIKE ?', ['r.content', prefix + '%']);
    });
    const terms =
      query
        ?.toLowerCase()
        .match(/[\p{L}\p{N}]+/gu)
        ?.filter((w) => !STOP_WORDS.has(w))
        .slice(0, 8) ?? [];
    if (terms.length)
      q.where((b) =>
        terms.forEach((word) => b.orWhereRaw('LOWER(??) LIKE ?', ['r.content', '%' + word + '%'])),
      );
    const rows = await q
      .select('r.memoryId as id', 'r.content', 'r.recordedAt', 'r.endedAt')
      .orderBy('r.sequence', 'desc').orderBy('r.memoryId')
      .offset(page?.offset ?? 0).limit(page ? Math.min(100,page.limit) : 10);
    return rows.map(
      (r: {
        id: string;
        content: string;
        recordedAt: Date | string | number;
        endedAt: number | string | null;
      }) => ({
        id: String(r.id),
        content: String(r.content),
        recordedAt: readDatabaseTimestamp(r.recordedAt).toISOString(),
        endedAt: r.endedAt == null ? null : Number(r.endedAt),
      }),
    );
  }

  async revisions(userId: string, id: string) {
    const rows = await this.db('memory_revisions as r')
      .join('memories as m', 'm.id', 'r.memoryId')
      .where({ 'm.id': id, 'm.userId': userId })
      .select('r.sequence', 'r.content', 'r.recordedAt')
      .orderBy('r.sequence', 'desc')
      .limit(50);
    return rows.map((row) => ({
      content: String(row.content),
      recordedAt: readDatabaseTimestamp(row.recordedAt).toISOString(),
      sequence: Number(row.sequence),
    }));
  }

  private eligibleAction(
    tx: Knex,
    userId: string,
    projectId: string | null,
    memoryId: string,
    kind: MemoryActionKind,
  ) {
    return this.sources(tx)
      .join('learned_memories as l', 'l.messageId', 's.messageId')
      .where({
        's.userId': userId,
        's.projectId': projectId,
        'l.id': memoryId,
        'l.kind': kind === 'workflow_draft' ? 'procedural' : 'prospective',
        'l.state': kind === 'workflow_draft' ? 'verified' : 'open',
      })
      .modify((q) => this.withAccessibleSupport(q, tx, userId))
      .whereNull('l.supersededAt');
  }

  async hasCreatedAction(
    userId: string,
    projectId: string | null,
    memoryId: string,
    kind: MemoryActionKind,
    fingerprint: string,
  ): Promise<boolean> {
    // Do not reserve a new action, recover a task or disclose another resource to prove creation.
    const proof = await this.eligibleAction(this.db, userId, projectId, memoryId, kind)
      .join('memory_actions as action', 'action.memoryId', 'l.id')
      .whereExists(this.db('memory_learning').where({ userId, enabled: true }))
      .where({ 'action.kind': kind, 'action.fingerprint': fingerprint, 'action.status': 'created' })
      .first('action.memoryId');
    return !!proof;
  }

  async reserveAction(
    userId: string,
    projectId: string | null,
    memoryId: string,
    kind: MemoryActionKind,
    fingerprint: string,
    reservedResourceId?: string,
  ): Promise<MemoryActionLink> {
    return this.db.transaction(async (tx) => {
      const eligible = this.eligibleAction(tx, userId, projectId, memoryId, kind);
      if (tx.client.config.client === 'pg') eligible.forUpdate('l');
      if (!(await eligible.first('l.id'))) throw new Error('No eligible memory in this destination');
      await tx('memory_actions')
        .insert({
          memoryId,
          kind,
          fingerprint,
          status: 'requested',
          resourceId: reservedResourceId ?? randomUUID(),
        })
        .onConflict(['memoryId', 'kind'])
        .ignore();
      const link = await tx('memory_actions').where({ memoryId, kind }).first();
      if (link.fingerprint !== fingerprint)
        throw new Error('This memory already has a different action request');
      return { kind, status: link.status, resourceId: link.resourceId };
    });
  }
  async confirmAction(resourceId: string) {
    await this.db('memory_actions').where({ resourceId }).update({ status: 'created' });
  }
  async manage(
    userId: string,
    id: string,
    changes: { content?: string; pinned?: boolean; state?: 'open' | 'completed' | 'cancelled' },
    scope?: ContextScope,
  ) {
    return this.db.transaction(async (tx) => {
      const eligible = this.sources(tx)
        .join('learned_memories as l', 'l.messageId', 's.messageId')
        .where({ 's.userId': userId, 'l.id': id })
        .modify((q) => this.withAccessibleSupport(q, tx, userId))
        .whereNull('l.supersededAt')
        .modify((q) => applyContextScope(q, 's.projectId', userId, scope));
      if (tx.client.config.client === 'pg') eligible.forUpdate('l');
      const row = await eligible.first('l.*');
      if (!row) return null;
      if (changes.state && row.kind !== 'prospective')
        throw new TypeError('Only commitments have a completion state');
      if (!changes.content && !changes.state) {
        if (changes.pinned !== undefined)
          await tx('learned_memories').where({ id }).update({ pinned: changes.pinned });
        return id;
      }
      const next = randomUUID(),
        now = Date.now();
      await tx('learned_memories').where({ id }).update({ supersededAt: now, pinned: false });
      await tx('learned_memories').insert({
        id: next,
        messageId: row.messageId,
        kind: row.kind,
        commitmentKey:
          row.kind === 'prospective' && commitmentSubject(changes.content ?? row.quote)
            ? hashConversationRecallText(commitmentSubject(changes.content ?? row.quote)!)
            : null,
        state: changes.state ?? (row.kind === 'procedural' ? 'reported' : row.state),
        quote: changes.content ?? row.quote,
        verification: '',
        previousId: id,
        supersededAt: null,
        basis: 'owner_correction',
        recordedAt: now,
        pinned: changes.pinned ?? row.pinned,
      });
      await tx('memory_supersessions').where({ replacementId: id }).update({ replacementId: next });
      await tx('memory_actions').where({ memoryId: id }).update({ memoryId: next });
      return next;
    });
  }

  async forget(userId: string, id: string, scope?: ContextScope) {
    return this.db.transaction(async (tx) => {
      const permitted = () =>
        tx('memory_sources')
          .select('messageId')
          .where({ userId })
          .modify((q) => applyContextScope(q, 'memory_sources.projectId', userId, scope));
      // History is editable in the owner clients. Resolve the whole chain before FK deletion severs
      // its links, including when the owner selected an older version.
      const chain = (await tx
        .withRecursive('chain', ['id', 'previousId', 'messageId'], (builder) => {
          builder
            .select(
              'id',
              tx.raw('CASE WHEN state = \'uncertain\' THEN NULL ELSE "previousId" END'),
              'messageId',
            )
            .from('learned_memories')
            .where({ id })
            .whereIn('messageId', permitted())
            .union(function () {
              this.select('l.id', 'l.previousId', 'l.messageId')
                .from('learned_memories as l')
                .join('chain as p', function () {
                  this.on('l.previousId', '=', 'p.id').orOn('l.id', '=', 'p.previousId');
                })
                .whereIn('l.messageId', permitted());
            });
        })
        .from('chain')
        .select('id', 'messageId')) as { id: string; messageId: string }[];
      if (!chain.length) return false;
      // Leave unrelated independently learned claims intact. The forgotten turns cannot supply new support.
      for (let i = 0; i < chain.length; i += 200) {
        const part = chain.slice(i, i + 200),
          messages = part.map((r) => r.messageId);
        const witnesses = tx('memory_corroborations')
          .whereIn(
            'memoryId',
            part.map((r) => r.id),
          )
          .select('sourceId');
        await tx('memory_sources').whereIn('messageId', witnesses).update({ allowSupport: false });
        await tx('memory_sources').whereIn('messageId', messages).update({ allowSupport: false });
        await tx('learned_memories')
          .whereIn('id', tx('memory_support').whereIn('sourceId', messages).select('memoryId'))
          .delete();
        await tx('learned_memories')
          .whereIn(
            'id',
            part.map((r) => r.id),
          )
          .delete();
      }
      return true;
    });
  }
}
