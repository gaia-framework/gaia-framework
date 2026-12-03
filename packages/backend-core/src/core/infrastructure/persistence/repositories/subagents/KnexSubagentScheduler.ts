import type { Knex } from 'knex';
import type { SubagentScheduling } from '../../../../domain/models/subagents/SubagentScheduling.js';

/** Selection and capacity checks run under one database lock, including across dispatch hosts. */
export class KnexSubagentScheduler {
  async lock(trx: Knex.Transaction): Promise<number> {
    await trx('subagent_scheduler').where({ id: 1 }).increment('revision', 1);
    const row = await trx('subagent_scheduler').where({ id: 1 }).first('revision');
    return Number(row.revision);
  }

  async select(trx: Knex.Transaction, now: Date, policy: SubagentScheduling): Promise<string | undefined> {
    // Expired dispatch leases already own capacity; recovery must work even at the cap.
    const expired = await trx('subagent_admissions as a').join('subagents as s', 's.id', 'a.subagentId')
      .where('s.lifecycle', 'open').where('a.state', 'dispatching')
      .whereRaw('?? = ??', ['s.currentRunId', 'a.runId'])
      .where('a.leaseExpiresAt', '<=', now.getTime()).where('a.nextAttemptAt', '<=', now.getTime())
      .orderBy('a.leaseExpiresAt').orderBy('a.runId').first('s.id');

    if (expired) return String(expired.id);

    const active = trx('subagent_admissions').whereIn('state', ['dispatching', 'running']);
    const count = await active.clone().count({ count: '*' }).first();

    if (Number(count?.count ?? 0) >= policy.maxConcurrent) return undefined;

    const perUser = active.clone().select('userId').count({ activeCount: '*' }).groupBy('userId').as('capacity');
    const row = await trx('subagent_admissions as a')
      .join('subagents as s', 's.id', 'a.subagentId')
      .join('subagent_roots as root', 'root.rootRunId', 'a.rootRunId')
      .join('runs as parent', 'parent.id', 'a.parentRunId')
      .leftJoin('subagent_user_scheduling as turn', 'turn.userId', 's.userId')
      .leftJoin(perUser, 'capacity.userId', 's.userId')
      .where({ 's.lifecycle': 'open', 'a.state': 'queued' }).whereNull('s.currentRunId')
      .whereIn('parent.status', ['queued', 'running']).whereNull('parent.cancelRequestedAt')
      .where(builder => builder.whereNull('parent.statusDetail').orWhereNot('parent.statusDetail', 'waiting_for_budget'))
      .whereRaw('?? < ??', ['root.activeCount', 'root.maxConcurrent'])
      .where('a.nextAttemptAt', '<=', now.getTime())
      .whereNotExists(trx('subagent_admissions as earlier').select(trx.raw('1'))
        .whereRaw('?? = ??', ['earlier.subagentId', 's.id']).where('earlier.state', 'queued')
        .whereRaw('?? < ??', ['earlier.sequence', 'a.sequence']))
      .whereRaw('COALESCE(??, 0) < ?', ['capacity.activeCount', this.userCapacity(trx, policy)])
      .orderByRaw('COALESCE(??, 0) ASC', ['turn.lastServed'])
      .orderBy('a.createdAt').orderBy('a.runId').first('s.id');

    return row ? String(row.id) : undefined;
  }

  async recordTurn(trx: Knex.Transaction, userId: string, revision: number): Promise<void> {
    await trx('subagent_user_scheduling').insert({ userId, lastServed: revision })
      .onConflict('userId').merge({ lastServed: revision });
  }

  private userCapacity(trx: Knex.Transaction, policy: SubagentScheduling): Knex.Raw {
    const overrides = Object.entries(policy.userLimits);
    const fallback = Math.min(policy.maxConcurrentPerUser, policy.maxConcurrent);
    if (!overrides.length) return trx.raw('?', [fallback]);

    const branches = overrides.map(() => 'WHEN ? THEN ?').join(' ');
    const values = overrides.flatMap(([userId, limit]) => [userId, Math.min(limit, policy.maxConcurrent)]);
    return trx.raw(`CAST(CASE ?? ${branches} ELSE ? END AS BIGINT)`, ['s.userId', ...values, fallback]);
  }
}
