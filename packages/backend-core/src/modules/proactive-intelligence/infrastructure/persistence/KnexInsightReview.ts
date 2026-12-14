import type { Knex } from 'knex';
import { day, iso, type Scope } from '../../domain/Insight.js';
import type { ReviewStore } from '../../application/Review.js';
import type { Account, Item } from '../../application/Ports.js';
import { digest } from '../../application/Selection.js';

const key = (userId: string, scope: Scope) => ({
  userId,
  scope: digest([userId, scope.projectId, scope.assistantId]),
});
const visits = 'insight_visits';

export class KnexInsightReview implements ReviewStore {
  constructor(private readonly db: Knex) {}

  async visit(userId: string, scope: Scope) {
    const visit = await this.db(visits).where(key(userId, scope)).first('at');
    return visit ? Number(visit.at) : null;
  }

  async acknowledge(a: Account, scope: Scope, previous: number | null, rows: Item[], now: number) {
    const { userId, revision } = a;
    return this.db.transaction(async (tx) => {
      if (!(await tx('insight_accounts').where({ userId, revision, enabled: true }).update({ revision })))
        return false;
      if ((await new KnexInsightReview(tx).visit(userId, scope)) !== previous) return false;
      const ids = rows.map((r) => r.id);
      const current = await tx('insight_items')
        .where({ userId, ...scope })
        .whereIn('id', ids)
        .where('expires', '>', now)
        .forUpdate()
        .select('id', 'revision', 'digest', 'reviewedDigest');
      if (
        !rows.every((row) =>
          current.some(
            (r) =>
              r.id === row.id &&
              r.revision === row.revision &&
              r.digest === row.digest &&
              r.reviewedDigest !== row.digest,
          ),
        )
      )
        return false;
      await tx('insight_items')
        .where({ userId, ...scope })
        .whereIn('id', ids)
        .update({ reviewedDigest: tx.ref('digest') });
      await tx(visits)
        .insert({ ...key(userId, scope), at: now })
        .onConflict(['userId', 'scope'])
        .merge(['at']);
      return true;
    });
  }

  async usage(userId: string, date: string, now: number, ids: string[]) {
    const rows = await this.db('insight_reservations')
      .where({ userId })
      .andWhere((q) =>
        q
          .where('bucket', 'alert:' + date)
          .orWhere((b) => b.where('bucket', 'like', 'alert:%').where('at', '>', now - day)),
      )
      .select('effect', 'at')
      .orderBy('at', 'desc');
    // A crash between reservation and dispatch still consumes this effect
    // after it has dropped out of the rolling daily allowance.
    const reserved = new Set<string>();
    for (let i = 0; i < ids.length; i += 250) {
      const effects = await this.db('insight_reservations')
        .where({ userId })
        .whereIn(
          'effect',
          ids.slice(i, i + 250).map((id) => 'alert:' + id),
        )
        .pluck('effect');
      for (const key of effects) reserved.add(key);
    }
    return {
      count: rows.length,
      last: rows.length ? Number(rows[0].at) : null,
      briefed: rows.some((r) => r.effect === 'digest:' + date),
      reserved,
    };
  }

  async revisions(userId: string, id: string) {
    const history = await this.db('insight_revisions as r')
      .join('insight_items as i', 'i.id', 'r.itemId')
      .where({ 'i.userId': userId, 'r.itemId': id })
      .whereNotIn('i.state', ['withdrawn', 'expired'])
      .select('r.revision', 'r.reason', 'r.at')
      .orderBy('r.revision', 'desc')
      .limit(25);
    return history.map((r) => ({ revision: Number(r.revision), reason: r.reason, at: iso(Number(r.at)) }));
  }
}
