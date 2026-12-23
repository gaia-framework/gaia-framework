import type { Knex } from 'knex';
import { TeamError, type TeamTaskSpec } from '../../../../domain/models/subagents/AgentTeam.js';

const ttl = 120_000;
const table = 'subagent_resource_leases';
const lost = () => new TeamError('team_resource_lost', 'The resource lease expired. Review the task before continuing.');

export async function acquireClaims(trx: Knex.Transaction, owner: { userId: string; rootRunId: string },
  childRunId: string, task: TeamTaskSpec, now = Date.now()) {
  const writes = task.resources ?? [];
  const keys = [...writes, ...task.readResources ?? []].sort();
  if (!keys.length) return;
  // The owner row serializes even the first writer for a previously unseen key.
  // Child inserts already hold PostgreSQL KEY SHARE on this row. NO KEY UPDATE
  // excludes competing admissions without deadlocking on those foreign keys.
  // SQLite already holds the write lock from admission.
  const { userId } = owner;
  if (trx.client.dialect === 'postgresql')
    await trx('users').where({ id: userId }).forNoKeyUpdate().first('id');
  const claims = () => trx(table).where({ userId }).whereIn('resource', keys);
  await claims().where('expiresAt', '<=', now).delete();
  const conflict = await claims().where(query => query.where({ exclusive: true }).orWhereIn('resource', writes)).first('resource');
  if (conflict) throw new TeamError('team_resource_busy', conflict.resource + ' is in use by another assignment.');
  await trx(table).insert(keys.map(resource => ({
    userId, rootRunId: owner.rootRunId, childRunId, resource, exclusive: writes.includes(resource), expiresAt: now + ttl,
  })));
}

// A lease belongs to one immutable child Run. No expired or superseded owner can revive it.
export async function verifyClaims(db: Knex, userId: string, childRunId: string, count: number, now = Date.now()) {
  const updated = await db(table).where({ userId, childRunId }).where('expiresAt', '>', now)
    .update({ expiresAt: now + ttl });
  if (updated !== count) throw lost();
}

export async function refreshClaims(db: Knex, now = Date.now()) {
  const due = await db(table).where('expiresAt', '<=', now + ttl / 2).first('childRunId');
  if (!due) return;
  await db(table).where('expiresAt', '<=', now).delete();
  // A live dispatcher owns queued and paused tasks until terminal settlement or deadline.
  const active = db('runs as c').join('runs as p', 'p.id', 'c.parentRunId')
    .join('subagent_roots as b', 'b.rootRunId', 'p.id')
    .whereIn('c.status', ['running', 'queued']).whereIn('p.status', ['running', 'queued'])
    .whereNull('c.cancelRequestedAt').whereNull('p.cancelRequestedAt')
    .where(q => q.whereNull('b.deadlineAt').orWhere('b.deadlineAt', '>', now))
    .select('c.id');
  await db(table).where('expiresAt', '>', now).where('expiresAt', '<=', now + ttl / 2)
    .whereIn('childRunId', active).update({ expiresAt: now + ttl });
}
