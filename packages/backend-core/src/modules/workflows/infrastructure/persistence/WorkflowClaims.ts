import type { Knex } from 'knex';

const MAX_ACTIVE_PER_OWNER = 4;
const leaseSeconds = 60;
const epoch = '1970-01-01T00:00:00.000Z';
export function workflowDatabaseTime(db: Knex | Knex.Transaction, seconds = 0) {
  if (db.client.config.client === 'pg') {
    return db.raw(
      "to_char((clock_timestamp() + (? * interval '1 second')) at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')",
      [seconds],
    );
  }
  return db.raw("strftime('%Y-%m-%dT%H:%M:%fZ','now',?)", [seconds + ' seconds']);
}
export function leaseExpiry(db: Knex | Knex.Transaction) {
  return workflowDatabaseTime(db, leaseSeconds);
}
export function withDueLease(q: Knex.QueryBuilder, db: Knex | Knex.Transaction, kind: string) {
  return q
    .where({ runtimeKind: kind, runtimeHold: false })
    .where('readyAt', '<=', workflowDatabaseTime(db))
    .where((b) => b.whereNull('leaseToken').orWhere('leaseUntil', '<=', workflowDatabaseTime(db)));
}
export function fenced(q: Knex.QueryBuilder, db: Knex | Knex.Transaction) {
  return q.where('leaseUntil', '>', workflowDatabaseTime(db));
}
export async function ensureWorkflowOwner(trx: Knex.Transaction, userId: string) {
  await trx('workflow_worker_owners').insert({ userId, lastClaimAt: epoch }).onConflict('userId').ignore();
}
export function fairCandidates(db: Knex, kind: string, id?: string, nodeId?: string) {
  const live = db('workflow_executions as owned')
    .count('*')
    .whereRaw('?? = ??', ['owned.userId', 'workflow_executions.userId'])
    .where('owned.leaseUntil', '>', workflowDatabaseTime(db));
  const query = withDueLease(db('workflow_executions'), db, kind)
    .join('workflow_worker_owners as owner', 'owner.userId', 'workflow_executions.userId')
    .whereRaw('(?) < ?', [live, MAX_ACTIVE_PER_OWNER]);
  if (id) query.where('workflow_executions.id', id);
  if (nodeId) query.where('workflow_executions.currentNodeId', nodeId);
  return query
    .select('workflow_executions.id', 'workflow_executions.currentNodeId', 'workflow_executions.userId')
    .orderBy('owner.lastClaimAt')
    .orderBy('readyAt')
    .orderBy('updatedAt')
    .orderBy('workflow_executions.id')
    .limit(16);
}
export async function reserveOwner(trx: Knex.Transaction, userId: string) {
  // Lock this owner's admissions before counting concurrent workers. Idle waits have no lease.
  await trx('workflow_worker_owners')
    .where({ userId })
    .update({ lastClaimAt: trx.ref('lastClaimAt') });
  const [{ count }] = await trx('workflow_executions')
    .where({ userId })
    .where('leaseUntil', '>', workflowDatabaseTime(trx))
    .count({ count: '*' });
  if (Number(count) >= MAX_ACTIVE_PER_OWNER) return false;
  await trx('workflow_worker_owners')
    .where({ userId })
    .update({ lastClaimAt: workflowDatabaseTime(trx) });
  return true;
}
