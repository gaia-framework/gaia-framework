import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkflowRunner } from '../../../src/modules/code/application/WorkflowRunner.js';
import type { Task } from '../../../src/modules/code/domain/Session.js';
import type { ApprovedRoutine } from '../../../src/modules/code/domain/Routine.js';
import { Journal, digest } from '../../../src/modules/code/infrastructure/persistence/Journal.js';
import { WorkflowStore } from '../../../src/modules/code/infrastructure/persistence/WorkflowStore.js';

describe('Code workflow dispatcher', () => {
  const owner = 'demo';
  let dir: string;
  let journal: Journal;
  let key: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'code-workflow-'));
    journal = new Journal(dir);
    key = digest(journal.issue(owner, 'access', 'authority', 'session').token);
  });
  afterEach(() => {
    journal.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function setup() {
    const catalog: ApprovedRoutine[] = ['build', 'docs', 'review', 'verify'].map((id) => ({
      id,
      name: id,
      revision: 'v1',
      kind: id === 'review' ? 'review' : 'checks',
      prompt: 'Inspect',
      targetId: id,
      model: 'test',
      ...(id === 'review' ? { requiresPassing: 'build' } : {}),
    }));
    const tasks = new Map<string, Task>();
    const calls: string[] = [];
    let writes = 0;
    const latest = new Map<string, string>();
    const open = () =>
      new WorkflowRunner(new WorkflowStore(journal.db), {
        catalog: () => catalog,
        latest: (_, id) => latest.get(id),
        authority: async () => 'authority',
        hash: digest,
        read: (_, id) => tasks.get(id)!,
        write: async (work) => {
          writes++;
          await work();
        },
        launch: async (user, routine, operation) => {
          const id = routine.id;
          calls.push(id);
          journal.reserve(user, operation, digest(id), id);
          tasks.set(id, {
            id,
            owner: user,
            version: 1,
            routine,
            state: 'running',
            title: routine.name,
            targetId: routine.targetId,
            repository: routine.targetId,
            branch: 'main',
            host: 'managed',
            model: routine.model,
            updatedAt: new Date().toISOString(),
            message: '',
            policy: 'test',
            history: [{ prompt: routine.prompt }],
            comments: [],
            checkpoints: [],
          });
          latest.set(id, id);
        },
      });
    const runner = open();
    const steps = catalog.map(({ id, revision }) => ({
      id,
      revision,
      after: id === 'verify' ? ['review'] : [],
    }));
    const input = { requestId: 'group', steps };
    const finish = (id: string, status: 'passed' | 'failed' = 'passed') => {
      const task = tasks.get(id)!;
      task.state = 'review';
      task.version++;
      task.review = {
        revision: 'head',
        base: 'main',
        diff: '',
        truncated: false,
        files: [],
        checks: [{ name: id, status, output: '' }],
      };
    };

    const state = () => runner.request(owner, key).workflow!;
    return { runner, open, catalog, tasks, calls, latest, input, finish, state, writes: () => writes };
  }

  it('validates the approved graph and deduplicates submissions without disclosing the grant', () => {
    const { runner, input } = setup();
    const send = (steps: unknown) => runner.request(owner, key, { ...input, steps });
    assert.throws(() => send(input.steps.slice().reverse()));
    assert.throws(() => send([input.steps[0], input.steps[0]]));
    assert.throws(() => send([input.steps[0], { ...input.steps[1], revision: 'invalid' }]));
    const first = send(input.steps);
    assert.deepEqual(send(input.steps), first);
    assert.equal(JSON.stringify(first).includes(key), false);
    assert.throws(() => send(input.steps.slice(0, 2)));
    assert.throws(() => runner.request(owner, key, { ...input, requestId: 'other' }));
    assert.deepEqual(runner.request('another', key), {});
  });

  it('resumes from receipts after journal reopen, bounds concurrency and propagates failures', async () => {
    const { runner, input, open, calls, writes, finish } = setup();
    runner.request(owner, key, input);
    await runner.tick();
    assert.deepEqual(calls, ['build', 'docs']);
    journal.close();
    journal = new Journal(dir);
    const restored = open();
    await restored.tick();
    const before = writes();
    await restored.tick();
    assert.equal(writes(), before);
    finish('build', 'failed');
    finish('docs');
    await restored.tick();
    const plan = restored.request(owner, key).workflow!;
    assert.equal(plan.state, 'complete');
    assert.deepEqual(
      plan.steps.map((s) => s.state),
      ['failed', 'passed', 'blocked', 'blocked'],
    );
    assert.deepEqual(calls, ['build', 'docs']);
  });

  it('unlocks reviewed gates in order and guards against later edits', async () => {
    const { runner, input, calls, finish, tasks, state } = setup();
    runner.request(owner, key, input);
    await runner.tick();
    finish('build');
    await runner.tick();
    assert.deepEqual(calls, ['build', 'docs', 'review']);
    finish('review');
    finish('docs');
    tasks.get('build')!.version++;
    await runner.tick();
    assert.equal(state().steps[0].state, 'blocked');
    assert.equal(state().steps[2].state, 'passed', 'Keep the accepted review result');
    assert.equal(state().steps[3].state, 'blocked', 'Do not dispatch through a stale ancestor');
    assert.deepEqual(calls, ['build', 'docs', 'review']);
  });

  it('rechecks required results after restart without blocking independent work', async () => {
    const { runner, open, input, latest, calls, catalog, finish, state } = setup();
    catalog.push({ ...catalog[1], id: 'independent' });
    input.steps.push({ id: 'independent', revision: 'v1', after: ['docs'] });
    runner.request(owner, key, input);
    await runner.tick();
    finish('build');
    await runner.tick();
    latest.set('build', 'replacement');
    finish('docs');
    finish('review');

    const resumed = open();
    await resumed.tick();
    assert.deepEqual(calls, ['build', 'docs', 'review', 'independent']);
    assert.equal(state().steps[3].state, 'blocked');
    finish('independent');
    await resumed.tick();
    assert.equal(state().state, 'complete');
    assert.equal(state().steps[4].state, 'passed');
  });

  it('blocks superseded required checks', async () => {
    const { runner, input, latest, finish, state } = setup();
    runner.request(owner, key, input);
    await runner.tick();
    finish('build');
    latest.set('build', 'other-run');
    await runner.tick();
    assert.equal(state().steps[2].state, 'blocked');
  });

  it('never replays an uncertain submission with a missing receipt', async () => {
    const { runner, input, calls, state } = setup();
    runner.request(owner, key, input);
    await runner.tick();
    journal.db.exec("DELETE FROM receipts WHERE job='build'");
    await runner.tick();
    assert.deepEqual(calls, ['build', 'docs']);
    assert.equal(state().steps[0].state, 'blocked');
  });

  it('recovers accepted task links and results after cancelling before the next scan', async () => {
    const { runner, input, state, finish, calls } = setup();
    runner.request(owner, key, input);
    await runner.tick();
    const stopped = runner.request(owner, key, { cancel: state().id }).workflow!;
    assert.equal(stopped.steps[0].taskId, 'build');
    finish('build');
    finish('docs', 'failed');
    await runner.tick();
    assert.equal(state().state, 'cancelled');
    assert.deepEqual(
      state().steps.map((step) => step.state),
      ['passed', 'failed', 'blocked', 'blocked'],
    );
    assert.deepEqual(calls, ['build', 'docs']);
  });

  for (const action of ['cancel', 'revoke', 'edit']) {
    it('prevents later launches on ' + action, async () => {
      const { runner, input, calls, state, catalog, finish } = setup();
      runner.request(owner, key, input);
      await runner.tick();
      if (action === 'cancel') runner.request(owner, key, { cancel: state().id });
      if (action === 'revoke') journal.db.exec('DELETE FROM keys');
      if (action === 'edit') catalog[0].revision = 'v2';
      finish('build');
      await runner.tick();
      assert.deepEqual(calls, ['build', 'docs']);
      if (action === 'edit') assert.deepEqual(runner.request(owner, key), {});
      else assert.equal(state().state, action === 'cancel' ? 'cancelled' : 'blocked');
    });
  }
});
