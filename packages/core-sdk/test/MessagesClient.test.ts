import assert from 'node:assert/strict';
import test from 'node:test';
import { MessagesClient } from '../src/clients/MessagesClient.js';

test('interactive answers scope reads and conditional writes and expose revision conflicts', async () => {
  const { signal } = new AbortController();
  const options = { signal, token: 'synthetic' };
  const initial = { revision: 0, values: {} };
  const update = { revision: 0, values: { tasks: '10' } };
  const client = new MessagesClient({
    request: async (path, init, token) => {
      assert.equal(path, '/conversations/chat%201/messages/message/interactive-state/call%3A1');
      assert.equal(token, options.token);
      assert.equal(init.signal, signal);
      if (init.method === 'GET') return Response.json(initial);

      assert.equal(init.method, 'PUT');
      assert.equal(new Headers(init.headers).get('content-type'), 'application/json');
      assert.deepEqual(JSON.parse(String(init.body)), update);
      return Response.json({ error: 'Revision conflict' }, { status: 409 });
    },
  });

  const ids = ['chat 1', 'message', 'call:1'] as const;
  assert.deepEqual(await client.getInteractiveState(...ids, options), initial);
  await assert.rejects(client.putInteractiveState(...ids, update, options), { status: 409 });
  await assert.rejects(client.getInteractiveState('chat', 'message', '..'), /Invalid interactive/);
});
