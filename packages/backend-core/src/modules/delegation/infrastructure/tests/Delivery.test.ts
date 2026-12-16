import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DelegationService } from '../../application/DelegationService.js';
import { proposal } from '../../application/Input.js';
import { publishActivity } from '../ActivityPublisher.js';
import { reservation } from '../../domain/EffectReservation.js';
import { type Step, time } from '../../domain/Assignment.js';
import * as delivery from '../persistence/db/knex/migrations/delegations/20261215000006_delivery.js';
import { decision, epoch, fixture, worker } from './recovery/Worker.test.fixture.js';

const action = () => 'workflow ' + randomUUID();
const request = (steps: string[], changeLimit?: number) =>
  proposal.parse({ objective: 'Check the release', permission: 'review', steps, changeLimit });

describe('Durable Activity delivery and effect admission', function () {
  this.timeout(30000);
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => {
    f = await fixture();
  });
  afterEach(async () => f.close());

  it('recovers a failed publication after restart, backs off and fences an abandoned delivery lease', async () => {
    const { db, other, owner } = f;
    const source = worker(db, () => epoch);
    const first = new DelegationService(
      source.store,
      source.proof,
      source.capabilities,
      () => epoch,
      async () => {
        throw new Error('Offline');
      },
    );
    const p = await first.propose(owner, request([action()]));
    const unreachable = await first.settings(owner);
    assert.equal(unreachable.metrics?.pendingNotifications, 1);
    assert.equal(unreachable.metrics?.retries, 1);
    assert.equal((await first.settings(randomUUID())).metrics?.retries, 0);
    const row = { userId: owner, id: p.id, revision: p.revision };
    const outbox = source.store.outbox!;
    assert.deepEqual(await outbox.due(epoch + 4999), []);
    assert.deepEqual(await outbox.due(epoch + 5000), [row]);
    const lease = randomUUID();
    assert.ok(await outbox.claim(row, lease, epoch + 5000));
    assert.equal(await outbox.claim(row, randomUUID(), epoch + 124999), false);
    const attempts: string[] = [];
    const hosts = [db, other].map((client) => {
      const app = worker(client, () => epoch);
      return new DelegationService(
        app.store,
        app.proof,
        app.capabilities,
        () => epoch + 125000,
        async (_user, a) => {
          attempts.push(a.id);
          await outbox.delivered(row, lease);
          await outbox.retry(row, lease, epoch + 125000);
          const metrics = await app.store.metrics!(owner, epoch + 125000);
          assert.equal(metrics.oldestPendingSeconds, 125);
          assert.equal(metrics.pendingNotifications, 1);
        },
      );
    });
    await Promise.all(hosts.map((app) => app.sweep()));
    assert.deepEqual(attempts, [p.id]);
    const { metrics } = await hosts[0].settings(owner);
    assert.equal(metrics?.pendingNotifications, 0);
    assert.equal(metrics?.oldestPendingSeconds, 0);
    assert.equal(metrics?.retries, 1);
  });

  it('delivers an inbox entry during a realtime outage and reuses the same transition ID on retry', async () => {
    const { db, owner } = f;
    const app = worker(db, () => epoch);
    const plan = await app.propose(owner, request([action()]));
    await app.change(owner, plan.id, decision(1, 'start'));
    const row = await app.read(owner, plan.id);
    row.events = Array.from({ length: 100 }, () => row.events[0]);
    const seen: string[] = [];
    let offline = true;
    const send = () =>
      publishActivity(
        {
          dispatch: async (event) => {
            if (offline) throw new Error('Disconnected');
            return { ...event, sequence: 1 };
          },
        },
        {
          createNotificationOnce: async (id, input, canPush) => {
            assert.equal(input.action?.targetId, plan.id);
            assert.equal(input.userId, owner);
            assert.equal(await canPush?.(), false);
            assert.ok(!JSON.stringify(input).includes(plan.objective));
            seen.push(id);
            return {
              ...input,
              id,
              read: false,
              archived: false,
              priority: 'normal',
              createdAt: new Date(),
              updatedAt: new Date(),
            };
          },
        },
        owner,
        row,
      );
    await assert.rejects(send(), /delivery incomplete/);
    offline = false;
    row.revision++;
    await send();
    assert.equal(seen.length, 2);
    assert.equal(seen[1], seen[0]);
    row.events[0] = { at: time(epoch + 1000), message: 'A new decision' };
    await send();
    assert.notEqual(seen[2], seen[0]);
  });

  it('coalesces superseded notices and suppresses a queued notice when access is lost', async () => {
    const { db, other, owner } = f;
    const source = worker(db, () => epoch);
    const first = new DelegationService(
      source.store,
      source.proof,
      source.capabilities,
      () => epoch,
      async () => {
        throw new Error('Transport failed');
      },
    );
    const plan = await first.propose(owner, request([action()]));
    const revoked = await first.propose(owner, request([action()]));
    await first.change(owner, plan.id, decision(plan.revision, 'start'));
    const seen: string[] = [];
    const host = worker(other, () => epoch + 5000);
    host.proof.visible = async (_user, a) => a.id !== revoked.id;
    const next = new DelegationService(
      host.store,
      host.proof,
      host.capabilities,
      () => epoch + 5000,
      async (_user, a) => {
        seen.push(a.status);
      },
    );
    await next.sweep();
    await next.sweep();
    assert.deepEqual(seen, ['review']);
    assert.equal((await next.settings(owner)).metrics?.pendingNotifications, 0);
  });

  it('stops a zero-write plan and preserves earlier receipts after a limited assignment reaches its ceiling', async () => {
    const { db, other, owner } = f;
    const app = worker(db, () => epoch);
    assert.throws(() => request([action()], -1));
    assert.throws(() => request([action()], 17));
    const checks = await app.propose(owner, request([action()], 0));
    const stopped = await app.change(owner, checks.id, decision(1, 'start'));
    assert.equal(stopped.status, 'paused');
    assert.equal(stopped.changesUsed, 0);
    assert.deepEqual(stopped.actions, ['stop']);
    await assert.rejects(app.change(owner, checks.id, decision(stopped.revision, 'approve')));
    const p = await app.propose(owner, request([action(), action()], 1));
    const review = await app.change(owner, p.id, decision(1, 'start'));
    const running = await app.change(owner, p.id, decision(review.revision, 'approve'));
    assert.equal(running.changesUsed, 1);
    const resumed = worker(other, () => epoch + 5000);
    await resumed.sweep();
    const limited = await resumed.get(owner, p.id);
    assert.equal(limited.status, 'paused');
    assert.equal(limited.needsYou, true);
    assert.equal(limited.changeLimit, 1);
    assert.equal(limited.changesUsed, 1);
    assert.equal(limited.steps[0].status, 'verified');
    assert.equal(limited.steps[0].executionId, running.steps[0].executionId);
    assert.ok(!limited.steps[1].authorizedAt);
    assert.deepEqual(limited.actions, ['stop']);
    assert.equal((await resumed.settings(owner)).dailyChangesUsed, 1);
    assert.equal((await db('receipts')).length, 1);
  });

  it('does not silently reactivate a rejected advance reminder when the UTC counter rolls over', async () => {
    const { db, other, owner } = f;
    const app = worker(db, () => epoch);
    await app.policy(owner, { revision: 0, frozen: false, ownerDailyLimit: 1 });
    const step = async (message: string) => {
      const draft = await app.propose(owner, {
        objective: 'Schedule reminder',
        permission: 'selected',
        steps: ['remind ' + time(epoch + 7200000) + ' ' + message],
      });
      return app.change(owner, draft.id, decision(draft.revision, 'authorize'));
    };
    assert.equal((await step('First')).status, 'running');
    const refused = await step('Second');
    assert.equal(refused.status, 'paused');
    assert.notEqual(refused.changeLimit, 0);
    assert.equal((await app.read(owner, refused.id)).reminderGrant, undefined);
    const next = worker(other, () => epoch + 3600001);
    await next.sweep();
    assert.equal((await next.get(owner, refused.id)).status, 'paused');
    assert.equal((await db('receipts')).length, 1);
  });

  it('admits a single write from concurrent plans and rejects an equivalent approval even after a lost receipt', async () => {
    const { db, other, owner } = f;
    const app = worker(
      db,
      () => epoch,
      false,
      async (fault) => {
        if (fault === 'accepted') throw new Error('Receipt lost');
      },
    );
    const target = action();
    const plans = await Promise.all(
      [target, target].map(async (label) => {
        const p = await app.propose(owner, request([label]));
        return app.change(owner, p.id, decision(1, 'start'));
      }),
    );
    const command = decision(2, 'approve');
    const results = await Promise.all(plans.map((p) => app.change(owner, p.id, command)));
    assert.deepEqual(results.map((r) => r.status).sort(), ['paused', 'uncertain']);
    const blocked = results.find((r) => r.status === 'paused')!;
    assert.equal(blocked.changesUsed, 0);
    assert.deepEqual(blocked.actions, ['stop']);
    assert.equal((await app.change(owner, blocked.id, command)).revision, blocked.revision);
    const recovered = worker(other, () => epoch + 500);
    const retry = await recovered.propose(owner, request([target.toUpperCase()]));
    const review = await recovered.change(owner, retry.id, decision(1, 'start'));
    const refused = await recovered.change(owner, retry.id, decision(review.revision, 'approve'));
    assert.equal(refused.status, 'paused');
    assert.match(refused.detail, /different details/);
    const settings = await recovered.settings(owner);
    assert.equal(settings.dailyChangesUsed, 1);
    assert.equal(settings.metrics?.uncertain, 1);
    assert.equal(settings.metrics?.duplicateChangesBlocked, 2);
    assert.equal((await db('receipts')).length, 1);
  });

  it('retains prior write fences on upgrade and permits a distinct owner to schedule the same reminder', async () => {
    const { db, other, owner } = f;
    const second = randomUUID();
    await db('users').insert({ id: second });
    const app = worker(db, () => epoch);
    const schedule = async (service: DelegationService, user: string, at: string) => {
      const p = await service.propose(user, request(['remind ' + at + ' Test alarm']));
      const review = await service.change(user, p.id, decision(1, 'start'));
      return service.change(user, p.id, decision(review.revision, 'approve'));
    };
    const at = time(epoch + 3600000);
    assert.equal((await schedule(app, owner, at)).status, 'running');
    await delivery.down(db);
    await delivery.up(db);
    const resumed = worker(other, () => epoch + 1000);
    assert.equal((await resumed.settings(owner)).metrics?.pendingNotifications, 0);
    assert.equal((await schedule(resumed, owner, '2028-02-29T19:00:00-05:00')).status, 'paused');
    assert.equal((await schedule(resumed, second, at)).status, 'running');
    assert.equal((await db('receipts')).length, 2);
    assert.equal((await resumed.settings(second)).metrics?.duplicateChangesBlocked, 0);
  });
});

describe('Release effect identity', () => {
  it('reserves the concrete repository and ref, and binds resolved receipts rather than dynamic aliases', () => {
    const make = (kind: Step['kind'], label: string): Step => ({
      kind,
      label,
      status: 'pending',
      detail: 'reviewed',
    });
    const base = { steps: [] };
    const branch = reservation(base, make('branch', 'branch A/B ' + 'a'.repeat(40) + ' gaia/x'));
    const patch = reservation(base, make('apply-patch', 'apply-patch a/b ' + randomUUID() + ' 1 gaia/x'));
    assert.equal(branch.key, patch.key);
    assert.notEqual(branch.payload, patch.payload);
    const merge = {
      ...make('merge', 'merge a/b#1 ' + 'a'.repeat(40) + ' main ' + 'b'.repeat(40)),
      status: 'verified' as const,
      authorizedAt: time(epoch),
      executionId: 'c'.repeat(40),
    };
    const ref = make('dispatch', 'dispatch a/b 1 v1 @1');
    const plan = { ...base, steps: [merge, make('tag', 'tag a/b v1 @1'), ref] };
    const concrete = make('dispatch', 'dispatch a/b 1 v1 ' + merge.executionId);
    assert.deepEqual(reservation(plan, ref), reservation(plan, concrete));
    assert.throws(() => reservation(base, ref));
  });
});
