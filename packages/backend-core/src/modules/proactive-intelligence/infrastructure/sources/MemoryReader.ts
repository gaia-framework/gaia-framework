import { reminderId } from '../../domain/CommitmentCoverage.js';
import { linkedReminderReviews } from './LinkedReminderReviews.js';
import type { ContextScope } from '../../../../core/domain/models/projects/ContextScope.js';
import type { TaskDefinition } from '../../../../core/domain/models/tasks/TaskDefinition.js';
import type { Watcher } from '../../../watchers/domain/Watcher.js';
import { checkWatcherHistory, watcherFailure } from '../../domain/WatcherFailures.js';
import type { CommitmentCoverage } from '../../domain/CommitmentCoverage.js';
import { recordingZone } from '../../domain/CommitmentDate.js';
import type { CognitiveMemoryStore } from '../../../../core/domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import type { LearnedMemory } from '../../../../core/domain/models/memories/ConsolidatedMemory.js';
import type {
  MemoryAppService,
  MemoryPageDto,
} from '../../../../core/application/services/memory/MemoryAppService.js';
import type { ConversationRepository } from '../../../../core/domain/ports/repositories/conversations/ConversationRepository.js';
import type { ContextScopeResolver } from '../../../../core/domain/ports/services/ContextScopeResolver.js';
import type { TaskDefinitionRepository } from '../../../../core/domain/ports/repositories/tasks/TaskDefinitionRepository.js';
import type { IdentityRepository } from '../../../../core/domain/ports/repositories/identity/IdentityRepository.js';
import type { WatcherService } from '../../../watchers/application/WatcherService.js';
import type { Account, SourceDiagnostic } from '../../application/Ports.js';
import { day, iso, type Candidate, type Scope } from '../../domain/Insight.js';
import { memoryRules, type Statement } from '../../domain/MemoryRules.js';
import { clarifyCommitments } from '../../application/ClarifiedCommitments.js';
import { sameContextScope } from '../../../../core/domain/models/projects/ContextScope.js';
import {
  learnedPages,
  recentContextSize,
  withOutstanding,
  savedPages,
  type MemoryBatch,
} from './MemoryPages.js';
import { SourceError } from '../connected/SourceChecks.js';

type MemoryHealth = Map<string, SourceDiagnostic['status']>;

async function readSource<T>(
  source: 'memory' | 'learned',
  health: MemoryHealth,
  query: Promise<MemoryBatch<T>>,
  hydrate: (rows: T[], incomplete: () => void) => Promise<Statement[]>,
) {
  try {
    const page = await query;
    const records = await hydrate(page.rows, () => {
      page.complete = false;
    });
    health.set(source, page.complete ? 'ok' : 'incomplete');
    return records;
  } catch (error) {
    health.set(source, error instanceof SourceError ? error.status : 'unavailable');
    throw error;
  }
}

export class MemoryReader {
  constructor(
    private readonly store: CognitiveMemoryStore,
    private readonly memories: MemoryAppService,
    private readonly conversations: ConversationRepository,
    private readonly scopes: ContextScopeResolver,
    private readonly tasks: TaskDefinitionRepository,
    private readonly watchers: WatcherService,
    private readonly identity: IdentityRepository,
  ) {}
  async authorized(userId: string, s: Scope, id?: string | null, incomplete?: () => void, unsolicited = false) {
    if (!id) return !s.assistantId;
    try {
      if (!(await this.store.privateChat?.(userId, id))) return false;
      const conversation = await this.conversations.getConversationById(id);
      if (
        !conversation ||
        conversation.fresh ||
        (unsolicited && conversation.workUpdates === 'on_request') ||
        conversation.userId !== userId ||
        conversation.purpose === 'subagent' ||
        (conversation.assistantId ?? null) !== s.assistantId
      )
        return false;
      const access = await this.scopes.resolve(userId, id);
      return !access.fresh && access.projectId === s.projectId &&
        (!unsolicited || access.workUpdates !== 'on_request');
    } catch {
      incomplete?.();
      return false;
    }
  }

  async read(a: Account, s: Scope, now: number, allowReminderReview = true) {
    const { userId, settings: p } = a;
    const context = await this.scopes.forProject(userId, s.projectId);
    if (context.fresh || context.projectId !== s.projectId) throw new Error('Memory scope unavailable');
    const jobs: Promise<Statement[]>[] = [];
    const health: MemoryHealth = new Map();
    const reviews: Candidate[] = [];
    if (p.sources.includes('learned')) {
      jobs.push(
        readSource(
          'learned',
          health,
          withOutstanding((open) => learnedPages(this.store, userId, context, open)),
          async (rows, incomplete) => {
            const statements = await this.learnedStatements(a, s, rows, incomplete);
            if (allowReminderReview) {
              const pending = await this.reviewChanges(a, s, now, context, rows, incomplete);
              reviews.push(...pending);
            }
            return statements;
          },
        ),
      );
    }
    if (p.sources.includes('memory')) {
      jobs.push(
        readSource(
          'memory',
          health,
          withOutstanding((open) => savedPages(this.memories, userId, s.projectId, open)),
          (rows, incomplete) => this.savedStatements(a, s, rows, incomplete),
        ),
      );
    }
    const results = await Promise.allSettled(jobs);
    const available = !results.length || results.some((r) => r.status === 'fulfilled');
    if (s.projectId && !sameContextScope(context, await this.scopes.forProject(userId, s.projectId)))
      throw new Error('Memory scope changed');
    const records = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
    for (const statement of records) {
      statement.originalZone = recordingZone(a.zoneHistory ?? [], statement.observed) ?? null;
    }
    const readReplies = this.store.adjacentReplies?.bind(this.store);
    if (readReplies) {
      try {
        await clarifyCommitments(a, s, records, now, (ids) => readReplies(userId, ids));
      } catch {
        if (health.get('learned') === 'ok') health.set('learned', 'incomplete');
      }
    }
    return {
      records,
      candidates: [...memoryRules(records, s, now, p.timeZone), ...reviews],
      health,
      available,
    };
  }

  private async reviewChanges(
    account: Account,
    scope: Scope,
    now: number,
    context: ContextScope,
    rows: LearnedMemory[],
    incomplete: () => void,
  ): Promise<Candidate[]> {
    const { userId, settings } = account;
    if (
      !settings.sources.includes('activity') ||
      !settings.categories.includes('conflict') ||
      !settings.categories.includes('commitment')
    )
      return [];
    try {
      let linked = rows;
      if (rows.length >= recentContextSize) {
        linked = (await learnedPages(this.store, userId, context, 'linked')).rows;
      }
      const changes = await linkedReminderReviews(
        account,
        scope,
        now,
        linked,
        (id) => this.tasks.getById(id),
        (id) => this.authorized(userId, scope, id, incomplete),
      );
      return changes.length && (await this.store.learning(userId)) ? changes : [];
    } catch {
      incomplete();
      return [];
    }
  }

  private async verificationSource(
    userId: string,
    scope: Scope,
    row: LearnedMemory,
    since: number,
    incomplete: () => void,
  ) {
    const source = row.support?.find(
      (link) => link.role === 'success_check' && link.quote === row.verification,
    );
    if (!source) return undefined; // Inline success checks use the primary message.
    if (!source.conversationId || !Number.isFinite(source.observedAt) || source.observedAt! < since)
      return null;
    if (!(await this.authorized(userId, scope, source.conversationId, incomplete))) return null;
    return {
      conversationId: source.conversationId,
      messageId: source.messageId,
      observed: source.observedAt!,
    };
  }

  private currentLearned(row: LearnedMemory, scope: Scope, since: number, userId: string) {
    return (
      row.projectId === scope.projectId &&
      row.observedAt >= since &&
      !row.supersededAt &&
      row.state !== 'uncertain' &&
      !row.actions?.some(
        (x) =>
          x.status === 'created' &&
          (x.kind !== 'reminder' || x.resourceId !== reminderId(userId, { key: 'memory:' + row.id })),
      )
    );
  }

  private precedingSpeech(row: LearnedMemory, since: number) {
    if (row.kind !== 'prospective') return;
    const link = row.support?.find(
      (source) => source.role === 'context' && row.quote.startsWith(source.quote + ' '),
    );
    if (!link) return;
    if (
      link.conversationId !== row.conversationId ||
      link.observedAt === undefined ||
      !Number.isFinite(link.observedAt) ||
      link.observedAt < since
    )
      return null;
    return { quote: link.quote, observed: link.observedAt, messageId: link.messageId };
  }

  private async learnedStatements(a: Account, s: Scope, learned: LearnedMemory[], incomplete: () => void) {
    const since = Math.max(a.since, a.grantedAt?.learned ?? 0);
    const records: Statement[] = [];
    for (const r of learned) {
      if (!this.currentLearned(r, s, since, a.userId)) continue;
      const basis = learnedBasis(r.kind, r.state);
      if (!basis) continue;
      if (!(await this.authorized(a.userId, s, r.conversationId, incomplete))) continue;
      const checkSource = await this.verificationSource(a.userId, s, r, since, incomplete);
      const precedingSpeech = this.precedingSpeech(r, since);
      if (checkSource === null || precedingSpeech === null) continue;
      records.push({
        revised: !!r.previousId,
        precedingSpeech,
        check: r.verification,
        checkSource,
        basis,
        id: r.id,
        quote: r.quote,
        observed: r.observedAt,
        conversationId: r.conversationId,
        messageId: r.messageId,
      });
    }
    if (records.length && !(await this.store.learning(a.userId))) throw new SourceError('blocked');
    return records;
  }

  private async savedStatements(
    a: Account,
    s: Scope,
    memories: MemoryPageDto['memories'],
    incomplete: () => void,
  ) {
    const since = Math.max(a.since, a.grantedAt?.memory ?? 0);
    const records: Statement[] = [];
    for (const r of memories) {
      const observed = Number(new Date(r.createdAt ?? 0));
      if ((r.userId && r.userId !== a.userId) || !Number.isFinite(observed)) {
        incomplete();
        continue;
      }
      if ((r.projectId ?? null) !== s.projectId || observed < since) continue;
      if (!(await this.authorized(a.userId, s, r.sourceConversationId, incomplete))) continue;
      records.push({
        basis: 'saved',
        id: r.id,
        quote: r.content,
        observed,
        conversationId: r.sourceConversationId ?? undefined,
      });
    }
    return records;
  }

  private async cover(
    userId: string,
    s: Scope,
    coverage: CommitmentCoverage,
    now: number,
    tasks: TaskDefinition[],
    watchers: Watcher[],
  ) {
    const authorized = new Map<string, Promise<boolean>>();
    const eligible = (id: string) => {
      if (!authorized.has(id)) authorized.set(id, this.authorized(userId, s, id));
      return authorized.get(id);
    };
    for (const t of tasks.filter(
      (t) =>
        (t.status === 'active' ||
          (t.status === 'completed' && t.lastTriggeredAt && Number(t.lastTriggeredAt) > now - 86400000)) &&
        t.originConversationId,
    )) {
      if (await eligible(t.originConversationId!)) coverage.reminder(t);
    }
    for (const w of watchers.filter((w) => w.status === 'active' && w.conversationId)) {
      if (await eligible(w.conversationId!)) coverage.watcher(w);
    }
  }

  async activity(a: Account, s: Scope, now: number, coverage?: CommitmentCoverage) {
    const { userId } = a;
    const items: Candidate[] = [];
    const tasks = await this.tasks.listByUser(userId);
    const watchers = await this.watchers.list(userId);
    if (coverage) await this.cover(userId, s, coverage, now, tasks, watchers);
    const since = Math.max(a.since, a.grantedAt?.activity ?? 0);
    const failures = tasks.filter((t) => t.status === 'failed' && Number(new Date(t.updatedAt)) >= since);
    for (const t of failures.slice(0, 20)) {
      if (!t.originConversationId || !(await this.authorized(userId, s, t.originConversationId))) continue;
      items.push(
        failure(
          s,
          'task:' + t.id,
          now,
          'Scheduled task failed',
          'Review the last scheduled task run.',
          Number(new Date(t.updatedAt)),
          t.originConversationId,
        ),
      );
    }
    const review = watchers.filter((w) => checkWatcherHistory(w, since, now));
    review.sort((a, b) => Number(b.status === 'needs_attention') - Number(a.status === 'needs_attention'));
    for (const w of review.slice(0, 20)) {
      if (!w.conversationId || w.contextScope?.fresh || !(await this.authorized(userId, s, w.conversationId)))
        continue;
      const checks = await this.watchers.history(userId, w.id);
      const item = failure(
        s,
        'watcher:' + w.id,
        now,
        w.status === 'needs_attention' ? 'Watcher needs attention' : 'Watcher checks failed',
        w.name,
        Date.parse(w.updatedAt),
        w.conversationId,
      );
      const candidate = watcherFailure(item, w, checks, since);
      if (candidate) items.push(candidate);
    }
    return items;
  }
  async recommendations(a: Account, s: Scope, now: number): Promise<Candidate[]> {
    const owner = { userId: a.userId, assistantId: s.assistantId };
    if ((await this.identity.policy(owner)).mode === 'off') return [];
    const entries = await this.identity.profile(owner, await this.scopes.forProject(a.userId, s.projectId));
    const results: Candidate[] = [];
    for (const e of entries) {
      if (
        e.projectId !== s.projectId ||
        e.retired ||
        e.kind !== 'lesson' ||
        Date.parse(e.occurredAt) < a.since ||
        !(await this.authorized(a.userId, s, e.conversationId))
      )
        continue;
      results.push({
        ...s,
        key: 'lesson:' + e.id,
        kind: 'recommendation',
        title: 'A lesson to consider',
        summary: e.content,
        why: 'This is an assistant reflection. Decide whether it applies to your next conversation.',
        classification: 'suggestion',
        urgent: false,
        verifiedAt: iso(now),
        expiresAt: iso(Date.parse(e.recordedAt) + 7 * day),
        evidence: [
          {
            source: 'identity',
            label: 'Assistant lesson',
            excerpt: e.content,
            observedAt: e.occurredAt,
            conversationId: e.conversationId,
            messageId: e.messageId,
          },
        ],
        actions: ['draft'],
      });
    }
    return results;
  }
}
function learnedBasis(kind: string, state: string): Statement['basis'] | undefined {
  if (kind === 'prospective' && state === 'open') return 'prospective';
  if (kind === 'procedural' && state === 'verified') return 'procedure';
  if (kind === 'episodic') return 'episode';
  if (kind === 'semantic') return 'fact';
  if (kind === 'user_model' && state === 'stated') return 'preference';
}
function failure(
  scope: Scope,
  key: string,
  now: number,
  title: string,
  summary: string,
  at: number,
  conversationId: string,
): Candidate {
  return {
    ...scope,
    key,
    kind: 'failure',
    title,
    summary,
    why: 'The latest recorded status requires attention.',
    classification: 'verified',
    urgent: false,
    verifiedAt: iso(now),
    expiresAt: iso(at + 7 * day),
    evidence: [{ source: 'activity', label: title, excerpt: summary, observedAt: iso(at), conversationId }],
    actions: ['draft', 'investigate'],
  };
}
