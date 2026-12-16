import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { time } from '../../domain/Assignment.js';
import * as controls from '../persistence/db/knex/migrations/delegations/20261215000005_owner_controls.js';
import type { Request } from './recovery/Worker.test.child.js';
import { decision, epoch, fixture, worker } from './recovery/Worker.test.fixture.js';

async function killAt(request: Request) {
  const source = import.meta.url.endsWith('.ts');
  const script = new URL(
    source ? './recovery/Worker.test.child.ts' : './recovery/Worker.test.child.js',
    import.meta.url,
  );
  const child = fork(script, { execArgv: source ? ['--import', 'tsx'] : [] });
  const result = once(child, 'exit');
  const timeout = setTimeout(() => child.kill('SIGKILL'), 10000);
  try {
    const checkpoint = once(child, 'message');
    child.send(request);
    const [observed] = await Promise.race([checkpoint, result]);
    assert.equal(observed, request.fault);
    assert.ok(child.kill('SIGKILL'));
  } finally {
    clearTimeout(timeout);
    if (!child.killed) child.kill('SIGKILL');
    await result;
  }
}

describe('Delegation worker recovery', function () {
  this.timeout(20000);
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => {
    f = await fixture();
  });
  afterEach(async () => f.close());

  for (const fault of ['before-dispatch', 'accepted', 'checkpoint', 'verifying'] as const) {
    it('recovers by readback after killing the worker at ' + fault, async () => {
      const { db, other, owner, location } = f;
      const app = worker(db, () => epoch);
      const proposal = await app.propose(owner, {
        objective: 'Run the release rehearsal',
        permission: 'review',
        steps: ['workflow ' + randomUUID()],
      });
      const { id, revision } = await app.change(owner, proposal.id, decision(1, 'start'));
      await killAt({ owner, id, revision, location, fault });

      // No outstanding queue delivery survives. Two fresh hosts compete on SQL alone.
      const recoveryTime = epoch + 125000;
      const hosts = [db, other].map((client) => worker(client, () => recoveryTime, true));
      await Promise.all(hosts.map((host) => host.sweep()));
      const recovered = await hosts[0].get(owner, id);
      const accepted = fault !== 'before-dispatch';
      assert.equal(recovered.status, accepted ? 'completed' : 'uncertain');
      assert.equal(recovered.steps[0].status, accepted ? 'verified' : 'running');
      assert.equal(!!recovered.result, accepted);
      assert.equal(recovered.steps[0].executionId, (await db('receipts').first())?.id);
      await assert.rejects(app.change(owner, id, decision(revision, 'approve')));
      await worker(other, () => epoch + 86400000).sweep();
      assert.equal((await db('receipts')).length, Number(accepted));
      assert.equal((await db('delegation_policy').where({ userId: owner }).first()).used, 1);
    });
  }

  it('fences expired results even without a replacement and rejects a late response after takeover', async () => {
    const { db, other, owner } = f;
    const app = worker(db, () => epoch);
    const first = app.store;
    const second = worker(other, () => epoch).store;
    const proposal = await app.propose(owner, { objective: 'Review the plan', permission: 'track' });
    const { id, revision } = proposal;
    const due = epoch + 86400000;
    const original = randomUUID();
    const replacement = randomUUID();
    assert.equal(await first.lock(owner, id, revision, original, due - 1), false);
    assert.ok(await first.lock(owner, id, revision, original, due));
    assert.equal(await second.lock(owner, id, revision, replacement, due + 119999), false);
    const late = { ...(await app.read(owner, id)), revision: revision + 1, updatedAt: time(due + 120000) };
    assert.equal(await first.save(owner, late, original), false);
    assert.ok(await second.lock(owner, id, revision, replacement, due + 120000));
    assert.equal(await first.save(owner, late, original), false);
    assert.ok(await second.save(owner, late, replacement));
    assert.equal(await first.save(owner, late, original), false);
  });

  it('prevents a lagging worker from resetting a newer daily allowance at midnight', async () => {
    const { db, owner, other } = f;
    const midnight = epoch + 3600000;
    const first = worker(db, () => midnight - 1);
    const current = worker(other, () => midnight);
    const review = async () => {
      const proposed = await first.propose(owner, {
        objective: 'Check the publication',
        permission: 'review',
        steps: ['workflow ' + randomUUID()],
      });
      return first.change(owner, proposed.id, decision(proposed.revision, 'start'));
    };
    const one = await review();
    const two = await review();
    await current.change(owner, one.id, decision(one.revision, 'approve'));
    await assert.rejects(first.change(owner, two.id, decision(two.revision, 'approve')), /changed/);
    assert.equal((await db('receipts')).length, 1);
    await current.change(owner, two.id, decision(two.revision, 'approve'));
    const policy = await db('delegation_policy').where({ userId: owner }).first();
    assert.equal(policy.day, '2028-03-01');
    assert.equal(policy.used, 2);
  });

  it('preserves existing policies on upgrade and reads existing receipts during a read-only rollback', async () => {
    const { db, other, owner } = f;
    const app = worker(db, () => epoch);
    await controls.down(db);
    await app.policy(owner, { revision: 0, frozen: true });
    const p = await app.propose(owner, {
      objective: 'Rehearse the migration',
      permission: 'review',
      steps: ['workflow ' + randomUUID()],
    });
    await controls.up(db);
    assert.deepEqual(await app.store.policy(owner), { revision: 1, frozen: true });
    await app.policy(owner, { revision: 1, frozen: false });
    const started = await app.change(owner, p.id, decision(1, 'start'));
    const sent = await app.change(owner, p.id, decision(started.revision, 'approve'));
    const receipt = (await db('receipts').first()).id;
    assert.ok(receipt);
    // Leave the upgraded schema intact. Verify reads on a SQL connection that
    // refuses all writes, as during a rollback with the workers stopped.
    const postgres = !!process.env.GAIA_ACTIVITY_TEST_POSTGRES;
    if (!postgres) await other.raw('PRAGMA query_only = ON');
    try {
      await assert.rejects(
        other.transaction(async (tx) => {
          if (postgres) await tx.raw('SET TRANSACTION READ ONLY');
          const audit = worker(tx, () => epoch, true);
          const current = await audit.get(owner, p.id);
          assert.equal(current.steps[0].executionId, receipt);
          assert.equal(current.revision, sent.revision);
          assert.equal((await tx('delegation_policy').where({ userId: owner }).first()).used, 1);
          await tx('delegations').where({ userId: owner }).update({ due: null });
        }),
        /read.only|readonly/i,
      );
    } finally {
      if (!postgres) await other.raw('PRAGMA query_only = OFF');
    }
    await worker(db, () => epoch + 5000, true).sweep();
    assert.equal((await app.get(owner, p.id)).status, 'completed');
    assert.equal((await db('receipts')).length, 1);
  });

  it('restores an older snapshot with writes suspended, retires the stale grant and preserves the receipt', async () => {
    const { db, other, owner } = f;
    let now = epoch;
    const app = worker(db, () => now);
    const p = await app.propose(owner, {
      objective: 'Check the documents',
      permission: 'selected',
      steps: ['wait ' + time(now + 60000), 'remind ' + time(now + 3600000) + ' Review documents'],
    });
    const granted = await app.change(owner, p.id, decision(1, 'authorize'));
    const snapshot = await db('delegations').where({ userId: owner }).first();
    now += 60000;
    await app.sweep();
    assert.equal((await db('receipts')).length, 1);
    await db.transaction(async (tx) => {
      await tx('delegations').where({ id: p.id }).update(snapshot);
      await tx('delegation_policy').where({ userId: owner }).delete();
    });
    const restored = worker(other, () => now, true);
    assert.equal((await restored.read(owner, p.id)).revision, granted.revision);
    await restored.policy(owner, { revision: 0, frozen: true });
    await restored.sweep();
    const held = await restored.read(owner, p.id);
    assert.equal(held.status, 'review');
    assert.equal(held.reminderGrant, undefined);
    await assert.rejects(restored.change(owner, p.id, decision(held.revision, 'approve')), /frozen/);
    await assert.rejects(restored.policy(owner, { revision: 1, frozen: false }));
    // The destination accepted this operation after the backup. Retire the
    // restored plan before reopening writes. Do not approve it a second time.
    const receipt = await db('receipts').where({ owner, assignment: p.id }).first();
    assert.ok(receipt);
    await restored.change(owner, p.id, decision(held.revision, 'stop'));
    await app.policy(owner, { revision: 1, frozen: false });
    now += 300000;
    await app.sweep();
    assert.equal((await app.get(owner, p.id)).status, 'stopped');
    assert.deepEqual(await db('receipts'), [receipt]);
  });
});
