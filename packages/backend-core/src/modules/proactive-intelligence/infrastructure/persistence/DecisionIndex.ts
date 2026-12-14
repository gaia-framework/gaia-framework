import type { Knex } from 'knex';
import { digest } from '../../application/Selection.js';
import type { Account, Item } from '../../application/Ports.js';
import type { Candidate, Preferences } from '../../domain/Insight.js';

export async function recordRevision(tx: Knex, itemId: string, revision: number, at: number, reason: string) {
  await tx('insight_revisions').insert({ itemId, revision, at, reason });
  if (revision > 25)
    await tx('insight_revisions')
      .where({ itemId })
      .where('revision', '<=', revision - 25)
      .del();
}

export function binding(userId: string, kind: string, value: string) {
  return digest([userId, kind, value]);
}

function dependencies(userId: string, c: Candidate) {
  const refs = new Set<string>();
  function link(kind: string, id: string | undefined | null) {
    if (id) refs.add(binding(userId, kind, id));
  }
  link('source', c.projectId && 'project:' + c.projectId);
  link('source', c.assistantId && 'assistant:' + c.assistantId);
  link('kind', c.kind);
  link('origin', c.key);
  for (const e of c.evidence) {
    link('source', e.source);
    link('conversation', e.conversationId);
    link('message', e.messageId);
  }
  return [...refs];
}

export async function indexDecision(tx: Knex, row: Item, c: Candidate | undefined, previous?: Item) {
  const id = previous?.id ?? row.id;
  const version = (previous?.revision ?? 0) + 1;
  await recordRevision(tx, id, version, row.updatedAt, previous ? 'evidence_changed' : 'created');
  if (!c) return;
  const refs = dependencies(row.userId, c);
  await tx('insight_dependencies').where({ itemId: id }).del();
  await tx('insight_dependencies').insert(refs.map((binding) => ({ itemId: id, binding })));
}

export async function revokeDecisions(tx: Knex, account: Account, next: Preferences) {
  const { userId, settings } = account;
  const removed = [
    ...settings.sources.filter((s) => !next.sources.includes(s)).map((s) => binding(userId, 'source', s)),
    ...settings.categories.filter((k) => !next.categories.includes(k)).map((k) => binding(userId, 'kind', k)),
  ];
  if (!next.enabled || removed.length) await tx('insight_visits').where({ userId }).del();
  if (!removed.length) return;
  // Legacy decisions have no dependency rows. On revocation, any item we
  // cannot prove independent must also be removed, including its receipts.
  await tx('insight_items')
    .where({ userId })
    .where((q) =>
      q
        .whereIn('id', tx('insight_dependencies').whereIn('binding', removed).select('itemId'))
        .orWhereNotExists(
          tx('insight_dependencies').where('itemId', tx.ref('insight_items.id')).select('itemId'),
        ),
    )
    .del();
}
