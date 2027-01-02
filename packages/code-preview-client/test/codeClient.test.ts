import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CodeClient, type CodeSession } from '../src/CodeClient.ts';
import { passedOnRetry } from '../src/attention.ts';

test('only a matching, complete, successful check-only retry qualifies as passed on retry', () => {
  const session = {
    state: 'review', attempt: 'retry',
    review: { revision: 'edited', checks: [{ status: 'passed' }] },
    checkAttempts: [{ id: 'retry', revision: 'edited', outcome: 'passed' }],
  } as CodeSession;
  assert.equal(passedOnRetry(session), true);
  assert.equal(passedOnRetry({ ...session, attempt: 'next' }), false);
  assert.equal(passedOnRetry({ ...session, state: 'running' }), false);
  assert.equal(passedOnRetry({ ...session, checkAttempts: [] }), false);
  const review = session.review!;
  for (const change of [{ revision: 'new' }, { checks: [] }, { truncated: true }]) {
    assert.equal(passedOnRetry({ ...session, review: { ...review, ...change } }), false);
  }
  review.checks[0].status = 'failed';
  assert.equal(passedOnRetry(session), false);
});

test('a matching stream receipt can cancel a stalled steering request without resubmitting it', async () => {
  const receipt = new AbortController();
  const input = { requestId: 'note', attempt: 'turn', prompt: 'Keep the tests.' };
  let requests = 0;
  const api = new CodeClient({
    request: async (path, init) => {
      requests++;
      assert.equal(path, '/code/sessions/task/steer');
      assert.equal(init.method, 'POST');
      assert.deepEqual(JSON.parse(String(init.body)), input);
      const signal = init.signal!;
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
      signal.throwIfAborted();
      return Response.json({});
    },
  });
  const sent = api.steer('task', input, receipt.signal);
  receipt.abort();
  await assert.rejects(sent, { name: 'AbortError' });
  assert.equal(requests, 1);
});

test('answers one specific question and renames only the expected task title', async () => {
  const posts: unknown[] = [];
  const api = new CodeClient({
    request: async (path, init) => {
      assert.equal(init.method, 'POST');
      posts.push([path, JSON.parse(String(init.body))]);
      return Response.json({ id: 'abc', version: 5 });
    },
  });
  await api.answer('abc', 'q1', 'Detailed');
  await api.answer('abc', 'q2', null);
  await api.renameSession('abc', 'before', 'after');
  assert.deepEqual(posts, [
    ['/code/sessions/abc/answer', { questionId: 'q1', answer: 'Detailed' }],
    ['/code/sessions/abc/answer', { questionId: 'q2', skip: true }],
    ['/code/sessions/abc/rename', { previousTitle: 'before', title: 'after' }],
  ]);
});

test('Code is unavailable on older installations, access denial and unsupported versions', async () => {
  for (const status of [403, 404, 401, 200]) {
    const api = new CodeClient({
      request: async () => Response.json({ enabled: true, version: 2, targets: [] }, { status }),
    });
    assert.equal(await api.capabilities(), null);
  }
});

test('preview-only leases and browser gestures use the paired shell transport in order', async () => {
  const requests: unknown[] = [];
  const api = new CodeClient({
    request: async (path, init) => {
      assert.equal(path, '/code/sessions/s-1/shell');
      assert.equal(init.method, 'POST');
      requests.push(JSON.parse(String(init.body)));
      return Response.json({
        id: 'lease',
        sequence: requests.length - 1,
        debugOnly: true,
        idleTimeoutSeconds: 1800,
      });
    },
  });
  const lease = await api.shell('s-1', { op: 'open', version: 4, debugOnly: true });
  assert.equal(lease.debugOnly, true);
  assert.equal(lease.idleTimeoutSeconds, 1800);
  const send = await api.shell('s-1', {
    op: 'debug',
    id: lease.id,
    sequence: lease.sequence,
    action: 'browserInput',
    operation: 'text',
    text: '  Café 🌱 ',
  });
  assert.equal(send.sequence, 1);
  await api.shell('s-1', {
    op: 'debug',
    id: lease.id,
    sequence: send.sequence,
    action: 'browserInput',
    operation: 'resize',
    width: 390,
    height: 844,
  });
  assert.deepEqual(requests, [
    { op: 'open', version: 4, debugOnly: true },
    { op: 'debug', id: 'lease', sequence: 0, action: 'browserInput', operation: 'text', text: '  Café 🌱 ' },
    {
      op: 'debug',
      id: 'lease',
      sequence: 1,
      action: 'browserInput',
      operation: 'resize',
      width: 390,
      height: 844,
    },
  ]);
});

test('dismissing a pane cancels the in-flight shell read without resending it', async () => {
  const pending = new AbortController();
  let requests = 0;
  const api = new CodeClient({
    request: async (path, init) => {
      requests++;
      assert.equal(path, '/code/sessions/s-1/shell');
      assert.equal(init.signal, pending.signal);
      assert.deepEqual(JSON.parse(String(init.body)), { op: 'read', id: 'lease' });
      await new Promise((resolve) => pending.signal.addEventListener('abort', resolve, { once: true }));
      pending.signal.throwIfAborted();
      return Response.json({});
    },
  });
  const read = api.shell('s-1', { op: 'read', id: 'lease' }, pending.signal);
  pending.abort();
  await assert.rejects(read, { name: 'AbortError' });
  assert.equal(requests, 1);
});

test('switching previews cancels the exact repository request without changing the file path', async () => {
  const pending = new AbortController();
  const api = new CodeClient({
    request: async (path, init) => {
      assert.equal(path, '/code/sessions/s-1/file?path=docs%2F%5Ba%5D%20%231.css');
      assert.equal(init.method, 'GET');
      assert.equal(init.signal, pending.signal);
      await new Promise((resolve) => pending.signal.addEventListener('abort', resolve, { once: true }));
      pending.signal.throwIfAborted();
      return Response.json({});
    },
  });
  const read = api.file('s-1', 'docs/[a] #1.css', pending.signal);
  pending.abort();
  await assert.rejects(read, { name: 'AbortError' });
});

test('a proxy response cannot replace account guidance with arbitrary text', async () => {
  for (const response of [
    new Response('Proxy unavailable', { status: 403 }),
    Response.json({ reason: 'internal details' }, { status: 403 }),
  ]) {
    const api = new CodeClient({ request: async () => response });
    let denied = false;
    const result = await api.capabilities({}, (status, reason) => {
      denied = true;
      assert.equal(status, 403);
      assert.equal(reason, undefined);
    });
    assert.equal(denied, true);
    assert.equal(result, null);
  }
});

test('Code uses the existing transport, preserves operation identity and surfaces conflicts', async () => {
  const api = new CodeClient({
    request: async (path, init, token) => {
      assert.equal(token, 'fixture');
      assert.equal(path, '/code/sessions/s-1/turns');
      assert.equal(init.method, 'POST');
      assert.equal(new Headers(init.headers).get('Content-Type'), 'application/json');
      assert.deepEqual(JSON.parse(String(init.body)), { requestId: 'r', version: 1, prompt: 'Test' });
      return Response.json({}, { status: 409 });
    },
  });
  assert.throws(() => api.get('..'), TypeError);
  await assert.rejects(
    api.turn('s-1', { requestId: 'r', version: 1, prompt: 'Test' }, { token: 'fixture' }),
    { status: 409 },
  );
});
