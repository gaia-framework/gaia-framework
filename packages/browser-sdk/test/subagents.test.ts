import assert from 'node:assert/strict';
import test from 'node:test';
import { GaiaFrameworkClient } from '../dist/index.js';
import { requestUrl } from './browser-fixtures.js';

test('browser composition exposes subagents through authenticated transport and preserves operation identity', async t => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ path: string; headers: Headers }> = [];
  globalThis.fetch = async (input, init) => {
    requests.push({ path: requestUrl(input).pathname, headers: new Headers(init?.headers) });
    return Response.json({ id: 'worker', state: 'open' });
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  const client = new GaiaFrameworkClient({ endpoint: 'https://api.example.test/v1', auth: { credential: { apiKey: 'test-key' } } });
  await client.subagents.spawnSubagent('parent', { name: 'Inspector', task: 'Inspect' }, { idempotencyKey: 'operation' });
  assert.equal(requests[0].path, '/v1/runs/parent/subagents');
  assert.equal(requests[0].headers.get('Idempotency-Key'), 'operation');
  assert.equal(requests[0].headers.get('x-api-key'), 'test-key');
  await client.agentTeams.assign('parent', 'A', { expectedTaskRevision: 2, expectedBindingRevision: 1, inputs: [] }, { idempotencyKey: 'assign-1' });
  assert.equal(requests[1].path, '/v1/runs/parent/team/tasks/A/attempts');
  assert.equal(requests[1].headers.get('Idempotency-Key'), 'assign-1');
  assert.equal(requests[1].headers.get('x-api-key'), 'test-key');
});

test('parent Run admission preserves JSON and authentication headers through the browser transport', async t => {
  const originalFetch = globalThis.fetch;
  let sentHeaders = new Headers();
  globalThis.fetch = async (_input, init) => {
    sentHeaders = new Headers(init?.headers);
    return Response.json({ runId: 'parent', status: 'queued' });
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  const client = new GaiaFrameworkClient({ endpoint: 'https://api.example.test/v1', auth: { credential: { apiKey: 'test-key' } } });

  await client.runs.createRun({ conversationId: 'conversation', content: [{ type: 'text', text: 'Inspect' }] });

  assert.equal(sentHeaders.get('Content-Type'), 'application/json');
  assert.equal(sentHeaders.has('X-GAIA-Capabilities'), false);
  assert.equal(sentHeaders.get('x-api-key'), 'test-key');
});
