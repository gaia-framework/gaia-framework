import { createHash, randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import {
  supportedProposals,
  type ReflectionProposal,
} from '../../../../domain/models/identity/AdaptiveIdentity.js';
import { applyContextScope } from '../../dao/knex/ContextScopeQuery.js';
import { identitySources } from './AdaptiveSources.js';
import { eligibleProfileEntries, identityEntries, requireIndependentEvidence } from './IdentityEntryQuery.js';

export async function insertProposals(
  tx: Knex.Transaction,
  messageId: string,
  proposals: readonly ReflectionProposal[],
  source: string,
  now: number,
  allowComparison = false,
  feedbackId?: string,
): Promise<number> {
  let count = 0;
  for (const item of supportedProposals(proposals, source)) {
    // An explicit feedback decision has an independent undo key, even if
    // the same quote already supported a separate background reflection.
    if (
      !feedbackId &&
      (await tx('adaptive_entries')
        .where({ messageId, kind: item.kind, evidence: item.evidence })
        .whereNot('author', 'shared')
        .first('id'))
    )
      continue;
    const content = item.content.trim().normalize('NFC');
    const contentHash = createHash('sha256').update(content.toLowerCase()).digest('hex');
    const target =
      item.related &&
      (await identitySources(tx)
        .join('adaptive_entries as target', 'target.messageId', 'a.messageId')
        .join('memory_sources as current', 'current.messageId', tx.raw('?', [messageId]))
        .join('adaptive_sources as currentJob', 'currentJob.messageId', 'current.messageId')
        .whereRaw('?? = ??', ['i.id', 'currentJob.identityId'])
        .whereNot('target.messageId', messageId)
        .where((q) =>
          q
            .whereRaw('?? = ??', ['s.projectId', 'current.projectId'])
            .orWhere((c) => c.whereNull('s.projectId').whereNull('current.projectId')),
        )
        .where({
          'target.id': item.related.id,
          'target.revision': item.related.revision,
          'target.retired': false,
        })
        .whereNot('target.author', 'shared')
        .first('target.id', 'target.revision', 'target.pinned', 'i.userId', 'i.assistantId', 's.projectId'));
    if (item.related && !target) continue;
    const rows = await tx('adaptive_entries')
      .insert({
        id: feedbackId ?? randomUUID(),
        messageId,
        kind: item.kind,
        content,
        evidence: item.evidence,
        contentHash,
        author: 'identity',
        revision: 1,
        recordedAt: now,
      })
      .onConflict()
      .ignore()
      .returning('id');
    count += rows.length;
    if (rows.length && item.related) {
      const edge = {
        entryId: rows[0].id,
        targetId: item.related.id,
        targetRevision: item.related.revision,
        relation: item.related.relation,
      };
      if (target && !target.pinned && (edge.relation === 'contradicts' || edge.relation === 'supersedes')) {
        const project =
          target.projectId &&
          (await tx('projects').where({ id: target.projectId, userId: target.userId }).first('memoryMode'));
        const tendency = await eligibleProfileEntries(
          tx,
          { userId: target.userId, assistantId: target.assistantId },
          {
            version: 1,
            projectId: target.projectId,
            mode: project?.memoryMode === 'project-only' ? 'project-only' : 'default',
          },
        )
          .where('candidate.id', target.id)
          .first('candidate.id');
        if (tendency)
          await tx('adaptive_profile_changes').insert({
            id: randomUUID(),
            entryId: target.id,
            entryRevision: target.revision,
            retired: true,
            recordedAt: now,
            causeId: edge.entryId,
            causeRevision: 1,
          });
      }
      await tx('adaptive_entry_links').insert(edge);
      if (edge.relation === 'derived_from') {
        const ancestors = await tx('adaptive_entry_links')
          .where({ entryId: edge.targetId, relation: 'derived_from' })
          .select('targetId', 'targetRevision', 'relation');
        if (ancestors.length)
          await tx('adaptive_entry_links')
            .insert(ancestors.map((ancestor) => ({ ...ancestor, entryId: edge.entryId })))
            .onConflict()
            .ignore();
      }
    }
    if (!rows.length) continue;
    const sourceRecord = await identitySources(tx)
      .where('a.messageId', messageId)
      .first('i.id as identityId', 'i.userId', 'i.assistantId', 's.projectId', 's.conversationId');
    if (!sourceRecord) continue;
    const project =
      sourceRecord.projectId &&
      (await tx('projects')
        .where({ id: sourceRecord.projectId, userId: sourceRecord.userId })
        .first('memoryMode'));
    if (allowComparison && item.corroborates && !item.related) {
      const scope = {
        version: 1 as const,
        projectId: sourceRecord.projectId,
        mode: project?.memoryMode === 'project-only' ? ('project-only' as const) : ('default' as const),
      };
      const target = await identityEntries(
        tx,
        { userId: sourceRecord.userId, assistantId: sourceRecord.assistantId },
        scope,
      )
        .where({
          'a.identityId': sourceRecord.identityId,
          'e.id': item.corroborates.id,
          'e.revision': item.corroborates.revision,
          'e.retired': false,
        })
        .whereNot('e.author', 'shared')
        .whereNot('e.evidence', item.evidence)
        .whereNot('s.conversationId', sourceRecord.conversationId)
        .modify(requireIndependentEvidence, tx, tx.raw('??', ['e.id']), tx.raw('?', [rows[0].id]))
        .first('e.id', 'e.revision', 'e.content', 'e.kind');
      if (
        target &&
        (target.kind !== 'experience' || item.kind !== 'experience') &&
        (target.kind !== item.kind || target.content.toLowerCase() !== content.toLowerCase())
      ) {
        const previousIsTendency = target.kind !== 'experience';
        const tendencyId = previousIsTendency ? target.id : rows[0].id;
        const tendencyRevision = previousIsTendency ? target.revision : 1;
        const supportId = previousIsTendency ? rows[0].id : target.id;
        const supportRevision = previousIsTendency ? 1 : target.revision;
        await tx('adaptive_tendency_support').insert({
          tendencyId,
          tendencyRevision,
          supportId,
          supportRevision,
        });
        await tx('adaptive_profile_changes').insert({
          id: randomUUID(),
          entryId: tendencyId,
          entryRevision: tendencyRevision,
          causeId: supportId,
          causeRevision: supportRevision,
          retired: false,
          recordedAt: now,
        });
      }
    }
    if (item.kind === 'experience') continue;
    const support = identitySources(tx)
      .join('adaptive_entries as e', 'e.messageId', 'a.messageId')
      .where({
        'i.id': sourceRecord.identityId,
        'e.kind': item.kind,
        'e.retired': false,
      })
      .whereRaw('lower(??) = lower(?)', ['e.content', content])
      .whereNot('s.conversationId', sourceRecord.conversationId)
      .whereNot('e.evidence', item.evidence)
      .modify(requireIndependentEvidence, tx, tx.raw('??', ['e.id']), tx.raw('?', [rows[0].id]));
    applyContextScope(support, 's.projectId', sourceRecord.userId, {
      version: 1,
      projectId: sourceRecord.projectId,
      mode: project?.memoryMode === 'project-only' ? 'project-only' : 'default',
    });
    const supporting = await support
      .orderBy('e.recordedAt', 'desc')
      .orderBy('e.id')
      .first('e.id', 'e.revision');
    if (supporting)
      await tx('adaptive_profile_changes').insert({
        id: randomUUID(),
        entryId: rows[0].id,
        entryRevision: 1,
        causeId: supporting.id,
        causeRevision: supporting.revision,
        retired: false,
        recordedAt: now,
      });
  }
  return count;
}
