import type { Knex } from 'knex';
import { enqueue, countDuplicate, KnexOutbox } from './KnexOutbox.js';
import { reservation } from '../../domain/EffectReservation.js';
import { changeLimit, changesUsed, pending, type Assignment } from '../../domain/Assignment.js';
import type { Store, OwnerSettings } from '../../application/Ports.js';
class Conflict extends Error {}
const table = 'delegations';
const codes = 'delegation_handoffs';
function fields(a: Assignment) {
  return {
    revision: a.revision,
    status: a.status,
    ...enqueue(a),
    due: a.nextCheckAt ? Date.parse(a.nextCheckAt) : null,
    body: JSON.stringify(a),
    lease: null,
    leaseUntil: null,
  };
}
const decode = (row: { body: string }): Assignment => JSON.parse(row.body);

// A new plan may run a recurring internal workflow only once the last run
// is known to have completed. External effects always retain their fence.
async function mayRunAgain(tx: Knex, userId: string, a: Assignment, earlierId: string) {
  if (pending(a)?.kind !== 'workflow' || earlierId === a.id) return false;
  const row = await tx(table).where({ userId, id: earlierId }).first('body');
  if (!row) return false;
  const earlier = decode(row);
  return earlier.status === 'completed' && earlier.updatedAt < a.createdAt;
}

export class KnexStore implements Store {
  readonly outbox: KnexOutbox;
  constructor(private readonly db: Knex) {
    this.outbox = new KnexOutbox(db);
  }
  async planning(userId: string, scope: Assignment) {
    const destination = [scope.projectId, scope.assistantId].join('/');
    const row = await this.db('delegation_continuity').where({ userId, destination }).first('body');
    return row ? JSON.parse(row.body).planning : undefined;
  }
  metrics(userId: string, now: number) {
    return this.outbox.metrics(userId, now);
  }
  async policy(userId: string) {
    const row = await this.db('delegation_policy').where({ userId }).first();
    return {
      revision: row?.revision ?? 0,
      frozen: !!row?.frozen,
      ...(row?.day ? { day: row.day as string, used: Number(row.used) } : {}),
      ...(row?.ownerDailyLimit != null ? { ownerDailyLimit: Number(row.ownerDailyLimit) } : {}),
      ...(row && !(row.contextAllowed ?? true) ? { contextAllowed: false } : {}),
    };
  }
  async setPolicy(userId: string, revision: number, frozen: boolean, settings: OwnerSettings = {}) {
    await this.db('delegation_policy')
      .insert({ userId, revision: 0, frozen: false })
      .onConflict('userId')
      .ignore();
    return (
      (await this.db('delegation_policy')
        .where({ userId, revision })
        .update({
          frozen,
          revision: revision + 1,
          ...(settings.contextAllowed === undefined ? {} : { contextAllowed: settings.contextAllowed }),
          ...(settings.ownerDailyLimit === undefined ? {} : { ownerDailyLimit: settings.ownerDailyLimit }),
        })) === 1
    );
  }
  async create(userId: string, a: Assignment) {
    await this.db(table).insert({ userId, id: a.id, ...fields(a) });
  }
  async load(userId: string, id: string) {
    const row = await this.db(table).where({ userId, id }).first();
    return row && decode(row);
  }
  async list(userId: string, limit?: number) {
    const query = this.db(table)
      .where({ userId })
      .select('body')
      .orderByRaw('case when due is null then 1 else 0 end')
      .orderBy('due')
      .orderBy('id');
    if (limit !== undefined) query.limit(limit);
    return (await query).map(decode);
  }
  async *scan(userId: string, batchSize: number, incomplete?: () => void) {
    let after: string | undefined;
    for (;;) {
      const query = this.db(table).where({ userId }).select('id', 'body').orderBy('id').limit(batchSize);
      if (after) query.where('id', '>', after);
      const records = await query;
      const batch: Assignment[] = [];
      for (const row of records) {
        try {
          const a = decode(row);
          if (a.id !== row.id) throw new Error('Assignment identity mismatch.');
          batch.push(a);
        } catch (error) {
          if (!incomplete) throw error;
          incomplete();
        }
      }
      if (batch.length) yield batch;
      if (records.length < batchSize) return;
      after = records.at(-1)!.id;
    }
  }
  async admit(userId: string, a: Assignment, revision: number, day: string, limit: number) {
    const step = pending(a);
    if (!step || step.status !== 'running' || !step.authorizedAt) return 'stale' as const;
    const effect = reservation(a, step);
    // Lock the account before the assignment in both SQL engines. Only an accepted
    // transition may consume an allowance, and a lost response must not refund it.
    return this.db.transaction(async (tx) => {
      const policies = 'delegation_policy';
      await tx(policies).insert({ userId, revision: 0, frozen: false }).onConflict('userId').ignore();
      const policy = await tx(policies).where({ userId }).forUpdate().first();
      if (policy.revision !== revision || policy.frozen) return 'stale' as const;
      // An earlier request can acquire the lock after a new UTC day has begun.
      // Never reset the counter backwards, including on a lagging replica.
      if (policy.day && policy.day > day) return 'stale' as const;
      const used = policy.day === day ? policy.used : 0;
      if (used >= Math.min(limit, policy.ownerDailyLimit ?? limit)) return 'limited' as const;
      const current = await tx(table)
        .where({ userId, id: a.id, revision: a.revision - 1 })
        .forUpdate()
        .first('body');
      if (!current) return 'stale' as const;
      const prior = decode(current);
      if (changeLimit(a) !== changeLimit(prior) || changesUsed(a) !== changesUsed(prior) + 1)
        return 'stale' as const;
      if (changesUsed(a) > changeLimit(prior)) return 'exhausted' as const;
      const target = { userId, key: effect.key };
      const earlier = await tx('delegation_effects').where(target).first();
      if (earlier && !(await mayRunAgain(tx, userId, a, earlier.assignmentId))) {
        await countDuplicate(tx, userId);
        return earlier.payload === effect.payload ? ('duplicate' as const) : ('conflict' as const);
      }
      const updated = await tx(table)
        .where({ id: a.id, userId, revision: a.revision - 1 })
        .update(fields(a));
      if (updated !== 1) return 'stale' as const;
      const record = { payload: effect.payload, assignmentId: a.id };
      await tx('delegation_effects')
        .insert({ ...target, ...record })
        .onConflict(['userId', 'key'])
        .merge(record);
      await tx(policies)
        .where({ userId })
        .update({ day, used: used + 1 });
      return 'ok' as const;
    });
  }
  async save(userId: string, a: Assignment, lease?: string) {
    const q = this.db(table).where({ id: a.id, userId, revision: a.revision - 1 });
    // The service stamps updatedAt with its clock after the provider read. Reject
    // an expired worker even when the next host has not reclaimed the row yet.
    if (lease) q.where({ lease }).where('leaseUntil', '>', Date.parse(a.updatedAt));
    return (await q.update(fields(a))) === 1;
  }
  async replace(userId: string, prior: Assignment, next: Assignment) {
    return this.db
      .transaction(async (tx) => {
        const ok = await tx(table)
          .where({ id: prior.id, userId, revision: prior.revision - 1 })
          .update(fields(prior));
        if (!ok) return false;
        const saved = await tx(table)
          .where({ id: next.id, userId, revision: next.revision - 1 })
          .update(fields(next));
        if (!saved) throw new Conflict();
        return true;
      })
      .catch((error) => {
        if (error instanceof Conflict) return false;
        throw error;
      });
  }
  async due(now: number) {
    await this.db(codes).where('expires', '<=', now).delete();
    // Offer one overdue check per owner before taking a second from any owner.
    // Rank eligible rows only, so a busy tenant's leases cannot stall the queue.
    const eligible = this.db(table)
      .select('userId', 'id', 'revision', 'due')
      .select(
        this.db.raw('row_number() over (partition by ?? order by ??, ??) as ??', [
          'userId',
          'due',
          'id',
          'position',
        ]),
      )
      .where('due', '<=', now)
      .where((q) => q.whereNull('leaseUntil').orWhere('leaseUntil', '<=', now));
    return this.db
      .from(eligible.as('eligible'))
      .select('userId', 'id', 'revision')
      .orderBy('position')
      .orderBy('due')
      .orderBy('id')
      .limit(32);
  }
  async lock(userId: string, id: string, revision: number, lease: string, now: number) {
    return (
      (await this.db(table)
        .where({ userId, id, revision })
        .where('due', '<=', now)
        .where((q) => q.whereNull('leaseUntil').orWhere('leaseUntil', '<=', now))
        .update({ lease, leaseUntil: now + 120000 })) === 1
    );
  }
  async renew(userId: string, id: string, revision: number, lease: string, now: number) {
    return (
      (await this.db(table)
        .where({ userId, id, revision, lease })
        .where('leaseUntil', '>', now)
        .update({ leaseUntil: now + 120000 })) === 1
    );
  }
  async share(userId: string, assignmentId: string, digest: string, expires: number) {
    await this.db(codes)
      .insert({ userId, assignmentId, digest, expires })
      .onConflict(['userId', 'assignmentId'])
      .merge({ digest, expires });
  }
  async consume(userId: string, digest: string, now: number) {
    const row = await this.db(codes).where({ userId, digest }).where('expires', '>', now).first();
    if (!row) return;
    const claimed = await this.db(codes).where({ userId, digest }).where('expires', '>', now).delete();
    return claimed === 1 ? row.assignmentId : undefined;
  }
}
