import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { ApiClientError } from '../src/clients/AuthClient.js';
import { ExternalIdentitiesClient } from '../src/clients/ExternalIdentitiesClient.js';

const operations = [
  ['createClaimToken', '/auth/external-link-tokens', { claimUrl: 'https://gaia.example/link' }],
  ['createUnlinkToken', '/auth/external-unlink-tokens', { unlinkUrl: 'https://gaia.example/unlink' }],
  ['exchangeSession', '/auth/external-session-exchanges', { linked: false }],
] as const;

const identity = { provider: 'slack', providerUserId: 'external-user' } as const;

for (const [operation, path, result] of operations) {
  test(`${operation} keeps existing calls compatible and forwards optional request settings`, async () => {
    const controller = new AbortController();
    let requests = 0;
    const client = new ExternalIdentitiesClient({
      async request(actualPath, init, token) {
        requests++;

        assert.equal(actualPath, path);
        assert.equal(init.method, 'POST');
        assert.deepEqual(JSON.parse(String(init.body)), identity);
        assert.equal(new Headers(init.headers).get('Content-Type'), 'application/json');
        assert.equal(init.signal, requests === 1 ? undefined : controller.signal);
        assert.equal(token, requests === 1 ? undefined : 'delegated-token');
        assert.equal(new Headers(init.headers).get('X-GAIA-CSRF'), requests === 1 ? null : 'csrf-value');

        return Response.json(result);
      },
    });

    assert.deepEqual(await client[operation](identity), result);
    assert.deepEqual(await client[operation](identity, {
      token: 'delegated-token',
      headers: { 'X-GAIA-CSRF': 'csrf-value' },
      signal: controller.signal,
    }), result);
  });

  for (const status of [400, 503]) {
    test(`${operation} preserves a completed ${status} API error without cancellation`, async () => {
      const controller = new AbortController();
      const client = new ExternalIdentitiesClient({
        async request() {
          return Response.json({
            error: 'Fixture identity request failed',
            code: 'fixture_identity_error',
            retryable: status === 503,
          }, { status });
        },
      });

      await assert.rejects(client[operation](identity, { signal: controller.signal }), (error: unknown) => {
        assert.ok(error instanceof ApiClientError);
        assert.equal(error.status, status);
        assert.equal(error.message, 'Fixture identity request failed');
        assert.equal(error.code, 'fixture_identity_error');
        assert.equal(error.retryable, status === 503);

        return true;
      });
    });
  }

  for (const status of [undefined, 200, 400, 503]) {
    const stall = status === undefined ? 'headers' : `${status} body`;

    test(`${operation} cancels stalled ${stall} through fetch without replaying the request`, { timeout: 5_000 }, async t => {
      let requests = 0;
      const controller = new AbortController();
      let resolveClosed!: () => void;
      const closed = new Promise<void>(resolve => {
        resolveClosed = resolve;
      });
      const server = createServer((request, response) => {
        requests++;
        request.resume();
        response.on('close', () => resolveClosed());

        if (status !== undefined) {
          response.writeHead(status, { 'Content-Type': 'application/json' });
          response.write('{');
        } else {
          setImmediate(() => controller.abort());
        }
      });

      t.after(() => {
        server.closeAllConnections();
        server.close();
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');

      const address = server.address();

      assert.ok(address && typeof address !== 'string');

      const client = new ExternalIdentitiesClient({
        async request(requestPath, init) {
          const response = await fetch(`http://127.0.0.1:${address.port}${requestPath}`, init);

          assert.equal(response.status, status);
          setImmediate(() => controller.abort());

          return response;
        },
      });

      await assert.rejects(client[operation](identity, { signal: controller.signal }), { name: 'AbortError' });
      await closed;

      assert.equal(requests, 1);
    });
  }
}
