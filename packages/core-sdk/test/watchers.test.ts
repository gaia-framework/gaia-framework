import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WatchersClient } from '../src/clients/WatchersClient';
import type { CreateWatcherParams } from '../src/models/watchers/Watcher';

const weather: CreateWatcherParams = {
  instruction: 'Tell me once Buffalo is below 50 °F.',
  observe: { kind: 'tool', function: 'get_current_weather', arguments: { location: 'Buffalo, NY', unit: 'fahrenheit' } },
  schedule: { intervalSeconds: 300 },
  repeat: 'once',
};

test('watcher creation forwards caller authentication, cancellation and the bound tool arguments', async () => {
  const signal = new AbortController().signal;
  const client = new WatchersClient({
    async request(path, init, token) {
      assert.equal(path, '/watchers');
      assert.equal(init.method, 'POST');
      assert.equal(init.signal, signal);
      assert.equal(token, 'synthetic-token');
      assert.equal(new Headers(init.headers).get('content-type'), 'application/json');
      assert.equal(new Headers(init.headers).get('x-request-id'), '1');
      assert.deepEqual(JSON.parse(String(init.body)), weather);
      return Response.json({ watcher: { ...weather, id: 'created' } }, { status: 201 });
    },
  });

  const watcher = await client.create(weather, { token: 'synthetic-token', signal, headers: { 'x-request-id': '1' } });
  assert.equal(watcher.id, 'created');
});

test('watcher management and history use escaped ids, action routes and response envelopes', async () => {
  const calls: string[] = [];
  const client = new WatchersClient({
    async request(path, init) {
      calls.push(`${init.method} ${path}`);
      if (path === '/watchers') return Response.json({ watchers: [{ id: 'list-id' }] });
      if (path.endsWith('/checks/a%2Fb')) return Response.json({ check: { id: 'a/b' } });
      if (path.endsWith('/checks')) return Response.json({ checks: [{ id: 'history-id' }] });
      if (init.method === 'DELETE') return new Response(null, { status: 204 });

      if (init.method === 'PATCH') {
        assert.deepEqual(JSON.parse(String(init.body)), { instruction: 'Updated', comparison: null });
      }
      return Response.json({ watcher: { id: 'one/two' } });
    },
  });

  assert.equal((await client.list())[0].id, 'list-id');
  assert.equal((await client.get('one/two')).id, 'one/two');
  await client.update('one/two', { instruction: 'Updated', comparison: null });
  await client.pause('one/two');
  await client.resume('one/two');
  assert.equal((await client.listChecks('one/two'))[0].id, 'history-id');
  assert.equal((await client.getCheck('one/two', 'a/b')).id, 'a/b');
  await client.delete('one/two');

  assert.deepEqual(calls, [
    'GET /watchers', 'GET /watchers/one%2Ftwo', 'PATCH /watchers/one%2Ftwo',
    'POST /watchers/one%2Ftwo/pause', 'POST /watchers/one%2Ftwo/resume',
    'GET /watchers/one%2Ftwo/checks', 'GET /watchers/one%2Ftwo/checks/a%2Fb', 'DELETE /watchers/one%2Ftwo',
  ]);
});

test('watcher validation failures retain details and do not retry creation', async () => {
  let attempts = 0;
  const client = new WatchersClient({
    async request() {
      attempts++;
      return Response.json({ error: 'Observation requires approval' }, { status: 403 });
    },
  });

  await assert.rejects(client.create(weather), { name: 'ApiClientError', message: 'Observation requires approval', status: 403 });
  assert.equal(attempts, 1);
});
