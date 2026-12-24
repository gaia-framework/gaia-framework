import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CodeClient } from '../src/CodeClient.ts';

test('Code is unavailable on older installations, access denial and unsupported versions', async () => {
  for (const status of [403, 404, 401, 200]) {
    const api = new CodeClient({
      request: async () => Response.json({ enabled: true, version: 2, targets: [] }, { status }),
    });
    assert.equal(await api.capabilities(), null);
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
