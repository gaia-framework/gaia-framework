import assert from 'node:assert/strict';
import { Activity } from '../../../activity/application/Activity.js';
import { DelegationService } from '../../application/DelegationService.js';
import { time, type Assignment } from '../../domain/Assignment.js';
import { actions, releaseFixture } from './recovery/Release.test.fixture.js';
import { decision, fixture, worker } from './recovery/Worker.test.fixture.js';

const day = 86_400_000;
const hour = 3_600_000;
const endOfMonth = (month: number) => Date.UTC(2027, month + 1, 0, 23, 30);

describe('Delegation across calendar years', function () {
  this.timeout(30000);

  it('preserves an unacknowledged release dispatch across expiry and five annual reauthorizations', async () => {
    const f = await releaseFixture();
    try {
      let now = endOfMonth(0);
      const host = () => new DelegationService(f.store, f.app.proof, f.caps, () => now);
      async function authorize(label: string) {
        const app = host();
        const plan = await app.propose(f.owner, {
          objective: 'Release the reviewed tag',
          permission: 'release',
          steps: [label],
        });
        return app.change(f.owner, plan.id, decision(plan.revision, 'authorize'));
      }

      const dispatch = '/actions/workflows/34/dispatches';
      f.state.lost = dispatch;
      const lost = await authorize(actions.dispatch);
      assert.equal(lost.status, 'uncertain');
      assert.equal(lost.changesUsed, 1);
      f.state.lost = '';
      for (let year = 1; year <= 5; year++) {
        now = endOfMonth(year * 12);
        const app = host();
        await app.sweep();
        const expired = await app.read(f.owner, lost.id);
        assert.equal(expired.status, 'expired');
        assert.equal(expired.releaseGrant, undefined);
        assert.ok(expired.steps[0].authorizedAt);
        const duplicate = await authorize(actions.dispatch);
        assert.equal(duplicate.status, 'paused');
        assert.equal(duplicate.changesUsed, 0);
        assert.deepEqual(duplicate.actions, ['stop']);
        const policy = await app.settings(f.owner);
        assert.equal(policy.dailyChangesUsed, 0);
        assert.equal(policy.metrics?.duplicateChangesBlocked, year);
        assert.deepEqual(f.state.writes, [dispatch]);
      }
      // A different, explicitly reviewed target is still usable.
      const branch = await authorize(actions.branch);
      now += hour;
      await host().sweep();
      assert.equal((await host().get(f.owner, branch.id)).status, 'completed');
      assert.deepEqual(f.state.writes, [dispatch, '/git/refs']);
    } finally {
      await f.close();
    }
  });

  it('never reactivates stopped or expired reminder grants during five years of seasonal restarts', async () => {
    const { db, other, owner, close } = await fixture();
    try {
      let now = endOfMonth(0);
      const stopped: string[] = [];
      const expired: string[] = [];
      const accepted: string[] = [];
      for (let month = 0; month < 60; month += 6) {
        now = endOfMonth(month);
        const first = worker(db, () => now);
        async function schedule(message: string, validity: number) {
          const plan = await first.propose(owner, {
            objective: message,
            permission: 'selected',
            expiresAt: time(now + validity),
            steps: ['wait ' + time(now + hour), 'remind ' + time(now + 3 * day) + ' ' + message],
          });
          const waiting = await first.change(owner, plan.id, decision(plan.revision, 'authorize'));
          assert.equal(waiting.status, 'monitoring');
          assert.ok((await first.read(owner, plan.id)).reminderGrant);
          return waiting;
        }
        const cancelled = await schedule('Stopped review', 4 * day);
        await first.change(owner, cancelled.id, decision(cancelled.revision, 'stop'));
        stopped.push(cancelled.id);
        expired.push((await schedule('Expired review', day)).id);
        accepted.push((await schedule('Valid review', 4 * day)).id);

        now += 2 * day;
        const restarted = worker(other, () => now);
        await restarted.sweep();
        now += 5000;
        await first.sweep();
        assert.equal((await restarted.get(owner, accepted.at(-1)!)).status, 'completed');
        assert.equal((await restarted.settings(owner)).dailyChangesUsed, 1);
      }
      now = endOfMonth(60);
      const last = worker(other, () => now);
      await last.sweep();
      for (const [status, ids] of [
        ['stopped', stopped],
        ['expired', expired],
      ] as const) {
        for (const id of ids) {
          const entry = await last.read(owner, id);
          assert.equal(entry.status, status);
          assert.equal(entry.reminderGrant, undefined);
          assert.equal(entry.steps[1].authorizedAt, undefined);
          await assert.rejects(last.change(owner, id, decision(entry.revision, 'resume')));
        }
      }
      const receipts = await db('receipts').where({ owner }).pluck('assignment');
      assert.deepEqual(receipts.sort(), accepted.sort());
    } finally {
      await close();
    }
  });

  it('coalesces to the final notice through a 30-month transport outage and delivers once across two hosts', async () => {
    const { db, other, owner, close } = await fixture();
    try {
      let now = endOfMonth(0);
      let online = false;
      const seen: string[] = [];
      const host = (restart: boolean) => {
        const app = worker(restart ? other : db, () => now);
        return new DelegationService(
          app.store,
          app.proof,
          app.capabilities,
          () => now,
          async (_user, a) => {
            if (!online) throw new Error('Simulated outage');
            seen.push(a.id + '/' + a.status);
          },
        );
      };
      const first = host(false);
      const plan = await first.propose(owner, {
        objective: 'Prepare completion note',
        permission: 'prepare',
        steps: ['wait ' + time(now + hour)],
      });
      await first.change(owner, plan.id, decision(plan.revision, 'start'));
      now += hour;
      await host(true).sweep();
      assert.equal((await first.get(owner, plan.id)).status, 'completed');
      const transitionAt = now;
      const row = { userId: owner, id: plan.id, revision: 3 };
      const queue = first.store.outbox!;
      for (let failure = 0; failure < 13; failure++) {
        const delay = Math.min(hour, 5000 * 2 ** failure);
        assert.deepEqual(await queue.due(now + delay - 1), []);
        now += delay;
        assert.deepEqual(await queue.due(now), [row]);
        await host(failure % 2 === 0).sweep();
      }
      for (let month = 1; month <= 30; month++) {
        now = endOfMonth(month);
        const current = host(month % 2 === 0);
        await current.sweep();
        const { metrics } = await current.settings(owner);
        assert.equal(metrics?.pendingNotifications, 1);
        assert.equal(metrics?.oldestPendingSeconds, (now - transitionAt) / 1000);
        assert.equal(metrics?.retries, 16 + month);
        assert.equal(metrics?.completed, 1);
      }
      assert.deepEqual(seen, []);
      online = true;
      now += hour;
      await Promise.all([host(false).sweep(), host(true).sweep()]);
      now += 365 * day;
      await host(true).sweep();
      assert.deepEqual(seen, [plan.id + '/completed']);
      const { metrics } = await first.settings(owner);
      assert.equal(metrics?.pendingNotifications, 0);
      assert.equal(metrics?.oldestPendingSeconds, 0);
      assert.equal(metrics?.retries, 46);
    } finally {
      await close();
    }
  });

  it('keeps 61 month-end cohorts ordered and private across SQL windows and client page sizes', async () => {
    const { db, other, owner, close } = await fixture();
    try {
      // Seed historical snapshots directly. Exercise the real SQL read paths
      // without spending time replaying thousands of setup transitions.
      const history = Array.from({ length: 61 * 9 }, (_, index) => {
        const month = Math.floor(index / 9);
        const id = '10000000-0000-4000-8000-' + String(index).padStart(12, '0');
        const at = endOfMonth(month);
        const item: Assignment = {
          id,
          status: 'stopped',
          objective: 'Monthly review',
          permission: 'track',
          projectId: index % 9 === 8 ? 'revoked' : undefined,
          updatedAt: time(at),
          createdAt: time(at - day),
          expiresAt: time(at + day),
          revision: 3,
          steps: [{ kind: 'manual', label: 'Check release', status: 'pending', detail: '' }],
          failures: 0,
          detail: 'Stopped by you.',
          events: [{ at: time(at), message: 'Stopped by you.' }],
          requests: [],
        };
        return item;
      });
      await db.batchInsert(
        'delegations',
        history.map((a) => ({
          id: a.id,
          userId: owner,
          status: a.status,
          revision: a.revision,
          body: JSON.stringify(a),
        })),
        50,
      );
      const hosts = [db, other].map((client) => {
        const host = worker(client, () => endOfMonth(61));
        host.proof.valid = async (_owner, scope) => !scope.projectId;
        return host;
      });
      const expected = history
        .filter((a) => !a.projectId)
        .reverse()
        .map((a) => a.id);
      const seen: string[] = [];
      let cursor: string | undefined;
      let page = 0;
      do {
        const service = new Activity(hosts[page % 2], {});
        const result = await service.page(owner, { section: 'history', limit: page % 2 ? 43 : 29, cursor });
        assert.deepEqual(result.partial, []);
        assert.equal(result.active, 0);
        assert.ok(result.items.length);
        seen.push(...result.items.map((a) => a.id));
        cursor = result.nextCursor;
        assert.ok(++page < 30, 'Activity cursor did not advance');
      } while (cursor);
      assert.deepEqual(seen, expected);
      assert.equal(seen.length, 488);
      const recent = await hosts[0].recent(owner, () => true);
      assert.deepEqual(
        recent.map((a) => a.id),
        expected.slice(0, 15),
      );
    } finally {
      await close();
    }
  });
});
