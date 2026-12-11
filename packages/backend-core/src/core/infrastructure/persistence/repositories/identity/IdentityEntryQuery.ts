import type { Knex } from 'knex';
import {
  identityKey,
  type IdentityOwner,
  type JournalEntry,
} from '../../../../domain/models/identity/AdaptiveIdentity.js';
import type { ContextScope } from '../../../../domain/models/projects/ContextScope.js';
import { applyContextScope } from '../../dao/knex/ContextScopeQuery.js';
import { identitySources } from './AdaptiveSources.js';

export function asEntry(row: JournalEntry): JournalEntry {
  return {
    id: row.id,
    kind: row.kind,
    content: row.content,
    evidence: row.evidence,
    projectId: row.projectId,
    conversationId: row.conversationId,
    messageId: row.messageId,
    recordedAt: new Date(Number(row.recordedAt)).toISOString(),
    occurredAt: new Date(Number(row.occurredAt)).toISOString(),
    author: row.author,
    revision: row.revision,
    pinned: !!row.pinned,
    retired: !!row.retired,
  };
}

export function identityEntries(db: Knex, owner: IdentityOwner, scope?: ContextScope) {
  const query = identitySources(db, !!scope)
    .join('adaptive_entries as e', 'e.messageId', 'a.messageId')
    .leftJoin('adaptive_shared_lessons as shared', 'shared.entryId', 'e.id')
    .leftJoin('adaptive_identities as recipient', 'recipient.id', 'shared.recipientId')
    .leftJoin('adaptive_entries as original', 'original.id', 'shared.originalId')
    .where('i.userId', owner.userId)
    .where((q) =>
      q
        .where((b) =>
          b
            .whereNull('shared.entryId')
            .whereNot('e.author', 'shared')
            .where('i.identityKey', identityKey(owner)),
        )
        .orWhere((b) =>
          b
            .where('recipient.userId', owner.userId)
            .where('recipient.identityKey', identityKey(owner))
            .where('original.retired', false)
            .whereRaw('?? = ??', ['original.revision', 'shared.originalRevision']),
        ),
    );
  const invalidTargets = db('adaptive_entry_links as link')
    .where((q) =>
      q.whereRaw('?? = ??', ['link.entryId', 'e.id']).orWhereRaw('?? = ??', ['link.entryId', 'original.id']),
    )
    .where('link.relation', 'derived_from')
    .whereNotExists(
      identitySources(db, !!scope)
        .join('adaptive_entries as target', 'target.messageId', 'a.messageId')
        .whereRaw('?? = ??', ['target.id', 'link.targetId'])
        .whereRaw('?? = ??', ['target.revision', 'link.targetRevision'])
        .where('target.retired', false),
    );
  query.whereNotExists(invalidTargets);
  if (scope) query.where((q) => q.whereNull('shared.entryId').orWhereNot('i.mode', 'off'));
  if (scope?.fresh) query.whereRaw('1 = 0');
  applyContextScope(query, 's.projectId', owner.userId, scope);
  return query;
}

export const fields = ['e.*', 's.projectId', 's.conversationId', 's.observedAt as occurredAt'];

// Ancestor links are materialized at admission. Neither a restatement nor two entries
// derived from the same reflection constitute a second independent occasion.
export function requireIndependentEvidence(
  query: Knex.QueryBuilder,
  db: Knex,
  left: Knex.Raw,
  right: Knex.Raw,
) {
  const derived = () => db('adaptive_entry_links as origin').where('origin.relation', 'derived_from');
  query
    .whereNotExists(
      derived().where((q) =>
        q
          .where((a) => a.where('origin.entryId', left).where('origin.targetId', right))
          .orWhere((b) => b.where('origin.entryId', right).where('origin.targetId', left)),
      ),
    )
    .whereNotExists(
      derived()
        .join('adaptive_entry_links as sibling', 'sibling.targetId', 'origin.targetId')
        .where('sibling.relation', 'derived_from')
        .where('origin.entryId', left)
        .where('sibling.entryId', right),
    );
}

// Only the earlier, canonical wording is promoted by this directed relation. Both
// endpoints must still have their compared revisions and be visible to this scope.
export function semanticSupport(
  db: Knex,
  candidateId: Knex.Raw,
  candidateRevision: Knex.Raw,
  supportId: Knex.Raw,
  supportRevision: Knex.Raw,
) {
  return db('adaptive_tendency_support as link')
    .where('link.tendencyId', candidateId)
    .where('link.tendencyRevision', candidateRevision)
    .where('link.supportId', supportId)
    .where('link.supportRevision', supportRevision);
}

export function eligibleProfileEntries(
  db: Knex,
  owner: IdentityOwner,
  scope: ContextScope,
  omit?: (query: Knex.QueryBuilder) => void,
) {
  const evidence = identityEntries(db, owner, scope).where('e.retired', false).select(fields);
  const disputes = identityEntries(db, owner, scope)
    .join('adaptive_entry_links as edge', 'edge.entryId', 'e.id')
    .where('e.retired', false)
    .whereIn('edge.relation', ['contradicts', 'supersedes'])
    .whereRaw('?? = ??', ['edge.targetId', 'candidate.id'])
    .whereRaw('?? = ??', ['edge.targetRevision', 'candidate.revision']);
  if (omit) {
    omit(evidence);
    omit(disputes);
  }
  return db
    .from(evidence.clone().whereIn('e.kind', ['lesson', 'preference', 'reflection']).as('candidate'))
    .where((q) => q.where('candidate.pinned', true).orWhereNotExists(disputes))
    .where((q) =>
      q
        .where('candidate.pinned', true)
        .orWhere('candidate.author', 'owner')
        .orWhereExists(
          db
            .from(evidence.as('support'))
            .select(db.raw('1'))
            .where((q) =>
              q
                .where((exact) =>
                  exact
                    .whereRaw('?? = ??', ['support.kind', 'candidate.kind'])
                    .whereRaw('lower(??) = lower(??)', ['support.content', 'candidate.content']),
                )
                .orWhereExists(
                  semanticSupport(
                    db,
                    db.raw('??', ['candidate.id']),
                    db.raw('??', ['candidate.revision']),
                    db.raw('??', ['support.id']),
                    db.raw('??', ['support.revision']),
                  ),
                ),
            )
            .whereRaw('?? <> ??', ['support.conversationId', 'candidate.conversationId'])
            .whereRaw('?? <> ??', ['support.evidence', 'candidate.evidence'])
            .modify(
              requireIndependentEvidence,
              db,
              db.raw('??', ['support.id']),
              db.raw('??', ['candidate.id']),
            ),
        ),
    );
}
