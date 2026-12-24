import { test } from 'node:test';
import assert from 'node:assert/strict';
import { candidates, available, plan, runLinked } from '../src/linked.ts';
const caps = {
  enabled: true,
  canReview: true,
  canCreate: true,
  actions: ['rerun'],
  targets: [{ id: 'p' }, { id: 'q' }],
  models: ['m', 'n'],
  turnModels: true,
};
const row = { id: 'a', targetId: 'p', state: 'review', review: { revision: 'abc' }, version: 5, model: 'm' };
const peer = { ...row, id: 'b', targetId: 'q' };
test('filter by project, hide archived sessions until activity resumes', () => {
  const org = {
    items: [
      { sessionId: 'a', projectId: 'one', archivedVersion: 5 },
      { sessionId: 'b', projectId: 'two' },
    ],
  };
  assert.deepEqual(candidates([row, peer], org, ''), [peer]);
  assert.deepEqual(candidates([row, peer], org, 'one'), []);
  assert.equal(candidates([{ ...row, version: 6 }, peer], org, 'one')[0].id, 'a');
});
test('reject stale grants, absent reviews, busy writers, queued work and unsupported actions', () => {
  for (const changes of [
    { state: 'running' },
    { queuedPrompt: 'work' },
    { review: undefined },
    { targetId: 'unknown' },
  ]) {
    assert.throws(() => plan({ ...row, ...changes }, caps));
  }
  for (const changes of [{ canReview: false }, { actions: [] }, { enabled: false }])
    assert.throws(() => plan(row, { ...caps, ...changes }));
  assert.equal(available({ ...row, routine: { id: 'read' } }, caps).handoff, false);
});
test('partial failure keeps the exact uncertain operation with its original receipt key', async () => {
  const sent = [];
  const api = {
    action: async (id, body) => {
      sent.push([id, body]);
      if (id === 'b' && sent.length === 2) throw { status: 503 };
      return id === 'b' ? peer : row;
    },
  };
  const ops = [plan(row, caps), plan(peer, caps)];
  assert.notEqual(ops[0].requestId, ops[1].requestId);
  const [first, second] = await runLinked(api, ops);
  assert.equal(first.state, 'accepted');
  assert.equal(second.state, 'uncertain');
  assert.equal(second.retry, ops[1]);
  assert.ok(Object.isFrozen(second.retry));
  assert.equal((await runLinked(api, [second.retry]))[0].state, 'accepted');
  assert.deepEqual(sent[1], sent[2]);
  assert.deepEqual(
    sent.map(([id]) => id),
    ['a', 'b', 'b'],
  );
});
test('permission and version changes never yield a retry or sensitive evidence', async () => {
  for (const [status, state] of [
    [401, 'denied'],
    [403, 'denied'],
    [404, 'denied'],
    [409, 'outdated'],
    [400, 'rejected'],
  ]) {
    assert.deepEqual(
      await runLinked(
        {
          action: async () => {
            throw { status };
          },
        },
        [plan(row, caps)],
      ),
      [{ state }],
    );
  }
  assert.deepEqual(await runLinked({ action: async () => ({ ...row, targetId: 'q' }) }, [plan(row, caps)]), [
    { state: 'denied' },
  ]);
});
test('handoff sends only reviewed text and model to a single task', async () => {
  const op = plan({ ...peer, message: 'private', history: [{ prompt: 'other text' }] }, caps, {
    prompt: 'Review the interface',
    model: 'n',
  });
  const api = {
    turn: async (id, body) => {
      assert.equal(id, 'b');
      assert.deepEqual(body, {
        version: 5,
        requestId: op.requestId,
        prompt: 'Review the interface',
        model: 'n',
      });
      return peer;
    },
  };
  assert.equal((await runLinked(api, [op]))[0].state, 'accepted');
  assert.throws(() => runLinked(api, [plan(row, caps), op]));
  assert.throws(() => runLinked(api, [op, op]));
  for (const changes of [{ turnModels: false }, { canCreate: false }, { models: ['m'] }]) {
    assert.throws(() => plan(peer, { ...caps, ...changes }, { prompt: 'review', model: 'n' }));
  }
  assert.throws(() => plan(peer, caps, { prompt: ' ', model: 'm' }));
});
