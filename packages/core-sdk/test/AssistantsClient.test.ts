import assert from 'node:assert/strict';
import test from 'node:test';
import { AssistantsClient } from '../src/clients/AssistantsClient.js';
import type { Transport } from '../src/transport/index.js';

test('updates an Assistant with a partial PATCH request', async () => {
  let observedPath = '';
  let observedInit: RequestInit | undefined;
  const client = new AssistantsClient({
    request: async (path, init) => {
      observedPath = path;
      observedInit = init;
      return new Response(JSON.stringify({
        id: 'assistant-1',
        name: 'Reviewer',
        description: 'Reviews code',
        model: 'openai/gpt-5.6-terra',
        instructions: 'Updated identity',
        createdAt: '2026-08-08T00:00:00.000Z',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  } satisfies Transport);

  const assistant = await client.updateAssistant('assistant-1', {
    instructions: 'Updated identity',
  });

  assert.equal(observedPath, '/assistants/assistant-1');
  assert.equal(observedInit?.method, 'PATCH');
  assert.deepEqual(JSON.parse(String(observedInit?.body)), {
    instructions: 'Updated identity',
  });
  assert.equal(assistant.instructions, 'Updated identity');
});

test('returns the Assistant from the GET envelope and supports older bare responses', async () => {
  const assistant = { id: 'assistant-1', delegation: { enabled: true } };
  for (const payload of [{ assistant }, assistant]) {
    const client = new AssistantsClient({ request: async () => Response.json(payload) });
    assert.deepEqual(await client.getAssistant(assistant.id), assistant);
  }
});

test('encodes assistant mutations and forwards per-request headers and cancellation', async () => {
  const signal = new AbortController().signal;
  const options = { signal, headers: { 'X-Request-Id': 'fixture' } };
  const calls: string[] = [];
  const client = new AssistantsClient({
    request: async (path, init) => {
      assert.equal(new Headers(init.headers).get('X-Request-Id'), 'fixture');
      assert.equal(init.signal, signal);
      calls.push(path);
      return Response.json(init.method === 'GET' && path === '/assistants' ? { assistants: [] } : {});
    },
  });
  await client.getAssistants(options);
  await client.getAssistant('a/b', options);
  await client.createAssistant({ name: 'A', description: '', model: 'm', instructions: 'Help' }, options);
  await client.updateAssistant('a/b', { tools: null }, options);
  await client.deleteAssistant('a/b', options);
  assert.deepEqual(calls, ['/assistants', '/assistants/a%2Fb', '/assistants', '/assistants/a%2Fb', '/assistants/a%2Fb']);
});

test('normalizes nullable wire fields to the optional fields on the public Assistant model', async () => {
  const wire = { id: 'a', tools: null, externalId: null, resolvedInstructions: 'Read this' };
  const client = new AssistantsClient({ request: async (path) =>
    Response.json(path === '/assistants' ? { assistants: [wire] } : { assistant: wire }) });
  const value = { id: 'a', resolvedInstructions: 'Read this' };
  assert.deepEqual(await client.getAssistant('a'), value);
  assert.deepEqual((await client.getAssistants()).assistants, [value]);
});
