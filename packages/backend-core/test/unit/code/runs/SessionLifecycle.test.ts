import { startActivity } from '../../../../src/modules/code/domain/Activity.js';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { CodeHost } from '../../../../src/infrastructure/code/CodeHost.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('Managed Code session — Session Lifecycle', function () {
  this.timeout(30000);

  let session: ReturnType<typeof managedSession>;
  let dir: typeof session.dir;
  let row: typeof session.row;
  let conversationHost: typeof session.conversationHost;

  beforeEach(() => {
    session = managedSession();
    ({ dir, row, conversationHost } = session);
  });

  afterEach(() => rmSync(session.dir, { recursive: true, force: true }));

  describe('Steering a running Code task', () => {
    const scope = { actor: 'actor', runId: 'run', conversation: 'chat', after: 0 };
    const request = { requestId: 'note', attempt: 'first', prompt: 'Check the mobile layout too.' };
    let host: CodeHost;

    beforeEach(() => {
      host = conversationHost();
      Object.assign(row, {
        actor: scope.actor,
        run: scope.runId,
        conversation: scope.conversation,
        attempt: request.attempt,
        state: 'running',
        steerable: true,
        queuedPrompt: 'Separate follow-up',
      });
      row.history[0].activity = startActivity(request.attempt);
      host.journal.save(row);
      const job = { row, repo: host.repository(row), abort: new AbortController() };
      host['jobs'].set(row.id, job);
      host['jobs'].set(scope.conversation, job);
    });

    afterEach(() => host.journal.close());

    it('keeps one receipt across retries, with a distinct queue and a durable acknowledgement', async () => {
      const send = () => host.mutate('alice', row.id, 'steer', request, true);
      await send();
      await send();
      const expected = [{ sequence: 1, text: request.prompt }];
      assert.deepEqual(await host['steering'](scope), expected);
      assert.deepEqual(await host['steering'](scope), expected);
      const pending = host.read('alice', row.id).history[0].steering;
      assert.equal(pending?.length, 1);
      assert.equal(pending[0].status, 'pending');

      await host['steering']({ ...scope, after: 1, acknowledgeOnly: true });
      assert.deepEqual(await host['steering']({ ...scope, after: 1 }), []);
      const refreshed = host.read('alice', row.id);
      assert.equal(refreshed.history[0].steering?.[0].status, 'applied');
      assert.equal(refreshed.queuedPrompt, 'Separate follow-up');
      assert.equal(refreshed.history.length, 1);
    });

    it('binds guidance to a task, actor and attempt and never modifies permissions', async () => {
      const send = (fields = {}, owner = 'alice') =>
        host.mutate(owner, row.id, 'steer', { ...request, ...fields }, true);
      await assert.rejects(send({}, 'bob'));
      await assert.rejects(send({ attempt: 'previous' }), { status: 409 });
      await assert.rejects(send({ permissions: { autoApprove: true } }));
      await assert.rejects(send({ model: 'other' }));
      await assert.rejects(send({ prompt: ' ' }));
      await send();
      await assert.rejects(send({ prompt: 'Changed' }));
      assert.deepEqual(await host['steering']({ ...scope, actor: 'other' }), []);
      assert.deepEqual(await host['steering']({ ...scope, runId: 'other' }), []);
      await assert.rejects(host['steering']({ ...scope, after: 2 }), { status: 409 });
      assert.equal(row.permissions, undefined);
      assert.equal(row.history[0].steering?.[0].status, 'pending');
    });

    it('holds guidance during approvals and marks unread directions after an interrupted task', async () => {
      await host.mutate('alice', row.id, 'steer', request, true);
      row.approval = { id: 'pending', summary: 'Review', createdAt: new Date().toISOString(), tools: [] };
      host.journal.save(row);
      assert.deepEqual(await host['steering'](scope), []);
      await assert.rejects(host.mutate('alice', row.id, 'steer', { ...request, requestId: 'other' }, true), {
        status: 409,
      });
      host.journal.close();
      host = new CodeHost(join(dir, 'settings.json'));
      const interrupted = host.read('alice', row.id);
      assert.equal(interrupted.state, 'blocked');
      assert.equal(interrupted.history[0].steering?.[0].status, 'undelivered');
      assert.equal(interrupted.steerable, false);
    });
  });

  it('stops the selected attempt during a pending model read and drops queued work', async () => {
    const host = conversationHost();
    const repo = host.repository(row);
    const abort = new AbortController();
    Object.assign(row, {
      actor: 'actor',
      conversation: 'chat',
      base: 'base',
      attempt: 'first',
      state: 'running',
      queuedPrompt: 'Must never start',
      question: { id: 'question', text: 'Continue?', options: [] },
    });
    row.history[0].activity = startActivity('first');
    host.journal.save(row);
    const initial = row.version;
    const job = { row, repo, abort };
    host['jobs'].set(row.id, job);
    repo.tree = async () => 'tree';
    host['watchActivity'] = async () => undefined;
    let observing!: () => void;
    const started = new Promise<void>((resolve) => {
      observing = resolve;
    });
    const cancelled: string[] = [];
    Object.defineProperty(host, 'runs', {
      value: {
        createRun: async () => ({ runId: 'run' }),
        getRun: async () => {
          observing();
          return new Promise(() => {});
        },
        cancelRun: async (run: string, actor: string) => {
          cancelled.push(run + '/' + actor);
          return { runId: run, status: 'cancelled' };
        },
      },
    });
    const stop = (attempt: string, version: number, requestId: string) =>
      host.mutate('alice', row.id, 'stop', { requestId, version, attempt }, true);
    const work = host['perform'](job, 'Investigate');
    try {
      await started;
      assert.ok(row.version > initial);
      await assert.rejects(stop('older', row.version, 'wrong'), { status: 409 });
      await assert.rejects(
        host.mutate('bob', row.id, 'stop', { requestId: 'wrong-owner', attempt: 'first' }, true),
      );
      assert.equal(abort.signal.aborted, false);

      const receipt = await stop('first', initial, 'stop-first');
      assert.equal(receipt.state, 'stopping');
      assert.equal(receipt.attempt, 'first');
      assert.equal(receipt.queuedPrompt, undefined);
      assert.equal(receipt.question, undefined);
      assert.equal(abort.signal.aborted, true);
      await work;
      assert.deepEqual(cancelled, ['run/actor']);
      assert.equal(host.read('alice', row.id).state, 'stopped');
      assert.equal(row.history[0].activity.status, 'stopped');
      assert.equal(host['jobs'].size, 0);

      for (const id of ['stop-first', 'second-device']) {
        assert.equal((await stop('first', initial, id)).state, 'stopped');
      }
      row.state = 'running';
      row.attempt = 'next';
      host.journal.save(row);
      await assert.rejects(stop('first', initial, 'stop-first'), { status: 409 });
      await assert.rejects(stop('first', row.version, 'new-request'), { status: 409 });
      assert.equal(host.read('alice', row.id).state, 'running');
    } finally {
      abort.abort();
      await work;
      host.journal.close();
    }
  });

  it('keeps version-only clients safe and signals cancellation during checkout', async () => {
    const host = conversationHost();
    const repo = host.repository(row);
    const abort = new AbortController();
    row.state = 'running';
    row.attempt = 'checking-out';
    const job = { row, repo, abort };
    host['jobs'].set(row.id, job);
    host.journal.save(row);
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    repo.clone = async (signal) => {
      assert.equal(signal, abort.signal);
      entered();
      await new Promise<void>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    };
    const work = host['perform'](job, 'Inspect');
    try {
      await started;
      const stop = (version: number) =>
        host.mutate('alice', row.id, 'stop', { version, requestId: 'stop' }, true);
      await assert.rejects(stop(row.version - 1), { status: 409 });
      await stop(row.version);
      await work;
      assert.equal(host.read('alice', row.id).state, 'stopped');
      assert.equal(row.actor, undefined);
    } finally {
      abort.abort();
      await work;
      host.journal.close();
    }
  });
});
