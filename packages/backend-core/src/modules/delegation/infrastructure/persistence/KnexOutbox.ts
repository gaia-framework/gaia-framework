import type { Knex } from 'knex';
import type { Assignment } from '../../domain/Assignment.js';
import type { Delivery, Metrics, Outbox } from '../../application/Ports.js';

const queue = 'delegations';
const counters = 'delegation_counters';

export async function countDuplicate(tx: Knex, userId: string) {
  await tx(counters).insert({ userId }).onConflict('userId').ignore();
  await tx(counters).where({ userId }).increment('duplicateChangesBlocked');
}

// The notice points to current state. Coalesce obsolete revisions instead of
// resurrecting, for example, a decision the user has already made.
export function enqueue(a: Assignment) {
  const noticeSince = Date.parse(a.updatedAt);
  return { noticeSince, noticeDue: noticeSince, noticeLease: null, noticeAttempts: 0 };
}

export class KnexOutbox implements Outbox {
  constructor(private readonly db: Knex) {}

  async due(now: number): Promise<Delivery[]> {
    const eligible = this.db(queue)
      .select('userId', 'id', 'revision', 'noticeDue')
      .select(
        this.db.raw('row_number() over (partition by ?? order by ??, ??) as ??', [
          'userId',
          'noticeDue',
          'id',
          'position',
        ]),
      )
      .where('noticeDue', '<=', now);
    return this.db
      .from(eligible.as('eligible'))
      .select('userId', 'id', 'revision')
      .orderBy('position')
      .orderBy('noticeDue')
      .orderBy('id')
      .limit(32);
  }

  async claim(row: Delivery, noticeLease: string, now: number) {
    const count = await this.db(queue)
      .where(row)
      .where('noticeDue', '<=', now)
      .update({
        noticeLease,
        noticeDue: now + 120000,
        noticeAttempts: this.db.raw('?? + 1', ['noticeAttempts']),
      });
    return count === 1;
  }

  async delivered(row: Delivery, noticeLease: string) {
    await this.db(queue)
      .where({ ...row, noticeLease })
      .update({ noticeSince: null, noticeDue: null, noticeLease: null });
  }

  async retry(row: Delivery, noticeLease: string, now: number) {
    const key = { ...row, noticeLease };
    const found = await this.db(queue).where(key).first('noticeAttempts');
    if (!found) return;
    const delay = Math.min(3600000, 5000 * 2 ** Math.min(10, found.noticeAttempts - 1));
    await this.db(queue)
      .where(key)
      .update({
        noticeDue: now + delay,
        noticeLease: null,
        noticeRetries: this.db.raw('?? + 1', ['noticeRetries']),
      });
  }

  async metrics(userId: string, now: number): Promise<Metrics> {
    const [pending, total, assignments] = await Promise.all([
      this.db(queue)
        .where({ userId })
        .count('noticeSince as count')
        .min('noticeSince as oldest')
        .sum('noticeRetries as retries')
        .first(),
      this.db(counters).where({ userId }).first(),
      this.db('delegations')
        .select('status')
        .where({ userId })
        .whereIn('status', ['completed', 'failed', 'uncertain'])
        .groupBy('status')
        .count('* as count'),
    ]);
    const count = (status: string) => Number(assignments.find((r) => r.status === status)?.count ?? 0);
    return {
      pendingNotifications: Number(pending?.count ?? 0),
      oldestPendingSeconds: Math.max(0, Math.floor((now - Number(pending?.oldest ?? now)) / 1000)),
      retries: Number(pending?.retries ?? 0),
      duplicateChangesBlocked: Number(total?.duplicateChangesBlocked ?? 0),
      uncertain: count('uncertain'),
      failed: count('failed'),
      completed: count('completed'),
    };
  }
}
