import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import sinon from 'sinon';
import { loginSubagentDeploymentClient } from '../../../acceptance/deployment/SubagentDeploymentClient.ts';

describe('Deployment acceptance browser-session continuity', () => {
  let server: Server;
  let base: string;
  let rotations: number;
  let unauthorized: number;
  let lifetime: number;
  let successiveRotations: boolean;
  let rejectRefresh: boolean;
  const sessionId = randomUUID();

  beforeEach(async () => {
    rotations = 0;
    unauthorized = 0;
    lifetime = 900;
    successiveRotations = false;
    rejectRefresh = false;
    server = createServer((request, response) => {
      if (request.url === '/api/v1/auth/login') {
        response.setHeader('Set-Cookie', ['access=initial; Path=/', 'refresh=initial; Path=/']);
        response.end(JSON.stringify({ csrfToken: 'csrf-initial', expiresIn: lifetime }));
      } else if (request.url === '/api/v1/auth/session/refresh') {
        assert(request.headers.cookie?.includes('refresh='));
        assert(request.headers['x-gaia-csrf']);

        if (rejectRefresh) {
          response.statusCode = 401;
          response.end('{}');

          return;
        }

        if (successiveRotations) {
          const prior = rotations === 0 ? 'initial' : `rotated-${rotations}`;

          assert(request.headers.cookie?.includes(`refresh=${prior}`));
          assert.equal(request.headers['x-gaia-csrf'], `csrf-${prior}`);
        }

        rotations++;
        setTimeout(() => {
          const token = successiveRotations ? `rotated-${rotations}` : 'rotated';

          response.setHeader('Set-Cookie', [`access=${token}; Path=/`, `refresh=${token}; Path=/`]);
          response.end(JSON.stringify({ csrfToken: `csrf-${token}`, expiresIn: lifetime }));
        }, 20);
      } else {
        if (successiveRotations) {
          const token = rotations === 0 ? 'initial' : `rotated-${rotations}`;

          assert(request.headers.cookie?.includes(`access=${token}`));
          assert(request.headers.cookie?.includes(`refresh=${token}`));
          assert.equal(request.headers['x-gaia-csrf'], `csrf-${token}`);
          response.end(JSON.stringify({ authenticated: true, sessionId }));

          return;
        }

        if (!request.headers.cookie?.includes('access=rotated')) {
          unauthorized++;
          response.statusCode = 401;
          response.end('{}');

          return;
        }

        assert(request.headers.cookie.includes('refresh=rotated'));
        assert.equal(request.headers['x-gaia-csrf'], 'csrf-rotated');
        response.end(JSON.stringify({ authenticated: true }));
      }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();

    assert(address && typeof address === 'object');
    base = `http://127.0.0.1:${address.port}`;
  });
  afterEach(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });

  it('singleflights concurrent 401 rotation and retries with both new cookies and CSRF', async () => {
    const client = await loginSubagentDeploymentClient(base, { id: randomUUID(), email: 'owned@example.test', password: 'synthetic' });
    const replies = await Promise.all([client.request('/runs/one'), client.request('/runs/two')]);

    assert(replies.every(reply => reply.status === 200 && reply.value.authenticated));
    assert.equal(rotations, 1);
    assert.equal(client.refreshCount(), 1);
    assert.equal(unauthorized, 2);
  });

  it('refreshes the normal session proactively across the access-token lifetime', async () => {
    lifetime = 120;
    const client = await loginSubagentDeploymentClient(base, { id: randomUUID(), email: 'owned@example.test', password: 'synthetic' });
    const clock = sinon.useFakeTimers({ now: Date.now() + 61_000, toFake: ['Date'] });

    try {
      assert.equal((await client.request('/runs/after-expiry-window')).status, 200);
      assert.equal(rotations, 1);
      assert.equal(unauthorized, 0);
    } finally {
      clock.restore();
    }
  });

  it('renews the same browser session across two access-token expiries with each rotated cookie and CSRF', async () => {
    successiveRotations = true;
    const client = await loginSubagentDeploymentClient(base, { id: randomUUID(), email: 'owned@example.test', password: 'synthetic' });
    const clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });

    try {
      for (let rotation = 1; rotation <= 2; rotation++) {
        clock.tick(901_000);
        const reply = await client.request(`/runs/normal-expiry-${rotation}`);

        assert.equal(reply.status, 200);
        assert.equal(reply.value.sessionId, sessionId);
        assert.equal(rotations, rotation);
        assert.equal(client.refreshCount(), rotation);
      }

      assert.equal(unauthorized, 0);
    } finally {
      clock.restore();
    }
  });

  it('fails closed when normal refresh is rejected instead of retrying the protected request indefinitely', async () => {
    rejectRefresh = true;
    const client = await loginSubagentDeploymentClient(base, { id: randomUUID(), email: 'owned@example.test', password: 'synthetic' });

    await assert.rejects(client.request('/runs/rejected-renewal'), /Normal browser refresh rotation must succeed/);
    assert.equal(unauthorized, 1);
    assert.equal(rotations, 0);
    assert.equal(client.refreshCount(), 0);
  });
});
