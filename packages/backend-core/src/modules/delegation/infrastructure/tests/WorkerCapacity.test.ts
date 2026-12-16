import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { Activity, sourceLimit } from '../../../activity/application/Activity.js';
import { time, type Assignment } from '../../domain/Assignment.js';
import { decision, epoch, fixture, worker } from './recovery/Worker.test.fixture.js';

async function backlog(db: Knex, owners: string[], count: number) {
  const batches = owners.flatMap((userId, index) =>
    Array.from({ length: count }, (_, slot) => {
      // Even the newest job of the first owner predates all jobs of the second.
      const due = epoch - (owners.length - index) * count + slot;
      const a: Assignment = {
        id: randomUUID(),
        revision: 1,
        objective: 'Check publication',
        permission: 'track',
        status: 'monitoring',
        steps: [{ label: 'npm fixture@1.0.0', kind: 'npm', status: 'pending', detail: '' }],
        createdAt: time(due - 1000),
        nextCheckAt: time(due),
        updatedAt: time(due - 1000),
        expiresAt: time(epoch + 86400000),
        failures: 0,
        detail: '',
        events: [],
        requests: [],
      };
      return { userId, due, id: a.id, revision: a.revision, body: JSON.stringify(a) };
    }),
  );
  await db.batchInsert('delegations', batches, 100);
}

describe('Delegation capacity and convergence', function () {
  this.timeout(20000);
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => {
    f = await fixture();
  });
  afterEach(async () => f.close());

  it('shares one sweep across sixteen owners and applies backpressure to provider outages', async () => {
    const { db, owner } = f;
    const others = Array.from({ length: 15 }, () => randomUUID());
    await db('users').insert(others.map((id) => ({ id })));
    const owners = [owner, ...others];
    await backlog(db, owners, 256);
    const app = worker(db, () => epoch);
    const batch = await app.store.due(epoch);
    assert.deepEqual(
      batch.map((r) => r.userId),
      [...owners, ...owners],
    );
    let calls = 0;
    app.proof.observe = async () => {
      calls++;
      throw new Error('Simulated connector outage');
    };
    await app.sweep();
    assert.equal(calls, 32);
    const next = await app.store.due(epoch);
    const failed = new Set(batch.map((r) => r.id));
    assert.ok(next.every((r) => !failed.has(r.id)));
    const updated = await db('delegations').whereIn('id', [...failed]);
    assert.equal(updated.length, 32);
    for (const row of updated) {
      assert.equal(row.revision, 2);
      assert.ok(Number(row.due) > epoch);
      assert.equal(JSON.parse(row.body).status, 'monitoring');
    }
    assert.equal((await db('receipts')).length, 0);
  });

  it('drains more owners than a sweep can hold across two hosts without repeated provider reads', async () => {
    const { db, other } = f;
    const owners = Array.from({ length: 65 }, () => randomUUID());
    await db('users').insert(owners.map((id) => ({ id })));
    await backlog(db, owners, 1);
    const readers: string[] = [];
    const hosts = [db, other].map((client) => worker(client, () => epoch));
    for (const app of hosts) {
      app.proof.observe = async (owner, _a, labels) => {
        readers.push(owner);
        return new Map([[labels[0], { done: true, detail: 'Verified' }]]);
      };
    }
    for (let i = 0; i < 3; i++) await Promise.all(hosts.map((app) => app.sweep()));
    assert.deepEqual(readers.sort(), owners.sort());
    assert.deepEqual(await hosts[0].store.due(epoch), []);
    assert.equal((await db('delegations').where({ revision: 2 })).length, 65);
  });

  it('reconciles a lost update hint on the next authorized read', async () => {
    const { db, other, owner } = f;
    const api = worker(db, () => epoch);
    const client = new Activity(
      worker(other, () => epoch),
      {},
    );
    const p = await api.propose(owner, { objective: 'Review ownership', permission: 'track' });
    const first = await client.page(owner, {});
    assert.equal(first.needsYou, 1);
    await api.change(owner, p.id, decision(1, 'stop'));
    const next = await client.page(owner, { section: 'history' });
    assert.equal(next.needsYou, 0);
    assert.equal(next.items[0].status, 'stopped');
    await assert.rejects(api.change(owner, p.id, decision(first.items[0].revision, 'start')));
  });

  it('finds the newest authorized conversational work beyond hidden windows', async () => {
    const { db, other, owner } = f;
    await backlog(db, [owner], sourceLimit * 3 + 6);
    const app = worker(other, () => epoch);
    const all = await app.store.list(owner);
    const allowed = new Set(all.slice(-21).map((a) => a.id));
    app.proof.visible = async (_owner, a) => a.id !== all.at(-1)!.id;
    const latest = await app.recent(owner, (a) => allowed.has(a.id));
    assert.deepEqual(
      latest.map((a) => a.id),
      all
        .slice(-16, -1)
        .reverse()
        .map((a) => a.id),
    );
    assert.ok(latest.every((a) => !('steps' in a)));
  });

  it('keeps later windows visible when a stored assignment is unreadable', async () => {
    const { db, owner } = f;
    await backlog(db, [owner], sourceLimit + 1);
    const damaged = await db('delegations').where({ userId: owner }).orderBy('id').first('id');
    await db('delegations').where({ id: damaged.id }).update({ body: '{' });
    const activity = new Activity(
      worker(db, () => epoch),
      {},
    );
    const summary = await activity.summary(owner);
    assert.equal(summary.active, sourceLimit);
    assert.deepEqual(summary.partial, ['delegation']);
  });

  it('counts beyond one SQL window and measures owner-scoped read latency', async () => {
    const { db, other, owner } = f;
    await backlog(db, [owner], sourceLimit + 1);
    const client = new Activity(
      worker(other, () => epoch),
      {},
    );
    const samples: number[] = [];
    for (let i = 0; i < 40; i++) {
      const start = performance.now();
      const result = await client.summary(owner);
      samples.push(performance.now() - start);
      assert.equal(result.active, sourceLimit + 1);
      assert.equal(result.needsYou, 0);
      assert.deepEqual(result.partial, []);
    }
    if (process.env.GAIA_ACTIVITY_BENCHMARK === '1') {
      const p95 = samples.sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1];
      console.info('Delegation summary p95 (ms)', p95.toFixed(1), 'samples', samples.length);
      assert.ok(p95 < 500);
    }
  });
});
