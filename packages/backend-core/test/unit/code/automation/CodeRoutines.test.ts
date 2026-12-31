import { codeObservation } from '../../../../src/infrastructure/code/assistant/CodeObservation.js';
import { CodeAutomation } from '../../../../src/modules/code/application/CodeAutomation.js';
import { RoutineStore } from '../../../../src/modules/code/infrastructure/persistence/RoutineStore.js';
import { approvedRoutines } from '../../../../src/modules/code/domain/Routine.js';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { Journal, digest } from '../../../../src/modules/code/infrastructure/persistence/Journal.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('Managed Code session — Code Routines', function () {
  this.timeout(30000);

  let session: ReturnType<typeof managedSession>;
  let dir: typeof session.dir;
  let row: typeof session.row;

  beforeEach(() => {
    session = managedSession();
    ({ dir, row } = session);
  });

  afterEach(() => rmSync(session.dir, { recursive: true, force: true }));

  it('observes only the latest authorized routine revision and keeps older updates in creation order', async () => {
    const j = new Journal(dir);
    try {
      const definition = {
        id: 'verify',
        revision: 'v1',
        kind: 'checks' as const,
        name: 'Verify',
        targetId: 'demo',
        model: 'test',
        prompt: 'private',
      };
      const store = new RoutineStore(j.db);
      const approval = async () => 'authorized';
      const runner = new CodeAutomation(store, {
        catalog: (owner) => (owner === 'alice' ? [definition] : []),
        authority: approval,
        read: (owner, id) => j.get(owner, id),
        launch: async () => assert.fail('observation must be read only'),
        hash: digest,
      });
      const source = codeObservation({
        enabled: () => true,
        authority: approval,
        read: (u, id) => j.get(u, id),
        ci: async () => assert.fail('not a CI request'),
        routine: (owner, id, revision) => runner.observe(owner, id, revision),
      });
      const observe = source.functions.find((f) => f.schema.name === 'get_code_routine_status')!.handler;
      const args = { routineId: 'verify', revision: 'v1' };
      assert.deepEqual(await observe(args, 'alice'), {
        state: 'never',
        savedChecks: 'unknown',
        scheduled: false,
        needsAttention: false,
      });
      for (let i = 0; i < 7; i++) j.save({ ...row, id: 'run' + i, routine: definition, state: 'failed' });
      j.save({ ...row, id: 'newer', routine: { ...definition, revision: 'v2' } });
      j.save({ ...row, id: 'unrelated', owner: 'bob', routine: definition });
      j.save({ ...j.get('alice', 'run0'), state: 'blocked' });
      const runs = runner.list('alice').routines[0].recentRuns;
      assert.deepEqual(
        runs.map((r) => r.id),
        ['run6', 'run5', 'run4', 'run3', 'run2'],
      );
      assert.deepEqual(await observe(args, 'alice'), {
        state: 'failed',
        savedChecks: 'unknown',
        scheduled: false,
        needsAttention: true,
      });
      j.save({
        ...row,
        id: 'failed-check',
        routine: definition,
        state: 'review',
        review: {
          revision: 'saved',
          base: 'base',
          diff: 'private',
          files: [],
          truncated: false,
          checks: [{ name: 'test', status: 'failed', output: 'private' }],
        },
      });
      assert.deepEqual(await observe(args, 'alice'), {
        state: 'review',
        savedChecks: 'failed',
        scheduled: false,
        needsAttention: true,
      });
      await assert.rejects(async () => observe(args, 'bob'));
      await assert.rejects(async () => observe({ ...args, revision: 'v2' }, 'alice'));
      await assert.rejects(async () =>
        observe(args, 'alice', undefined, {
          userId: 'alice',
          contextScope: { version: 1, mode: 'project-only', projectId: 'p' },
        }),
      );
    } finally {
      j.close();
    }
  });
  it('keeps overlapping due times fair when one batch cannot verify authority', async () => {
    const j = new Journal(dir);
    try {
      const store = new RoutineStore(j.db);
      const owners = Array.from({ length: 21 }, (_, i) => 'test-' + i);
      const config = {
        directory: dir,
        image: 'pinned',
        model: 'test',
        targets: [{ id: 'demo', name: 'Demo', users: owners, branch: 'main', test: 'fixed' }],
        routines: [{ id: 'check', name: 'Verify', kind: 'checks' as const, targetId: 'demo' }],
      };
      let now = 1000000;
      const calls: string[] = [];
      const scheduler = new CodeAutomation(
        store,
        {
          catalog: (owner) => approvedRoutines(config, owner, ['test'], digest),
          hash: digest,
          authority: async (owner) => {
            if (now === 4600000 && owner !== owners.at(-1)) throw new Error('Transient directory outage');
            return 'v1';
          },
          launch: async (owner) => calls.push(owner),
        },
        () => now,
      );
      const [{ id, revision }] = scheduler.list(owners[0]).routines;
      for (const owner of owners) {
        await scheduler.schedule(owner, { id, revision, requestId: 'op', intervalMinutes: 60, limit: 1 });
      }
      now += 3600000;
      await scheduler.tick();
      assert.deepEqual(calls, []);
      await scheduler.tick();
      assert.deepEqual(calls, [owners.at(-1)]);
      assert.equal(store.get(owners[0], id)?.remaining, 1);
      assert.equal(store.get(owners.at(-1)!, id), undefined);
      now += 30000;
      await scheduler.tick();
      await scheduler.tick();
      assert.deepEqual(calls, [owners.at(-1), ...owners.slice(0, -1)]);
    } finally {
      j.close();
    }
  });
  it('consumes blocked schedule slots and dispatches only after the current prerequisite passes', async () => {
    const j = new Journal(dir);
    try {
      let now = 1000000;
      const first = { id: 'check', targetId: 'demo', kind: 'checks' as const, name: 'Verify' };
      const config = {
        directory: dir,
        image: 'pinned',
        model: 'test',
        targets: [{ id: 'demo', name: 'Demo', users: ['alice'], branch: 'main', test: 'fixed' }],
        routines: [first, { ...first, id: 'next', requiresPassing: 'check' }],
      };
      const store = new RoutineStore(j.db);
      const calls: string[] = [];
      const services = {
        catalog: (owner: string) => approvedRoutines(config, owner, ['test'], digest),
        hash: digest,
        authority: async () => 'approved',
        launch: async (_owner: string, _routine: unknown, id: string) => calls.push(id),
        read: (owner: string, id: string) => j.get(owner, id)!,
      };
      const scheduler = new CodeAutomation(store, services, () => now);
      const [upstream, downstream] = services.catalog('alice');
      const input = {
        id: downstream.id,
        revision: downstream.revision,
        requestId: 'op',
        limit: 3,
        intervalMinutes: 60,
      };
      assert.throws(() => scheduler.run('alice', input, true), /required checks/);
      await scheduler.schedule('alice', input);
      now += 3600000;
      await scheduler.tick();
      assert.equal(store.get('alice', 'next')?.remaining, 2);
      row.routine = { ...first, revision: upstream.revision };
      row.state = 'review';
      row.review = {
        base: 'base',
        revision: 'saved',
        diff: '',
        truncated: false,
        files: [],
        checks: [{ name: 'test', status: 'failed', output: 'failed' }],
      };
      j.save(row);
      now += 3600000;
      await scheduler.tick();
      assert.equal(calls.length, 0);
      assert.equal(store.get('alice', 'next')?.remaining, 1);
      row.review.checks[0].status = 'passed';
      row.version++;
      j.save(row);
      now += 3600000;
      const restarted = new CodeAutomation(store, services, () => now);
      await Promise.all([scheduler.tick(), restarted.tick()]);
      assert.equal(calls.length, 1);
      assert.equal(store.get('alice', 'next'), undefined);
    } finally {
      j.close();
    }
  });

  it('bounds schedules, scopes routine definitions and consumes each due slot at most once', async () => {
    const j = new Journal(dir);
    try {
      let now = 1000000,
        authority = 'v1';
      const config = {
        directory: dir,
        image: 'pinned',
        model: 'test',
        targets: [{ id: 'demo', name: 'Demo', users: ['alice'], branch: 'main', test: 'fixed' }],
        routines: [{ id: 'check', name: 'Verify', kind: 'checks' as const, targetId: 'demo' }],
      };
      const calls: string[] = [];
      const store = new RoutineStore(j.db);
      const services = {
        catalog: (owner: string) => approvedRoutines(config, owner, ['test'], digest),
        hash: digest,
        authority: async () => authority,
        launch: async (_user: string, _item: unknown, id: string) => calls.push(id),
      };
      const scheduler = new CodeAutomation(store, services, () => now);
      assert.deepEqual(scheduler.list('bob').routines, []);
      const [{ id, revision }] = scheduler.list('alice').routines;
      const input = { id, revision, requestId: 'op', intervalMinutes: 60, limit: 2 };
      await assert.rejects(scheduler.schedule('alice', { ...input, limit: 31 }));
      await assert.rejects(scheduler.schedule('alice', { ...input, intervalMinutes: 59 }));
      await assert.rejects(scheduler.schedule('bob', input));
      const [first] = (await scheduler.schedule('alice', input)).routines;
      assert.deepEqual((await scheduler.schedule('alice', input)).routines, [first]);
      await assert.rejects(scheduler.schedule('alice', { ...input, limit: 1 }));
      await scheduler.tick();
      assert.equal(calls.length, 0);
      now += 9 * 3600000;
      await Promise.all([
        scheduler.tick(),
        scheduler.tick(),
        new CodeAutomation(store, services, () => now).tick(),
      ]);
      assert.equal(calls.length, 1);
      assert.equal(store.get('alice', id)?.remaining, 1);
      now += 3600000;
      row.routine = { id, revision, name: 'Verify', kind: 'checks' };
      j.save(row);
      await scheduler.tick();
      assert.equal(calls.length, 1);
      assert.equal(store.get('alice', id), undefined);
      await scheduler.schedule('alice', { ...input, requestId: 'two' });
      now += 3600000;
      authority = 'v2';
      await scheduler.tick();
      assert.equal(calls.length, 1);
      assert.equal(store.get('alice', id), undefined);
      await scheduler.schedule('alice', { ...input, requestId: 'three' });
      await assert.rejects(
        scheduler.schedule('alice', { id, revision, cancel: first.schedule!.id, requestId: 'cancel' }),
      );
      await scheduler.schedule('alice', {
        id,
        revision,
        cancel: store.get('alice', id)!.id,
        requestId: 'cancel',
      });
      assert.equal(store.get('alice', id), undefined);
      config.targets[0].branch = 'other';
      assert.throws(() => scheduler.run('alice', input, true), /changed/);
    } finally {
      j.close();
    }
  });
});
