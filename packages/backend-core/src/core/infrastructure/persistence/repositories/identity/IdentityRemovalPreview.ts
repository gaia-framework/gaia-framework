import type { Knex } from 'knex';
import { identityKey, type IdentityOwner } from '../../../../domain/models/identity/AdaptiveIdentity.js';
import type { ContextScope } from '../../../../domain/models/projects/ContextScope.js';
import { eligibleProfileEntries, identityEntries } from './IdentityEntryQuery.js';

const limit = 12;
type Tendency = { id: string; content: string; kind: string; lookup: string };

export async function affectedTendencies(db: Knex, owner: IdentityOwner, id?: string) {
  const affected = new Map<string, Tendency>();
  const deleted = (q: Knex.QueryBuilder) => {
    // Applied to journal evidence (including shared copies), before promotion.
    // The same ancestor links are used by canonical reads after forgetting.
    const removedOriginal = db('adaptive_entries as removed')
      .join('adaptive_sources as src', 'src.messageId', 'removed.messageId')
      .join('adaptive_identities as identity', 'identity.id', 'src.identityId')
      .where({ 'identity.userId': owner.userId, 'identity.identityKey': identityKey(owner) })
      .modify((removed) => {
        if (id)
          removed.where((r) =>
            r
              .where('removed.id', id)
              .orWhereIn(
                'removed.id',
                db('adaptive_entry_links')
                  .where({ targetId: id, relation: 'derived_from' })
                  .select('entryId'),
              ),
          );
      })
      .select('removed.id');
    if (!id && !owner.assistantId) return;
    const ownId =
      id && db('adaptive_entry_links').where({ targetId: id, relation: 'derived_from' }).select('entryId');
    if (id && ownId) q.whereNot('e.id', id).whereNotIn('e.id', ownId);
    if (!id) q.whereNotIn('e.id', removedOriginal.clone());
    if (owner.assistantId)
      q.where((b) => b.whereNull('shared.originalId').orWhereNotIn('shared.originalId', removedOriginal));
  };

  for (const subject of owner.assistantId ? [owner, { userId: owner.userId, assistantId: null }] : [owner]) {
    const source = identityEntries(db, owner);
    if (id) source.where('e.id', id);
    const privateProjects = await db('projects')
      .where({ userId: owner.userId, memoryMode: 'project-only' })
      .whereIn('id', source.select('s.projectId'))
      .orderBy('id')
      .pluck('id');
    const scopes: ContextScope[] = [
      { version: 1, mode: 'default', projectId: null },
      ...privateProjects.map((projectId) => ({
        version: 1 as const,
        mode: 'project-only' as const,
        projectId,
      })),
    ];
    for (const scope of scopes) {
      // The preview covers every eligible tendency, before the profile's display budget.
      // Choose the same representative as the profile in each disjoint visibility scope.
      const representatives = eligibleProfileEntries(db, subject, scope).select(
        'candidate.id',
        'candidate.content',
        'candidate.kind',
        db.raw('lower(??) as ??', ['candidate.content', 'lookup']),
        db.raw('ROW_NUMBER() OVER (PARTITION BY ??, lower(??) ORDER BY ?? DESC, ?? DESC, ?? ASC) AS ??', [
          'candidate.kind',
          'candidate.content',
          'candidate.pinned',
          'candidate.recordedAt',
          'candidate.id',
          'representative',
        ]),
      );
      let cursor: string | undefined;
      for (;;) {
        const before = (await db
          .from(representatives.clone().as('visible'))
          .where('visible.representative', 1)
          .modify((q) => {
            if (cursor) q.where('visible.id', '>', cursor);
          })
          .orderBy('visible.id')
          .limit(64)
          .select('visible.id', 'visible.content', 'visible.kind', 'visible.lookup')) as Tendency[];
        if (!before.length) break;
        const after =
          !id && subject === owner
            ? []
            : await eligibleProfileEntries(db, subject, scope, deleted)
                .whereRaw('lower(??) IN (' + before.map(() => '?').join(',') + ')', [
                  'candidate.content',
                  ...before.map((row) => row.lookup),
                ])
                .select('candidate.kind', db.raw('lower(??) as ??', ['candidate.content', 'lookup']));
        const survivors = new Set(after.map((row) => row.kind + '/' + row.lookup));
        for (const row of before) {
          if (survivors.has(row.kind + '/' + row.lookup)) continue;
          affected.set(row.id, row);
          if (affected.size > limit) break;
        }
        if (before.length < 64 || affected.size > limit) break;
        cursor = before[before.length - 1].id;
      }
      if (affected.size > limit) break;
    }
    if (affected.size > limit) break;
  }
  return {
    affectedTendencies: [...affected.values()].slice(0, limit).map(({ id, content }) => ({ id, content })),
    affectedTendenciesTruncated: affected.size > limit,
  };
}
