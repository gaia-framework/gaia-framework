import type { Knex } from 'knex';
import { createHash } from 'node:crypto';
import { day } from '../../domain/Insight.js';
import type { Account } from '../../application/Ports.js';
import { investigating } from '../../application/continuity/GoalProgress.js';
import { comparison, explainComparison, type Investigate } from '../connected/github/Comparison.js';

const ledger = 'insight_reservations';
const bucket = 'investigation';
export function investigator(
  db: Knex,
  owner: Account,
  source: string,
  signal: AbortSignal,
  clock = Date.now,
): Investigate {
  return async (failure, lookup) => {
    const now = clock();
    const { userId, revision } = owner;
    const limit = owner.continuity?.investigationLimit ?? 6;
    if (!limit || !investigating(owner) || !owner.settings.sources.includes(source)) return;
    const key = createHash('sha256')
      .update(JSON.stringify([source, owner.grantedAt?.[source], failure]))
      .digest('hex');
    const effect = 'comparison:' + key;
    const claim = await db.transaction(async (tx) => {
      const allowed = await tx('insight_accounts')
        .where({ userId, revision, enabled: true })
        .update({ revision });
      if (!allowed) return;
      const existing = await tx(ledger).where({ userId, effect, bucket }).first();
      if (existing && Number(existing.at) > now - day)
        return { cached: existing.comparison as string | null };
      const recent = await tx(ledger)
        .where({ userId, bucket })
        .where('at', '>', now - day)
        .limit(limit);
      if (recent.length >= limit) return;
      if (existing) await tx(ledger).where({ userId, effect, bucket }).del();
      await tx(ledger).insert({ userId, effect, bucket, at: now });
      return { cached: undefined };
    });
    if (!claim) return;
    if (claim.cached !== undefined)
      return claim.cached ? explainComparison(comparison.parse(JSON.parse(claim.cached))) : undefined;
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
    bounded.throwIfAborted();
    const result = await lookup(bounded);
    if (!result || bounded.aborted) return;
    const safe = comparison.parse(result);
    const written = await db(ledger)
      .where({ userId, effect, bucket, at: now })
      .whereExists(db('insight_accounts').select('userId').where({ userId, revision, enabled: true }))
      .update({ comparison: JSON.stringify(safe) });
    return written ? explainComparison(safe) : undefined;
  };
}
