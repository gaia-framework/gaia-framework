import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TasksClient } from '../src/clients/TasksClient';
import type { CreateTaskParams } from '../src/models/tasks/ScheduledTask';

const input: CreateTaskParams = {
  executionMode: 'run',
  deliveryChannels: ['conversation'],
  schedule: { localDateTime: '2030-01-02T09:00', timezone: 'America/New_York' },
  payload: {
    kind: 'run',
    content: [{ type: 'text', text: 'Summarize synthetic notes.' }],
    execution: { maxToolCallRounds: 2 },
  },
};

test('task creation serializes the existing contract and forwards authentication and cancellation', async () => {
  const signal = new AbortController().signal;
  const client = new TasksClient({
    request: async (path, init, token) => {
      assert.equal(path, '/tasks');
      assert.equal(init.method, 'POST');
      assert.equal(init.signal, signal);
      assert.equal(token, 'synthetic');
      assert.equal(new Headers(init.headers).get('Content-Type'), 'application/json');
      assert.equal(new Headers(init.headers).get('X-Test'), 'kept');
      assert.deepEqual(JSON.parse(String(init.body)), input);

      return Response.json({ id: 'created', ...input }, { status: 201 });
    },
  });

  const task = await client.create(input, { signal, token: 'synthetic', headers: { 'X-Test': 'kept' } });

  assert.equal(task.id, 'created');
});

test('schedule-only updates omit payload and retain ISO response dates', async () => {
  const client = new TasksClient({
    request: async (path, init) => {
      assert.equal(path, '/tasks/id%2Fone');
      assert.equal(init.method, 'PUT');
      assert.deepEqual(JSON.parse(String(init.body)), { schedule: input.schedule });

      return Response.json({ nextTriggerAt: '2030-01-02T14:00:00.000Z' });
    },
  });

  const result = await client.update('id/one', { schedule: input.schedule });

  assert.equal(result.nextTriggerAt, '2030-01-02T14:00:00.000Z');
});

test('task actions accept empty 204 responses and history uses escaped resource IDs', async () => {
  const calls: string[] = [];
  const client = new TasksClient({
    request: async (path, init) => {
      calls.push(`${init.method} ${path}`);

      return init.method === 'GET' || path.endsWith('/resume')
        ? Response.json([])
        : new Response(null, { status: 204 });
    },
  });

  await client.list();
  await client.get('one');
  await client.pause('one');
  await client.resume('one');
  await client.cancel('one');
  await client.delete('one');
  await client.listExecutions('one');
  await client.getExecution('one', 'two/three');

  assert.deepEqual(calls, [
    'GET /tasks',
    'GET /tasks/one',
    'POST /tasks/one/pause',
    'POST /tasks/one/resume',
    'POST /tasks/one/cancel',
    'DELETE /tasks/one',
    'GET /tasks/one/executions',
    'GET /tasks/one/executions/two%2Fthree',
  ]);
});

test('task errors show validation details and never automatically retry mutations', async () => {
  let calls = 0;
  const client = new TasksClient({
    request: async () => {
      calls++;

      return Response.json({ error: 'dueAt must be in the future' }, { status: 400 });
    },
  });

  await assert.rejects(client.create(input), /dueAt must be in the future \(400\)/);
  assert.equal(calls, 1);
});

test('task cancellation propagates unchanged without retries', async () => {
  const controller = new AbortController();
  controller.abort();
  const client = new TasksClient({
    request: async (_path, init) => {
      init.signal?.throwIfAborted();

      throw new Error('Unexpected request');
    },
  });

  await assert.rejects(client.list({ signal: controller.signal }), { name: 'AbortError' });
});

test('task errors retain field paths from both serialized Zod validation formats', async () => {
  const issues = [{ path: ['conversationId'], message: 'Invalid UUID', code: 'invalid_format' }];

  for (const error of [{ issues }, { name: 'ZodError', message: JSON.stringify(issues) }]) {
    const client = new TasksClient({
      request: async () => Response.json({ error }, { status: 400 }),
    });

    await assert.rejects(client.create(input), /conversationId: Invalid UUID \(400\)/);
  }
});
