import assert from 'node:assert/strict';
import test from 'node:test';
import { SubagentsClient } from '../src/clients/SubagentsClient.js';
import { RunsClient } from '../src/clients/RunsClient.js';
import { ApiClientError } from '../src/clients/AuthClient.js';
import { ConversationsClient } from '../src/clients/ConversationsClient.js';
import type { Transport } from '../src/transport/index.js';

test('subagent operations encode IDs, retain mutation identity, and use the shared authenticated transport', async () => {
  const requests: Array<{ path: string; init?: RequestInit; token?: string }> = [];
  const client = new SubagentsClient({ request: async (path, init, token) => {
    requests.push({ path, init, token });
    return Response.json({ id: 'worker', state: 'open' });
  } } satisfies Transport);
  const controller = new AbortController();
  const options = { idempotencyKey: 'same-operation', token: 'credential', headers: { 'x-request': 'retained' }, signal: controller.signal };
  await client.spawnSubagent('parent/id', { name: 'Code reviewer', task: 'Inspect files', assistantId: 'assistant' }, options);
  await client.spawnSubagent('parent/id', { name: 'Code reviewer', task: 'Inspect files', assistantId: 'assistant' }, options);
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(requests[0].path, '/runs/parent%2Fid/subagents');
  assert.deepEqual(JSON.parse(String(requests[0].init?.body)), { name: 'Code reviewer', task: 'Inspect files', assistantId: 'assistant' });
  assert.equal(requests[0].token, 'credential');
  assert.equal(requests[0].init?.signal, controller.signal);
  assert.deepEqual(requests[0].init?.headers, { 'Content-Type': 'application/json', 'x-request': 'retained', 'Idempotency-Key': 'same-operation' });

  const content = [{ type: 'text' as const, text: 'Continue' }];
  await client.createRun('worker/id', { content }, options);
  await client.createRun('worker/id', { content }, options);
  assert.deepEqual(requests[2], requests[3]);
  assert.equal(requests[2].path, '/subagents/worker%2Fid/runs');
  assert.deepEqual(JSON.parse(String(requests[2].init?.body)), { content });
  await client.closeSubagent('worker/id', options);
  assert.equal(requests[4].path, '/subagents/worker%2Fid/close');
  assert.equal(requests[4].init?.method, 'POST');
});

test('reused worker assignments explicitly target the current parent while preserving report provenance', async () => {
  const content = [{ type: 'text' as const, text: 'Review the next task' }];
  const report = { id: 'report', subagentId: 'worker', childRunId: 'child', parentRunId: 'new-parent',
    sequence: 1, message: 'Checking the change', createdAt: '2026-10-21T20:00:00Z' };
  const client = new SubagentsClient({ request: async (_path, init) => {
    if (init?.method === 'POST') {
      assert.deepEqual(JSON.parse(String(init.body)), { content, parentRunId: 'new-parent' });
      return Response.json({ id: 'child', parentRunId: 'new-parent', rootRunId: 'new-parent' });
    }
    return Response.json({ id: 'worker', parentRunId: 'origin-parent', parentConversationId: 'chat', reports: [report] });
  } } satisfies Transport);
  const run = await client.createRun('worker', { content, parentRunId: 'new-parent' }, { idempotencyKey: 'assignment-key' });
  assert.equal(run.parentRunId, 'new-parent');
  const worker = await client.getSubagent('worker');
  assert.equal(worker.parentConversationId, 'chat');
  assert.deepEqual(worker.reports, [report]);
});

test('query endpoints preserve pagination envelopes and forward read cancellation', async () => {
  const paths: string[] = [];
  const envelope = { subagents: [], runs: [], nextCursor: 'next' };
  const client = new SubagentsClient({ request: async (path, init) => {
    paths.push(path);
    assert.equal(init?.method, 'GET');
    return Response.json(envelope);
  } } satisfies Transport);
  assert.deepEqual(await client.listSubagents('parent/id', { cursor: 'a/b', limit: 20 }), envelope);
  assert.deepEqual(await client.listRuns('worker/id', { cursor: 'a/b', limit: 20 }), envelope);
  await client.getSubagent('worker/id');
  assert.deepEqual(paths, ['/runs/parent%2Fid/subagents?cursor=a%2Fb&limit=20', '/subagents/worker%2Fid/runs?cursor=a%2Fb&limit=20', '/subagents/worker%2Fid']);
});

test('subagent errors retain structured conflict codes for safe recovery', async () => {
  const client = new SubagentsClient({ request: async () => Response.json({ code: 'subagent_busy', message: 'A turn is already running' }, { status: 409 }) } satisfies Transport);
  await assert.rejects(client.createRun('worker', { content: [] }, { idempotencyKey: 'operation' }), error => {
    assert(error instanceof ApiClientError);
    assert.equal(error.status, 409);
    assert.equal(error.code, 'subagent_busy');
    return true;
  });
});

test('conversation creation retains explicit delegation opt-in and opt-out while omitting absent configuration', async () => {
  const bodies: unknown[] = [];
  const client = new ConversationsClient({ request: async (_path, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ id: 'conversation' });
  } } satisfies Transport);
  for (const delegation of [undefined, { enabled: false }, { enabled: true }]) {
    await client.createConversation({ title: 'Chat', model: 'model', delegation });
  }
  assert.deepEqual(bodies, [
    { title: 'Chat', model: 'model' },
    { title: 'Chat', model: 'model', delegation: { enabled: false } },
    { title: 'Chat', model: 'model', delegation: { enabled: true } },
  ]);
});


test('Run creation preserves caller-supplied headers', async () => {
  let sentHeaders: Headers | undefined;
  const client = new RunsClient({ request: async (_path, init) => {
    sentHeaders = new Headers(init?.headers);
    return Response.json({ runId: 'parent', conversationId: 'chat', status: 'queued' });
  } } satisfies Transport);
  await client.createRun({ conversationId: 'chat', content: [{ type: 'text', text: 'Hello' }] }, { headers: { 'x-gaia-capabilities': 'another-feature' } });
  assert.equal(sentHeaders?.get('X-GAIA-Capabilities'), 'another-feature');
});
