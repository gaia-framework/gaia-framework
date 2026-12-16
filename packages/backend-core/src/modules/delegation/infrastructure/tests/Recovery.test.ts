import * as ownerControls from '../persistence/db/knex/migrations/delegations/20261215000005_owner_controls.js';
import * as allowance from '../persistence/db/knex/migrations/delegations/20261215000004_allowance.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import knex from 'knex';
import { KnexStore } from '../persistence/KnexStore.js';
import * as policy from '../persistence/db/knex/migrations/delegations/20261215000003_policy.js';
import { up, down } from '../persistence/db/knex/migrations/delegations/20261215000001_delegations.js';
import * as delivery from '../persistence/db/knex/migrations/delegations/20261215000006_delivery.js';
import { DelegationService } from '../../application/DelegationService.js';
import { Activity } from '../../../activity/application/Activity.js';
import type { Evidence } from '../../application/Ports.js';
import { time } from '../../domain/Assignment.js';
import { verifyReport } from '../../application/Preparation.js';

const hour = 3600000;
const decision = (revision: number, command: string) => ({ command, revision, requestId: randomUUID() });
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'gaia-activity-'));
  // The integration job supplies a disposable PostgreSQL endpoint. Never migrate a shared schema.
  const postgres = process.env.GAIA_ACTIVITY_TEST_POSTGRES;
  const schema = 'activity_test_' + randomUUID().replaceAll('-', '');
  const admin = postgres ? knex({ client: 'pg', connection: postgres }) : undefined;
  if (admin) await admin.schema.createSchema(schema);
  const open = () =>
    postgres
      ? knex({ client: 'pg', connection: postgres, searchPath: [schema] })
      : knex({
          client: 'better-sqlite3',
          connection: { filename: join(dir, 'store.sqlite') },
          useNullAsDefault: true,
        });
  let db = open();
  await db.schema.createTable('users', (t) => t.string('id').primary());
  const owner = randomUUID(),
    other = randomUUID();
  await db('users').insert([{ id: owner }, { id: other }]);
  await up(db);
  await policy.up(db);
  await allowance.up(db);
  await ownerControls.up(db);
  await delivery.up(db);
  const state = {
    now: Date.parse('2027-01-18T14:00:00Z'),
    access: true,
    offline: false,
    version: 1,
    lost: false,
    issued: 0,
    suspended: false,
    limit: 20,
    merged: true,
    package: false,
    cancelled: 0,
    finished: false,
    receipt: undefined as string | undefined,
  };
  const proof: Evidence = {
    async valid() {
      return state.access;
    },
    async goal() {
      return [];
    },
    async observe(_owner, _job, labels) {
      if (state.offline) throw new Error('Provider timeout');
      return new Map(
        labels.map((label) => {
          const done = label.startsWith('pr ') ? state.merged : state.package;
          return [label, { done, detail: done ? 'Verified against source' : 'Source not ready' }];
        }),
      );
    },
    async preview(_owner, _scope, _kind, label) {
      return 'One reminder: ' + label;
    },
    async workflow() {
      return { version: state.version, name: 'Verify clients' };
    },
    async dispatch() {
      state.issued++;
      state.receipt = randomUUID();
      if (state.lost) throw new Error('Lost response after admission');
      return state.receipt;
    },
    async receipt() {
      return state.receipt;
    },
    async inspect(_owner, id) {
      assert.equal(id, state.receipt);
      return state.finished ? 'completed' : 'running';
    },
    async cancel() {
      state.cancelled++;
    },
  };
  const service = () =>
    new DelegationService(
      new KnexStore(db),
      proof,
      {
        enabled: true,
        mode: 'execute',
        context: true,
        workflows: true,
        reminders: true,
        selectedReminders: true,
        maxSteps: 16,
      },
      () => state.now,
      undefined,
      { frozen: () => state.suspended, dailyLimit: state.limit },
    );
  return {
    owner,
    other,
    state,
    service,
    proof,
    restart: async () => {
      await db.destroy();
      db = open();
      return service();
    },
    close: async () => {
      await delivery.down(db);
      await ownerControls.down(db);
      await allowance.down(db);
      await policy.down(db);
      await down(db);
      await db.destroy();
      if (admin) {
        await admin('users').withSchema(schema).delete();
        await admin.schema.withSchema(schema).dropTable('users');
        await admin.schema.dropSchema(schema);
        await admin.destroy();
      }
      await rm(dir, { recursive: true, force: true });
    },
  };
}

describe('Activity recovery with durable storage', () => {
  let f: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    f = await setup();
  });
  afterEach(async () => {
    await f.close();
  });
  it('blocks expired handoffs across policy changes and enforces the lower owner ceiling atomically', async () => {
    const { owner, state } = f;
    const app = f.service();
    const p = await app.propose(owner, {
      objective: 'Controls',
      permission: 'review',
      steps: ['workflow ' + randomUUID()],
    });
    const ticket = await app.share(owner, p.id);
    await assert.rejects(app.policy(owner, { revision: 0, frozen: false, ownerDailyLimit: state.limit + 1 }));
    const setting = await app.policy(owner, {
      revision: 0,
      frozen: false,
      ownerDailyLimit: 0,
      contextAllowed: false,
    });
    assert.equal(setting.context, false);
    assert.equal(setting.contextAvailable, true);
    assert.equal(setting.dailyChangesUsed, 0);
    await assert.rejects(app.share(owner, p.id));
    const restored = await app.policy(owner, { revision: 1, frozen: false, contextAllowed: true });
    assert.equal(restored.ownerDailyLimit, 0);
    await assert.rejects(app.claim(owner, ticket.code));
    const a = await app.change(owner, p.id, decision(1, 'start'));
    await assert.rejects(app.change(owner, p.id, decision(a.revision, 'approve')), /Daily delegated/);
    assert.equal(state.issued, 0);
    const again = await f.restart();
    assert.equal((await again.settings(owner)).ownerDailyLimit, 0);
    await again.policy(owner, { revision: 2, frozen: false, ownerDailyLimit: null });
    await assert.rejects(again.change(owner, p.id, decision(a.revision, 'approve')));
    const refreshed = await again.change(owner, p.id, decision(a.revision, 'check'));
    await again.change(owner, p.id, decision(refreshed.revision, 'approve'));
    assert.equal(state.issued, 1);
    assert.equal((await again.settings(owner)).dailyChangesUsed, 1);
    state.now += 24 * hour;
    assert.equal((await again.settings(owner)).dailyChangesUsed, 0);
  });

  it('runs independent branches, rejects cycles and invalidates dependent results on drift', async () => {
    const { owner, state, proof } = f;
    const app = f.service();
    const input = { objective: 'Check order', permission: 'prepare' as const };
    for (const line of [
      'after 1: pr org/test#1',
      'after 0: pr org/test#1',
      'after 2: pr org/test#1',
      'after none: workflow ' + randomUUID(),
    ]) {
      await assert.rejects(app.propose(owner, { ...input, steps: [line] }));
    }
    const calls: string[][] = [];
    const read = proof.observe;
    proof.observe = async (u, a, labels) => {
      calls.push(labels);
      return read(u, a, labels);
    };
    const p = await app.propose(owner, {
      ...input,
      steps: [
        'pr org/test#1',
        'after 1: npm demo@1.0.0',
        'Check with team',
        'after none: pr org/test#2',
        'after 1,2: pr org/test#3',
      ],
    });
    const a = await app.change(owner, p.id, decision(1, 'start'));
    assert.equal(a.steps[3].status, 'verified');
    assert.equal(a.steps[4].status, 'blocked');
    assert.deepEqual(calls, [['pr org/test#1', 'pr org/test#2'], ['npm demo@1.0.0']]);
    state.package = true;
    const b = await app.change(owner, p.id, decision(a.revision, 'check'));
    assert.equal(b.status, 'waiting');
    assert.equal(b.steps[4].status, 'verified');
    assert.equal(b.steps[4].label, 'after 1,2: pr org/test#3');
    state.merged = false;
    const c = await app.change(owner, p.id, decision(b.revision, 'check'));
    assert.equal(c.steps[4].status, 'blocked');
    assert.equal(c.steps[1].verifiedAt, undefined);
    assert.equal(c.status, 'monitoring');
    assert.equal(state.issued, 0);
  });

  it('rechecks outcomes only by request, keeps original receipts, records correction and stops sampling', async () => {
    const { owner, state } = f;
    const app = f.service();
    const p = await app.propose(owner, {
      objective: 'Audit',
      permission: 'prepare',
      steps: ['pr org/tests#1'],
    });
    const original = await app.change(owner, p.id, decision(1, 'start'));
    assert.equal(original.status, 'completed');
    assert(!original.nextCheckAt);
    await app.change(owner, p.id, decision(original.revision, 'audit'));
    state.merged = false;
    await app.sweep();
    const drift = await app.get(owner, p.id);
    assert.match(drift.detail, /1 changed/);
    assert.equal(drift.result, original.result);
    assert.equal(drift.needsYou, true);
    assert.equal(drift.steps[0].status, 'verified');
    state.now += 24 * hour;
    state.offline = true;
    await app.sweep();
    const unknown = await app.get(owner, p.id);
    assert.match(unknown.detail, /1 unavailable/);
    const rated = await app.change(owner, p.id, decision(unknown.revision, 'wrong_context'));
    assert(!rated.actions.includes('wrong_result'));
    const stopped = await app.change(owner, p.id, decision(rated.revision, 'stop'));
    assert.equal(stopped.nextCheckAt, undefined);
    assert.equal(stopped.result, original.result);
    assert.equal(state.issued, 0);
  });

  it('requires separate evidence of chat delivery and a deliberate owner acknowledgment', async () => {
    const { owner, state, proof } = f;
    const app = f.service();
    const proposal = await app.propose(owner, {
      objective: 'Verify delivery',
      permission: 'review',
      steps: ['remind ' + time(state.now + hour) + ' Test delivery'],
    });
    const approval = await app.change(owner, proposal.id, decision(1, 'start'));
    const scheduled = await app.change(owner, proposal.id, decision(approval.revision, 'approve'));
    state.finished = true;
    const completed = await app.change(owner, proposal.id, decision(scheduled.revision, 'check'));
    assert.equal(completed.status, 'completed');
    const confirm = decision(completed.revision, 'acknowledge');
    await assert.rejects(app.change(owner, proposal.id, confirm));
    proof.delivery = async () => time(state.now + hour);
    const ready = await app.get(owner, proposal.id);
    assert(ready.actions.includes('acknowledge'));
    assert.match(ready.steps[0].detail, /Delivered/);
    const acknowledged = await app.change(owner, proposal.id, confirm);
    assert(!acknowledged.actions.includes('acknowledge'));
    assert.equal(acknowledged.result, completed.result);
    assert.match(acknowledged.steps[0].detail, /Acknowledged by you/);
    const correction = await app.change(
      owner,
      proposal.id,
      decision(acknowledged.revision, 'already_resolved'),
    );
    assert.match(correction.steps[0].detail, /Acknowledged by you/);
    assert.equal((await app.change(owner, proposal.id, confirm)).revision, correction.revision);
    assert.equal(state.issued, 1);
  });
  it('recovers six hours across a worker exit, stale dependency, outage, lost workflow acknowledgment and a second client', async () => {
    const { owner, state } = f;
    let app = f.service();
    const steps = [
      'pr org/core#17',
      'npm @org/core@2.0.0',
      'wait ' + time(state.now + 3 * hour),
      'workflow ' + randomUUID(),
    ];
    const proposal = await app.propose(owner, {
      objective: 'Verify downstream readiness',
      permission: 'review',
      steps,
    });
    const start = decision(1, 'start');
    let a = await app.change(owner, proposal.id, start);
    assert.equal(a.status, 'monitoring');
    assert.equal(a.done, 1);
    assert.equal((await app.change(owner, a.id, start)).revision, a.revision);
    state.now += hour;
    // An abandoned worker has a lease when the process disappears.
    assert.ok(await app.store.lock(owner, a.id, a.revision, randomUUID(), state.now));
    app = await f.restart();
    state.offline = true;
    await app.sweep();
    assert.equal((await app.get(owner, a.id)).revision, a.revision);
    state.now += hour;
    await app.sweep();
    assert.match((await app.get(owner, a.id)).detail, /unavailable/);
    state.now += hour;
    state.offline = false;
    state.package = true;
    state.merged = false;
    await app.sweep();
    a = await app.get(owner, a.id);
    assert.equal(a.status, 'monitoring');
    assert.equal(a.steps[0].status, 'blocked');
    assert.equal(state.issued, 0);
    state.now += hour;
    state.merged = true;
    await Promise.all([app.sweep(), f.service().sweep()]);
    a = await app.get(owner, a.id);
    assert.equal(a.status, 'review');
    state.merged = false;
    await assert.rejects(app.change(owner, a.id, decision(a.revision, 'approve')));
    assert.equal(state.issued, 0);
    state.merged = true;
    state.lost = true;
    const race = await Promise.allSettled([
      app.change(owner, a.id, decision(a.revision, 'approve')),
      f.service().change(owner, a.id, decision(a.revision, 'approve')),
    ]);
    assert.equal(race.filter((x) => x.status === 'fulfilled').length, 1);
    assert.equal((await app.get(owner, a.id)).status, 'uncertain');
    state.now += hour;
    app = await f.restart();
    await app.sweep();
    assert.equal((await app.get(owner, a.id)).status, 'running');
    state.now += hour;
    state.finished = true;
    await app.sweep();
    const second = f.service();
    const complete = await second.read(owner, a.id);
    assert.equal(complete.status, 'completed');
    assert.equal(state.issued, 1);
    assert.ok(verifyReport(complete, complete.result!));
    assert.ok(complete.events.some((e) => e.message.includes('dependency changed')));
    const history = await new Activity(second, {}).page(owner, { section: 'history' });
    assert.equal(history.items[0].id, a.id);
    assert.equal(history.active, 0);
  });
  it('restricts handoff to the same owner and consumes once under contention', async () => {
    const { owner, other, state } = f;
    const app = f.service();
    const a = await app.propose(owner, { objective: 'Appointment', permission: 'track' });
    await assert.rejects(app.get(other, a.id));
    const { code } = await app.share(owner, a.id);
    await assert.rejects(app.claim(other, code));
    const claims = await Promise.allSettled([app.claim(owner, code), app.claim(owner, code)]);
    assert.equal(claims.filter((r) => r.status === 'fulfilled').length, 1);
    const expired = await app.share(owner, a.id);
    state.now += 60000;
    await assert.rejects(app.claim(owner, expired.code));
    const revoked = await app.share(owner, a.id);
    assert.ok((await app.revoke(owner, revoked.code)).revoked);
    await assert.rejects(app.claim(owner, revoked.code));
    state.access = false;
    await assert.rejects(app.get(owner, a.id));
    assert.equal((await new Activity(app, {}).summary(owner)).active, 0);
  });
  it('preserves a zero change limit on replacements unless explicitly revised', async () => {
    const { owner } = f;
    const app = f.service();
    const plan = {
      objective: 'Review changes',
      permission: 'review' as const,
      steps: ['Review scope', 'workflow ' + randomUUID()],
    };
    const a = await app.propose(owner, { ...plan, changeLimit: 0 });
    const waiting = await app.change(owner, a.id, decision(a.revision, 'start'));
    const paused = await app.change(owner, a.id, decision(waiting.revision, 'pause'));
    const replaces = { id: a.id, revision: paused.revision };
    const inherited = await app.propose(owner, { ...plan, replaces });
    assert.equal(inherited.changeLimit, 0);
    assert.deepEqual(inherited.replaces, replaces);
    const revised = await app.propose(owner, { ...plan, replaces, changeLimit: 1 });
    assert.equal(revised.changeLimit, 1);
    assert.equal((await app.get(owner, a.id)).status, 'paused');
  });

  it('requires fresh approval on version changes and never lets a paused replacement race a resume', async () => {
    const { owner, state } = f;
    const app = f.service();
    const a = await app.propose(owner, {
      objective: 'Publish evidence',
      permission: 'review',
      steps: ['workflow ' + randomUUID()],
    });
    const review = await app.change(owner, a.id, decision(1, 'start'));
    state.version++;
    await assert.rejects(app.change(owner, a.id, decision(review.revision, 'approve')));
    const paused = await app.change(owner, a.id, decision(review.revision, 'pause'));
    const draft = await app.propose(owner, {
      objective: 'Review only',
      permission: 'track',
      replaces: { id: a.id, revision: paused.revision },
    });
    await app.change(owner, a.id, decision(paused.revision, 'resume'));
    await assert.rejects(app.change(owner, draft.id, decision(draft.revision, 'start')));
    assert.equal(state.issued, 0);
  });
  it('keeps a delayed verification from overwriting a stop and expires paused plans', async () => {
    const { owner, state, proof } = f;
    const app = f.service();
    const p = await app.propose(owner, {
      objective: 'Wait for package',
      permission: 'prepare',
      steps: ['npm example@1.0.0'],
    });
    const a = await app.change(owner, p.id, decision(1, 'start'));
    let notify!: () => void, release!: () => void;
    const pending = new Promise<void>((ok) => {
      notify = ok;
    });
    const done = new Promise<void>((ok) => {
      release = ok;
    });
    proof.observe = async () => {
      notify();
      await done;
      return new Map();
    };
    const read = app.change(owner, a.id, decision(a.revision, 'check'));
    await pending;
    await app.change(owner, a.id, decision(a.revision, 'stop'));
    release();
    await assert.rejects(read);
    assert.equal((await app.get(owner, a.id)).status, 'stopped');
    const b = await app.propose(owner, { objective: 'Another assignment', permission: 'track' });
    await app.change(owner, b.id, decision(1, 'start'));
    await app.change(owner, b.id, decision(2, 'pause'));
    state.now += 8 * 24 * hour;
    await app.sweep();
    assert.equal((await app.get(owner, b.id)).status, 'expired');
  });

  it('binds the reviewed evidence, rechecks it before dispatch and waits to inspect downstream checks', async () => {
    const { owner, state, proof } = f;
    let revision = 1;
    const requested: string[][] = [];
    proof.observe = async (_owner, _a, labels) => {
      requested.push(labels);
      return new Map(
        labels
          .filter((l) => !l.startsWith('npm '))
          .map((l) => [l, { done: true, detail: 'Verified head ' + revision }]),
      );
    };
    const app = f.service();
    const a = await app.propose(owner, {
      objective: 'Follow the build',
      permission: 'review',
      steps: ['pr org/core#17', 'workflow ' + randomUUID(), 'npm @org/core@2.0.0'],
    });
    const review = await app.change(owner, a.id, decision(1, 'start'));
    assert.equal(review.status, 'review');
    assert.deepEqual(requested, [['pr org/core#17']]);
    revision++;
    await assert.rejects(app.change(owner, a.id, decision(review.revision, 'approve')));
    assert.equal(state.issued, 0);
    const refreshed = await app.change(owner, a.id, decision(review.revision, 'check'));
    assert.equal(refreshed.steps[0].detail, 'Verified head 2');
    await app.change(owner, a.id, decision(refreshed.revision, 'approve'));
    state.finished = true;
    state.now += hour;
    await app.sweep();
    assert.equal((await app.get(owner, a.id)).status, 'monitoring');
    assert.equal(state.issued, 1);
    assert.deepEqual(requested.at(-1), ['pr org/core#17', 'npm @org/core@2.0.0']);
  });
  it('allows only an exact personal reminder after an explicit decision, across a restart', async () => {
    const { owner, state } = f;
    let app = f.service();
    const label = 'remind ' + time(state.now + 3 * hour) + ' Start testing';
    const draft = { objective: 'Test on time', permission: 'selected' as const };
    for (const steps of [
      [],
      [label, label],
      [label, 'manual'],
      ['workflow ' + randomUUID(), label],
      ['draft-pr org/repo a b', label],
    ]) {
      await assert.rejects(app.propose(owner, { ...draft, steps }));
    }
    await assert.rejects(app.propose(owner, { ...draft, steps: [label], projectId: randomUUID() }));
    const a = await app.propose(owner, { ...draft, steps: ['wait ' + time(state.now + hour), label] });
    await assert.rejects(app.change(owner, a.id, decision(1, 'start')));
    const grant = decision(1, 'authorize');
    await app.change(owner, a.id, grant);
    app = await f.restart();
    state.now += hour;
    await Promise.all([app.sweep(), f.service().sweep()]);
    assert.equal(state.issued, 1);
    await app.change(owner, a.id, grant);
    state.finished = true;
    state.now += hour;
    await app.sweep();
    const complete = await app.read(owner, a.id);
    assert.equal(complete.status, 'completed');
    assert.ok(verifyReport(complete, complete.result!));
    assert.equal(state.issued, 1);
  });
  for (const withdraw of ['pause', 'freeze'])
    it('requires fresh approval after ' + withdraw, async () => {
      const { owner, state } = f,
        app = f.service();
      const draft = await app.propose(owner, {
        objective: 'Schedule',
        permission: 'selected',
        steps: ['wait ' + time(state.now + hour), 'remind ' + time(state.now + 3 * hour) + ' Check status'],
      });
      const a = await app.change(owner, draft.id, decision(1, 'authorize'));
      if (withdraw === 'pause') {
        const held = await app.change(owner, a.id, decision(a.revision, 'pause'));
        await app.change(owner, a.id, decision(held.revision, 'resume'));
      } else {
        await app.policy(owner, { frozen: true, revision: 0 });
        await assert.rejects(app.policy(owner, { frozen: false, revision: 0 }));
        await app.policy(owner, { frozen: false, revision: 1 });
      }
      state.now += hour;
      await app.sweep();
      assert.equal(state.issued, 0);
      const review = await app.get(owner, a.id);
      assert.equal(review.status, 'review');
      await app.change(owner, a.id, decision(review.revision, 'approve'));
      assert.equal(state.issued, 1);
    });

  it('limits concurrent admissions per owner and tolerates approval replay without spending twice', async () => {
    const { owner, state } = f;
    state.limit = 1;
    const app = f.service();
    const start = async () => {
      const p = await app.propose(owner, {
        objective: 'Rehearsal',
        permission: 'review',
        steps: ['workflow ' + randomUUID()],
      });
      return app.change(owner, p.id, decision(1, 'start'));
    };
    const plans = await Promise.all([start(), start()]);
    const approval = decision(2, 'approve');
    state.suspended = true;
    await assert.rejects(app.change(owner, plans[0].id, approval), /frozen/);
    assert.ok((await app.settings(owner)).frozen);
    assert.equal(state.issued, 0);
    state.suspended = false;
    const results = await Promise.allSettled(plans.map((a) => f.service().change(owner, a.id, approval)));
    const accepted = results.findIndex((r) => r.status === 'fulfilled');
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    await app.change(owner, plans[accepted].id, approval);
    assert.equal(state.issued, 1);
    const other = plans[1 - accepted];
    await assert.rejects(app.change(owner, other.id, approval), /limit reached/);
    state.now += 24 * hour;
    await app.change(owner, other.id, approval);
    assert.equal(state.issued, 2);
  });

  it('reports calendar drift after scheduling across restart without repeating or cancelling the reminder', async () => {
    const { owner, state, proof } = f;
    const app = f.service();
    let moved = false;
    const event = 'appointment ' + randomUUID() + ' 1 ' + time(state.now + 4 * hour);
    proof.observe = async () =>
      new Map([[event, { done: !moved, detail: moved ? 'Occurrence changed' : 'Meeting verified' }]]);
    const p = await app.propose(owner, {
      objective: 'Make time to prepare',
      permission: 'selected',
      steps: [event, 'remind ' + time(state.now + 3 * hour) + ' Review notes'],
    });
    await app.change(owner, p.id, decision(1, 'authorize'));
    state.finished = true;
    state.now += 10000;
    await app.sweep();
    const initial = await app.get(owner, p.id);
    assert.equal(initial.status, 'completed');
    assert.ok(initial.nextCheckAt);
    assert.equal(initial.needsYou, false);
    const worker = await f.restart();
    state.now += hour;
    moved = true;
    await worker.sweep();
    const updated = await worker.get(owner, p.id);
    assert.equal(updated.needsYou, true);
    assert.match(updated.detail, /changed/);
    assert.equal(updated.result, initial.result);
    const now = await new Activity(worker, {}).page(owner, { section: 'now' });
    assert.equal(now.items[0].id, p.id);
    const stopped = await worker.change(owner, p.id, decision(updated.revision, 'stop'));
    assert.equal(stopped.status, 'completed');
    assert.equal(stopped.nextCheckAt, undefined);
    assert.equal(stopped.needsYou, false);
    assert.equal(state.issued, 1);
    assert.equal(state.cancelled, 0);
  });
});
