import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoriesClient } from '../src/clients/MemoriesClient';

test('memory management preserves request identity, destination and cancellation', async () => {
  const controller = new AbortController();
  const calls: { path: string; method: string; body: unknown }[] = [];
  const client = new MemoriesClient({
    request: async (path: string, init: RequestInit, token?: string) => {
      assert.equal(token, 'owner');
      assert.equal(init.signal, controller.signal);
      calls.push({ path, method: init.method!, body: init.body ? JSON.parse(String(init.body)) : undefined });
      return init.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({});
    },
  } as any);
  const options = { token: 'owner', signal: controller.signal };
  await client.setLearning(true, options);
  await client.organize(null, options);
  await client.listLearned({ kind: 'prospective', query: 'x & y', limit: 2, cursor: 'one/two' }, options);
  await client.manageLearned('a/b', { state: 'completed' }, options);
  await client.forgetLearned('a/b', options);
  assert.deepEqual(
    calls.map((c) => [c.method, c.path]),
    [
      ['PUT', '/memories/learning'],
      ['POST', '/memories/organize'],
      ['GET', '/memories/learned?limit=2&cursor=one%2Ftwo&kind=prospective&query=x+%26+y'],
      ['PATCH', '/memories/learned/a%2Fb'],
      ['DELETE', '/memories/learned/a%2Fb'],
    ],
  );
  assert.deepEqual(calls[1].body, { projectId: null });
  assert.deepEqual(calls[3].body, { state: 'completed' });
});
