import assert from 'node:assert/strict';
import test from 'node:test';
import { RealtimeClient } from '../src/clients/RealtimeClient.js';
import type { Transport } from '../src/transport/Transport.js';

test('creates an ephemeral session using the server POST route', async () => {
  const requests: Array<{ path: string; init: RequestInit; token?: string }> = [];
  const session = 'example-ephemeral-secret';
  const transport: Transport = {
    request: async (path, init, token) => {
      requests.push({ path, init, token });
      return Response.json(session);
    },
  };
  assert.deepEqual(
    await new RealtimeClient(transport).getEphemeralSessionToken({ token: 'example-owner-token' }),
    session,
  );
  assert.deepEqual(requests, [{ path: '/realtime/sessions', init: { method: 'POST' }, token: 'example-owner-token' }]);
});

test('preserves raw SDP by default and carries an explicit voice in the authenticated JSON exchange', async () => {
  const requests: RequestInit[] = [];
  const client = new RealtimeClient({
    request: async (path, init, token) => {
      assert.equal(path, '/realtime');
      assert.equal(token, 'owner');
      requests.push(init);
      return new Response('answer');
    },
  });
  for (const voice of [undefined, '  ', ' cedar ']) {
    assert.equal(await client.startSession('offer', { token: 'owner', voice }), 'answer');
  }
  assert.deepEqual(requests[0], { method: 'POST', headers: { 'Content-Type': 'application/sdp' }, body: 'offer' });
  assert.deepEqual(requests[1], requests[0]);
  assert.deepEqual(requests[2], {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ offer: 'offer', voice: 'cedar' }),
  });
});
