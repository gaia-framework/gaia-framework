import assert from 'node:assert/strict';
import test from 'node:test';
import { BrowserTransport, GaiaFrameworkClient } from '../dist/index.js';
import { NoopBroadcastChannel, requestUrl } from './browser-fixtures.js';

test('composed Run admission replaces caller authorization with one selected bearer token', async t => {
  const originalFetch = globalThis.fetch;
  const requests: Headers[] = [];

  globalThis.fetch = async (_input, init) => {
    requests.push(new Headers(init?.headers));
    return Response.json({ runId: 'run', status: 'queued' });
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const client = new GaiaFrameworkClient({
    endpoint: 'https://api.example.test/v1',
    auth: { credential: { token: 'configured' } },
  });
  const request = { conversationId: 'conversation', content: [{ type: 'text' as const, text: 'Inspect' }] };

  await client.runs.createRun(request, { headers: { Authorization: 'Bearer stale' }, token: 'per-request' });
  await client.runs.createRun(request, { headers: { authorization: 'Bearer stale' } });

  assert.equal(requests[0].get('Authorization'), 'Bearer per-request');
  assert.equal(requests[1].get('Authorization'), 'Bearer configured');
  assert(requests.every(headers => !headers.has('X-GAIA-Capabilities')));
});

test('browser transport preserves every HeadersInit form and replaces mixed-case API keys', async t => {
  const originalFetch = globalThis.fetch;
  const requests: Headers[] = [];

  globalThis.fetch = async (_input, init) => {
    requests.push(new Headers(init?.headers));
    return new Response(null, { status: 200 });
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const transport = new BrowserTransport({
    endpoint: 'https://api.example.test/v1',
    auth: { credential: { apiKey: 'configured-key' } },
  });
  const forms: HeadersInit[] = [
    { 'X-API-Key': 'stale', 'X-Custom': 'retained' },
    new Headers({ 'X-API-Key': 'stale', 'X-Custom': 'retained' }),
    [['X-API-Key', 'stale'], ['X-Custom', 'retained']],
  ];

  for (const headers of forms)
    await transport.request('/resource', { method: 'GET', headers });

  assert(requests.every(headers => headers.get('X-API-Key') === 'configured-key'));
  assert(requests.every(headers => headers.get('X-Custom') === 'retained'));
});

test('cookie mutation replaces case-variant CSRF and client headers with the current session values', async t => {
  const originalFetch = globalThis.fetch;
  const originalBroadcastChannel = globalThis.BroadcastChannel;
  globalThis.BroadcastChannel = NoopBroadcastChannel;
  let sent = new Headers();

  globalThis.fetch = async (input, init) => {
    if (requestUrl(input).pathname.endsWith('/auth/session'))
      return Response.json({ csrfToken: 'current-csrf', expiresIn: 900 });

    sent = new Headers(init?.headers);
    assert.equal(init?.credentials, 'include');
    return new Response(null, { status: 200 });
  };
  const transport = new BrowserTransport({
    endpoint: 'https://api.example.test/v1',
    auth: { session: { mode: 'cookies', clientId: 'gaia-web' } },
  });
  t.after(() => {
    transport.clearAuth();
    globalThis.fetch = originalFetch;
    globalThis.BroadcastChannel = originalBroadcastChannel;
  });

  await transport.request('/resource', {
    method: 'POST',
    body: '{}',
    headers: { 'x-gaia-csrf': 'stale-csrf', 'x-gaia-client': 'stale-client' },
  });

  assert.equal(sent.get('X-GAIA-CSRF'), 'current-csrf');
  assert.equal(sent.get('X-GAIA-Client'), 'gaia-web');
});
