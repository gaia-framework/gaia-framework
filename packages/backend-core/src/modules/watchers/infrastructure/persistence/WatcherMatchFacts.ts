import type { Knex } from 'knex';
import { PERSONAL_CONTEXT_SCOPE } from '../../../../core/domain/models/projects/ContextScope.js';
import type { CheckClaim } from '../../domain/WatcherRepository.js';
import type { WatcherDecision } from '../../domain/Watcher.js';

/** Called after the fenced settlement locked the Watcher and accepted its final decision. */
export async function recordWatcherMatch(
  trx: Knex.Transaction,
  claim: CheckClaim,
  decision: WatcherDecision,
  at: string,
): Promise<void> {
  if (decision.decision !== 'notify') return;

  const { watcher, checkId } = claim;
  const [row] = await trx('watchers')
    .where({ id: watcher.id, userId: watcher.userId })
    .increment('matchSequence', 1)
    .returning('matchSequence');
  const payload = {
    watcherId: watcher.id,
    checkId,
    revision: watcher.revision,
    occurredAt: at,
    summary: decision.summary,
    ...(decision.items ? { items: decision.items } : {}),
  };
  await trx('watcher_match_facts').insert({
    watcherId: watcher.id,
    userId: watcher.userId,
    sequence: row.matchSequence,
    checkId,
    revision: watcher.revision,
    occurredAt: at,
    expiresAt: claim.expiresAt ?? null,
    scopeJson: JSON.stringify(watcher.contextScope ?? PERSONAL_CONTEXT_SCOPE),
    payloadJson: JSON.stringify(payload),
  });
}
