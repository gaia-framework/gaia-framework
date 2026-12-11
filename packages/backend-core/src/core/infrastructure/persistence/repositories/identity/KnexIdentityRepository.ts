import { createHash, randomUUID } from 'node:crypto';
import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import CoreTypes from '../../../di/types.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { identityKey } from '../../../../domain/models/identity/AdaptiveIdentity.js';
import type {
  IdentityMode,
  IdentityOwner,
  JournalDetail,
  JournalEntry,
  JournalPage,
  ProfileChangePage,
  JournalQuery,
  ReflectionProposal,
} from '../../../../domain/models/identity/AdaptiveIdentity.js';
import type {
  IdentityRepository,
  JournalEdit,
} from '../../../../domain/ports/repositories/identity/IdentityRepository.js';
import type { ContextScope } from '../../../../domain/models/projects/ContextScope.js';
import {
  asEntry,
  eligibleProfileEntries,
  fields,
  identityEntries,
  requireIndependentEvidence,
  semanticSupport,
} from './IdentityEntryQuery.js';
import { affectedTendencies } from './IdentityRemovalPreview.js';
import { insertProposals } from './InsertIdentityProposals.js';
import { authorizedMemoryConversation, sourceText } from '../memory/MemorySourceAdmission.js';
import { writableSources } from './AdaptiveSources.js';

function missing(): never {
  throw new AppError(404, 'Identity or journal entry unavailable.');
}

function conflict(): never {
  throw new AppError(409, 'The identity changed. Refresh before editing.');
}

@injectable()
export class KnexIdentityRepository implements IdentityRepository {
  constructor(@inject(CoreTypes.KnexClient) private readonly db: Knex) {}

  private async assertOwner(db: Knex, owner: IdentityOwner) {
    if (
      owner.assistantId !== null &&
      !(await db('assistants').where({ id: owner.assistantId, createdBy: owner.userId }).first('id'))
    )
      missing();
  }

  private identities(db: Knex, owner: IdentityOwner) {
    return db('adaptive_identities').where({ userId: owner.userId, identityKey: identityKey(owner) });
  }

  async workerStatus(owner: IdentityOwner, hostMode: string, now: number, historyDefault: boolean) {
    await this.assertOwner(this.db, owner);
    const [host, pending] = await Promise.all([
      this.db('adaptive_worker_health').where({ hostMode }).first('lastSeenAt'),
      writableSources(this.db, historyDefault)
        .where({ 'i.identityKey': identityKey(owner), 'i.userId': owner.userId })
        .whereNotNull('a.dueAt')
        .min({ oldest: 's.observedAt' })
        .first(),
    ]);
    const last = host ? Number(host.lastSeenAt) : null;
    const status = last === null ? 'unavailable' : now - last > 45_000 ? 'stale' : 'running';
    return {
      status: status as 'unavailable' | 'stale' | 'running',
      lastSeenAt: last === null ? null : new Date(last).toISOString(),
      oldestPendingAgeMs: pending?.oldest == null ? null : Math.max(0, now - Number(pending.oldest)),
    };
  }

  async policy(owner: IdentityOwner) {
    await this.assertOwner(this.db, owner);
    const [row, learning, recall] = await Promise.all([
      this.identities(this.db, owner).first('mode', 'revision'),
      this.db('memory_learning').where({ userId: owner.userId }).first('enabled'),
      this.db('conversation_recall_preferences').where({ userId: owner.userId }).first('enabled'),
    ]);
    return {
      mode: (row?.mode ?? 'off') as IdentityMode,
      revision: Number(row?.revision ?? 0),
      conversationLearning: !!learning?.enabled,
      historyOverride: recall ? !!recall.enabled : undefined,
    };
  }

  async changeMode(owner: IdentityOwner, mode: IdentityMode, revision: number) {
    await this.db.transaction(async (tx) => {
      await this.assertOwner(tx, owner);
      await tx('adaptive_identities')
        .insert({
          ...owner,
          id: randomUUID(),
          identityKey: identityKey(owner),
          mode: 'off',
          revision: 0,
          enabledSince: 0,
        })
        .onConflict(['userId', 'identityKey'])
        .ignore();
      const row = await this.identities(tx, owner).forUpdate().first();
      if (row.revision !== revision) conflict();
      if (mode === row.mode) return;
      await this.identities(tx, owner).update({ mode, revision: revision + 1, enabledSince: Date.now() });
      await tx('adaptive_sources')
        .where({ identityId: row.id })
        .whereNotNull('dueAt')
        .update({ dueAt: null, lease: null });
    });
  }

  async interactiveRun(userId: string, conversationId: string, runId: string) {
    return !!(await this.db('runs')
      .where({ id: runId, userId, conversationId, origin: 'interactive' })
      .first('id'));
  }

  async participant(userId: string, conversationId: string) {
    const row = await this.db('conversations as c')
      .where({ 'c.id': conversationId, 'c.userId': userId })
      .modify(authorizedMemoryConversation)
      .first('c.assistantId');
    return row ? { userId, assistantId: row.assistantId ?? null } : undefined;
  }

  async journal(owner: IdentityOwner, filter: JournalQuery, scope?: ContextScope): Promise<JournalPage> {
    await this.assertOwner(this.db, owner);
    const query = identityEntries(this.db, owner, scope);
    if (scope) query.where('e.retired', false);
    if (filter.projectId !== undefined) query.where({ 's.projectId': filter.projectId });
    if (filter.recordedBefore !== undefined) query.where('e.recordedAt', '<=', filter.recordedBefore);
    if (filter.status) query.where('e.retired', filter.status === 'retired');
    if (filter.author) query.where('e.author', filter.author);
    if (filter.from) query.where('s.observedAt', '>=', Date.parse(filter.from));
    if (filter.to) query.where('s.observedAt', '<', Date.parse(filter.to));
    if (filter.kind) query.where('e.kind', filter.kind);
    if (filter.query) {
      const pattern = '%' + filter.query.toLowerCase().replace(/[!_%]/gu, '!$&') + '%';
      query.where((q) =>
        q
          .whereRaw('lower(??) like ? escape ?', ['e.content', pattern, '!'])
          .orWhereRaw('lower(??) like ? escape ?', ['e.evidence', pattern, '!']),
      );
    }
    if (filter.cursor) {
      const match = /^(\d{1,16})_([a-f0-9-]{36})$/u.exec(filter.cursor);
      if (!match) throw new AppError(400, 'Invalid journal cursor.');
      query.where((q) =>
        q
          .where('e.recordedAt', '<', Number(match[1]))
          .orWhere((b) => b.where('e.recordedAt', Number(match[1])).where('e.id', '<', match[2])),
      );
    }
    const limit = Math.min(100, Math.max(1, filter.limit ?? 30));
    const rows = await query
      .select(fields)
      .orderBy('e.recordedAt', 'desc')
      .orderBy('e.id', 'desc')
      .limit(limit + 1);
    const last = rows[limit - 1];
    return {
      entries: rows.slice(0, limit).map(asEntry),
      ...(rows.length > limit ? { nextCursor: last.recordedAt + '_' + last.id } : {}),
    };
  }

  async bySources(
    owner: IdentityOwner,
    scope: ContextScope,
    ids: readonly string[],
    kind?: JournalQuery['kind'],
  ) {
    if (!ids.length) return [];
    const query = identityEntries(this.db, owner, scope)
      .where('e.retired', false)
      .whereIn('a.messageId', ids.slice(0, 64));
    if (kind) query.where('e.kind', kind);
    const rows = await query
      .select(fields)
      .orderBy('e.pinned', 'desc')
      .orderBy('e.recordedAt', 'desc')
      .limit(64);
    return rows
      .map(asEntry)
      .sort((a: JournalEntry, b: JournalEntry) => ids.indexOf(a.messageId) - ids.indexOf(b.messageId));
  }

  async details(owner: IdentityOwner, id: string, scope?: ContextScope): Promise<JournalDetail> {
    const entry = await this.entry(owner, id, scope);
    const related: JournalDetail['related'] = [];
    const project =
      entry.projectId &&
      (await this.db('projects').where({ id: entry.projectId, userId: owner.userId }).first('memoryMode'));
    const detailScope = scope ?? {
      version: 1 as const,
      projectId: entry.projectId,
      mode: project?.memoryMode === 'project-only' ? ('project-only' as const) : ('default' as const),
    };
    const permitted = () =>
      identityEntries(this.db, owner, detailScope).whereNot('e.id', id).where('e.retired', false);
    const relations = await permitted()
      .join('adaptive_entry_links as edge', function () {
        this.on('edge.targetId', '=', 'e.id').andOn('edge.targetRevision', '=', 'e.revision');
      })
      .where('edge.entryId', id)
      .select(...fields, 'edge.relation')
      .limit(12);
    for (const row of relations) related.push({ relation: row.relation, entry: asEntry(row) });
    const siblings = await permitted().where('e.messageId', entry.messageId).select(fields).limit(8);
    for (const row of siblings) related.push({ relation: 'same_experience', entry: asEntry(row) });
    const support = await permitted()
      .where((q) =>
        q
          .where((exact) =>
            exact
              .where('e.kind', entry.kind)
              .whereRaw('lower(??) = ?', ['e.content', entry.content.toLowerCase()]),
          )
          .orWhereExists(
            semanticSupport(
              this.db,
              this.db.raw('?', [entry.id]),
              this.db.raw('?', [entry.revision]),
              this.db.raw('??', ['e.id']),
              this.db.raw('??', ['e.revision']),
            ),
          )
          .orWhereExists(
            semanticSupport(
              this.db,
              this.db.raw('??', ['e.id']),
              this.db.raw('??', ['e.revision']),
              this.db.raw('?', [entry.id]),
              this.db.raw('?', [entry.revision]),
            ),
          ),
      )
      .whereNot('s.conversationId', entry.conversationId)
      .whereNot('e.evidence', entry.evidence)
      .modify(requireIndependentEvidence, this.db, this.db.raw('??', ['e.id']), this.db.raw('?', [entry.id]))
      .select(fields)
      .limit(4);
    for (const row of support) related.push({ relation: 'supports', entry: asEntry(row) });
    const actions = await this.db('runs as r')
      .join('tool_invocations as v', 'v.runId', 'r.id')
      .where({
        'r.userId': owner.userId,
        'r.conversationId': entry.conversationId,
        'r.origin': 'interactive',
        'r.triggerMessageId': entry.messageId,
        'v.conversationId': entry.conversationId,
      })
      .orderBy('v.createdAt')
      .limit(8)
      .select('v.functionName', 'v.status');
    return { entry, related, actions };
  }

  async entry(owner: IdentityOwner, id: string, scope?: ContextScope) {
    const q = identityEntries(this.db, owner, scope).where('e.id', id);
    if (scope) q.where('e.retired', false);
    const row = await q.first(fields);
    return row ? asEntry(row) : missing();
  }

  private eligible(db: Knex, owner: IdentityOwner, scope: ContextScope) {
    return eligibleProfileEntries(db, owner, scope);
  }

  private async isProfileEntry(db: Knex, owner: IdentityOwner, entry: JournalEntry) {
    const project =
      entry.projectId &&
      (await db('projects').where({ id: entry.projectId, userId: owner.userId }).first('memoryMode'));
    return !!(await this.eligible(db, owner, {
      version: 1,
      projectId: entry.projectId,
      mode: project?.memoryMode === 'project-only' ? 'project-only' : 'default',
    })
      .where('candidate.id', entry.id)
      .first('candidate.id'));
  }

  async profile(owner: IdentityOwner, scope: ContextScope) {
    await this.assertOwner(this.db, owner);
    // Choose one representative per tendency before the budget. A frequently repeated
    // trait must not crowd all older, independently supported traits out of the profile.
    const locality = scope.projectId ? 'CASE WHEN ?? = ? THEN 0 ELSE 1 END, ' : '';
    const localityBindings = scope.projectId ? ['candidate.projectId', scope.projectId] : [];
    const representatives = this.eligible(this.db, owner, scope).select(
      'candidate.*',
      this.db.raw(
        'ROW_NUMBER() OVER (PARTITION BY ??, lower(??) ORDER BY ?? DESC, ' +
          locality +
          '?? DESC, ?? ASC) AS ??',
        [
          'candidate.kind',
          'candidate.content',
          'candidate.pinned',
          ...localityBindings,
          'candidate.recordedAt',
          'candidate.id',
          'representative',
        ],
      ),
    );
    const query = this.db
      .from(representatives.as('p'))
      .where('p.representative', 1)
      .orderBy('p.pinned', 'desc');
    if (scope.projectId)
      query.orderByRaw('CASE WHEN ?? = ? THEN 0 ELSE 1 END', ['p.projectId', scope.projectId]);
    const rows = await query.orderBy('p.recordedAt', 'desc').orderBy('p.id').limit(8);
    return rows.map(asEntry);
  }

  async reserveRead(runId: string) {
    return this.db.transaction(async (tx) => {
      await tx('adaptive_run_usage').insert({ runId }).onConflict('runId').ignore();
      return !!(await tx('adaptive_run_usage').where({ runId }).where('reads', '<', 12).increment('reads'));
    });
  }

  async rememberClaims(runId: string, entries: readonly JournalEntry[], profile: boolean, revision: number) {
    if (!entries.length) return;
    const rows = entries.map((entry) => ({
      runId,
      entryId: entry.id,
      profile,
      policyRevision: revision,
      digest: createHash('sha256').update(JSON.stringify(entry)).digest('hex'),
    }));
    await this.db('adaptive_run_claims').insert(rows).onConflict().ignore();
  }

  async claims(runId: string) {
    return this.db('adaptive_run_claims')
      .where({ runId })
      .select('entryId', 'digest', 'profile', 'policyRevision');
  }

  async changes(owner: IdentityOwner, scope: ContextScope, cursor?: string): Promise<ProfileChangePage> {
    await this.assertOwner(this.db, owner);
    const priorRevision = this.db.raw('?? - 1', ['h.entryRevision']);
    const query = identityEntries(this.db, owner, scope)
      .join('adaptive_profile_changes as h', 'h.entryId', 'e.id')
      .where((q) =>
        q
          .whereNull('h.causeId')
          .orWhereExists(
            identityEntries(this.db, owner, scope)
              .where('e.retired', false)
              .whereRaw('?? = ??', ['e.id', 'h.causeId'])
              .whereRaw('?? = ??', ['e.revision', 'h.causeRevision']),
          ),
      )
      // Initial automatic promotions are visible only while independent evidence remains in this scope.
      .where((q) =>
        q
          .where('h.entryRevision', '>', 1)
          .orWhere((withdrawn) => withdrawn.where('h.retired', true).whereNotNull('h.causeId'))
          .orWhereIn('e.id', this.eligible(this.db, owner, scope).select('candidate.id')),
      )
      .leftJoin('adaptive_entry_revisions as v', function () {
        this.on('v.entryId', '=', 'h.entryId').andOn('v.revision', '=', 'h.entryRevision');
      })
      .leftJoin('adaptive_entry_revisions as previous', function () {
        this.on('previous.entryId', '=', 'h.entryId').andOn('previous.revision', '=', priorRevision);
      });
    if (cursor) {
      const match = /^(\d{1,16})_([a-f0-9-]{36})$/u.exec(cursor);
      if (!match) throw new AppError(400, 'Invalid changes cursor.');
      query.where((q) =>
        q
          .where('h.recordedAt', '<', Number(match[1]))
          .orWhere((b) => b.where('h.recordedAt', Number(match[1])).where('h.id', '<', match[2])),
      );
    }
    const rows = await query
      .select(
        ...fields,
        'h.id as eventId',
        'h.recordedAt as changedAt',
        'h.retired as removed',
        'h.causeId',
        'v.snapshot',
        'previous.snapshot as previousSnapshot',
      )
      .orderBy('h.recordedAt', 'desc')
      .orderBy('h.id', 'desc')
      .limit(31);
    const entries = rows.slice(0, 30).map(
      (
        row: JournalEntry & {
          causeId?: string;
          snapshot?: string;
          previousSnapshot?: string;
          removed: boolean;
          changedAt: number;
        },
      ) => ({
        ...(row.snapshot ? (JSON.parse(row.snapshot) as JournalEntry) : asEntry(row)),
        ...(row.previousSnapshot && {
          previousContent: (JSON.parse(row.previousSnapshot) as JournalEntry).content,
        }),
        causeEntryId: row.causeId ?? row.id,
        retired: !!row.removed,
        recordedAt: new Date(Number(row.changedAt)).toISOString(),
      }),
    );
    return {
      entries,
      ...(rows.length > 30 ? { nextCursor: rows[29].changedAt + '_' + rows[29].eventId } : {}),
    };
  }

  async share(owner: IdentityOwner, id: string, revision: number) {
    if (!owner.assistantId) throw new AppError(400, 'Choose a lesson from a named Assistant.');
    return this.db.transaction(async (tx) => {
      const source = await identityEntries(tx, owner).where('e.id', id).first(fields);
      if (!source) missing();
      if (source.revision !== revision || source.kind !== 'lesson' || source.retired) conflict();
      const recipient = await this.identities(tx, { userId: owner.userId, assistantId: null })
        .forUpdate()
        .first();
      if (!recipient || recipient.mode === 'off')
        throw new AppError(409, 'Enable the receiving GAIA identity first.');
      const existing = await tx('adaptive_shared_lessons')
        .where({ originalId: id, originalRevision: revision, recipientId: recipient.id })
        .first();
      const entryId = existing?.entryId ?? randomUUID();
      if (!existing) {
        const assistant = await tx('assistants')
          .where({ id: owner.assistantId, createdBy: owner.userId })
          .first('name');
        await tx('adaptive_entries').insert({
          id: entryId,
          messageId: source.messageId,
          content: 'Shared lesson from ' + assistant.name + ': ' + source.content,
          evidence: source.evidence,
          author: 'shared',
          revision: 1,
          kind: 'lesson',
          recordedAt: Date.now(),
          contentHash: createHash('sha256')
            .update('shared/' + id + '/' + revision)
            .digest('hex'),
        });
        await tx('adaptive_shared_lessons').insert({
          entryId,
          originalId: id,
          originalRevision: revision,
          recipientId: recipient.id,
        });
      }
      return asEntry(
        await identityEntries(tx, { userId: owner.userId, assistantId: null })
          .where('e.id', entryId)
          .first(fields),
      );
    });
  }

  async revisions(owner: IdentityOwner, id: string) {
    const current = await this.entry(owner, id);
    const rows = await this.db('adaptive_entry_revisions').where({ entryId: id }).orderBy('revision', 'desc');
    return [current, ...rows.map((row) => JSON.parse(row.snapshot) as JournalEntry)];
  }

  async edit(owner: IdentityOwner, id: string, change: JournalEdit) {
    return this.db.transaction(async (tx) => {
      const row = await identityEntries(tx, owner).where('e.id', id).first(fields);
      if (!row) missing();
      const { revision, ...updates } = change;
      const wasEligible = await this.isProfileEntry(tx, owner, row);
      if (
        !(await tx('adaptive_entries')
          .where({ id, revision })
          .update({
            ...updates,
            revision: revision + 1,
            ...(change.content ? { author: 'owner' } : {}),
          }))
      )
        conflict();
      await tx('adaptive_entries')
        .whereIn('id', tx('adaptive_shared_lessons').where({ originalId: id }).select('entryId'))
        .delete();
      await tx('adaptive_entry_revisions').insert({
        entryId: id,
        revision,
        snapshot: JSON.stringify(asEntry(row)),
      });
      const updated = await identityEntries(tx, owner).where('e.id', id).first(fields);
      const eligible = await this.isProfileEntry(tx, owner, updated);
      if (eligible || wasEligible)
        await tx('adaptive_profile_changes').insert({
          id: randomUUID(),
          entryId: id,
          entryRevision: updated.revision,
          recordedAt: Date.now(),
          retired: !eligible,
        });
      return asEntry(updated);
    });
  }

  async forget(owner: IdentityOwner, id: string, revision: number) {
    await this.db.transaction(async (tx) => {
      const row = await identityEntries(tx, owner).where('e.id', id).first('e.messageId');
      if (!row) missing();
      const copy = await tx('adaptive_shared_lessons').where({ entryId: id }).first('entryId');
      await tx('adaptive_entries')
        .whereIn('id', tx('adaptive_shared_lessons').where({ originalId: id }).select('entryId'))
        .delete();
      if (!(await tx('adaptive_entries').where({ id, revision }).delete())) conflict();
      if (copy) return;
      await tx('adaptive_sources')
        .where({ messageId: row.messageId })
        .update({ dueAt: null, lease: null, consentRevision: -1 });
    });
  }

  async impact(owner: IdentityOwner, id?: string) {
    await this.assertOwner(this.db, owner);
    const direct = () =>
      identityEntries(this.db, owner)
        .modify((q) => {
          if (id) q.where('e.id', id);
        })
        .select('e.id');
    const dependent = () =>
      identityEntries(this.db, owner)
        .whereNotIn('e.id', direct())
        .whereIn(
          'e.id',
          this.db('adaptive_entry_links')
            .where('relation', 'derived_from')
            .whereIn('targetId', direct())
            .select('entryId'),
        )
        .select('e.id');
    const count = async (query: Knex.QueryBuilder) =>
      Number((await this.db.from(query.as('affected')).count({ total: '*' }).first())?.total ?? 0);
    const entries = await count(direct());
    if (id && !entries) missing();
    // Derived links include ancestors. Attributed copies of invalidated derivatives also disappear.
    const shared = owner.assistantId
      ? identityEntries(this.db, { userId: owner.userId, assistantId: null })
          .where((q) => q.whereIn('shared.originalId', direct()).orWhereIn('shared.originalId', dependent()))
          .select('e.id')
      : undefined;
    return {
      entries,
      ...(await affectedTendencies(this.db, owner, id)),
      derivedEntries: await count(dependent()),
      sharedLessons: shared ? await count(shared) : 0,
    };
  }

  async reset(owner: IdentityOwner) {
    await this.assertOwner(this.db, owner);
    await this.db.transaction(async (tx) => {
      const row = await this.identities(tx, owner).forUpdate().first();
      if (!row) return;
      const shared = tx('adaptive_shared_lessons').where({ recipientId: row.id }).select('entryId');
      await tx('adaptive_entries').whereIn('id', shared).delete();
      await tx('adaptive_sources').where({ identityId: row.id }).delete();
      await this.identities(tx, owner).update({ revision: row.revision + 1, enabledSince: Date.now() });
    });
  }

  async prioritize(owner: IdentityOwner, projectId: string | null) {
    const ids = writableSources(this.db)
      .where({
        'i.userId': owner.userId,
        'i.identityKey': identityKey(owner),
        's.projectId': projectId,
      })
      .whereNotNull('a.dueAt')
      .whereNull('a.lease')
      .select('a.messageId');
    return this.db('adaptive_sources').whereIn('messageId', ids).update({ priority: true });
  }

  async propose(owner: IdentityOwner, conversationId: string, runId: string, proposal: ReflectionProposal) {
    return this.db.transaction(async (tx) => {
      const run = await tx('runs')
        .where({ id: runId, conversationId, userId: owner.userId, origin: 'interactive' })
        .first('triggerMessageId');
      if (!run?.triggerMessageId) return false;
      const messageId = run.triggerMessageId;
      const row = await writableSources(tx)
        .where({
          'i.userId': owner.userId,
          'i.identityKey': identityKey(owner),
          's.conversationId': conversationId,
          'a.messageId': messageId,
        })
        .forUpdate()
        .first('m.content');
      const source = row && sourceText(row.content, true);
      return !!source && (await insertProposals(tx, messageId, [proposal], source, Date.now())) > 0;
    });
  }
}
