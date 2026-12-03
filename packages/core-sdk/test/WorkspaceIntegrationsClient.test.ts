import assert from 'node:assert/strict';
import test from 'node:test';
import { IntegrationsClient } from '../src/clients/IntegrationsClient.js';
import { ApiClientError } from '../src/clients/AuthClient.js';

test('Microsoft consent, callback verification and account operations stay on Microsoft routes', async () => {
  const calls: { path: string; method?: string; body?: unknown }[] = [];
  const account = { provider: 'microsoft', providerAccountId: 'tenant:account /?' };
  const responses = [
    { accounts: [account], defaults: { calendar: account.providerAccountId } },
    { txnId: 'txn', url: 'https://login.microsoftonline.com/authorize' },
    { txnId: 'txn', provider: 'microsoft', status: 'connected', providerAccountId: account.providerAccountId },
    { account }, {}, {},
  ];
  const client = new IntegrationsClient({
    async request(path, init) {
      calls.push({ path, method: init.method, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });

      return Response.json(responses.shift());
    },
  });

  assert.equal((await client.listMicrosoftAccounts()).accounts[0].provider, 'microsoft');
  await client.startMicrosoftConnection({ capabilities: ['calendar.read', 'calendar.write'], redirectUri: 'https://gaia.example/#settings/integrations' });

  assert.equal((await client.getMicrosoftTransaction('txn /?')).provider, 'microsoft');
  await client.setMicrosoftCapabilities(account.providerAccountId, ['calendar.read']);
  await client.setMicrosoftDefault('calendar', account.providerAccountId);
  await client.disconnectMicrosoftAccount(account.providerAccountId);

  assert.deepEqual(calls.map(call => call.path), [
    '/integrations/microsoft/accounts', '/integrations/microsoft/oauth/start',
    '/integrations/microsoft/oauth/transactions/txn%20%2F%3F',
    '/integrations/microsoft/accounts/tenant%3Aaccount%20%2F%3F',
    '/integrations/microsoft/defaults/calendar',
    '/integrations/microsoft/accounts/tenant%3Aaccount%20%2F%3F',
  ]);
  assert.deepEqual(calls[3].body, { enabledCapabilities: ['calendar.read'] });
});

test('calendar discovery preserves provider, account and opaque continuation identity', async () => {
  const paths: string[] = [];
  const client = new IntegrationsClient({
    async request(path) {
      paths.push(path);

      return Response.json({ calendars: [], preferredCalendarId: 'calendar', nextPageToken: 'opaque' });
    },
  });

  assert.equal((await client.listIntegrationCalendars('google', 'same/account', 'page +/?')).preferredCalendarId,
    'calendar'
  );
  await client.setPreferredIntegrationCalendar('microsoft', 'same/account', 'calendar /?');

  assert.deepEqual(paths, [
    '/integrations/google/accounts/same%2Faccount/calendars?pageToken=page+%2B%2F%3F',
    '/integrations/microsoft/accounts/same%2Faccount/default-calendar',
  ]);
});

test('Microsoft downloads preserve authenticated transport, bytes, cancellation and errors without retry', async () => {
  const controller = new AbortController();
  let calls = 0;
  const client = new IntegrationsClient({
    async request(path, init, token) {
      calls++;

      assert.equal(path, '/integrations/microsoft/downloads/file%20%2F%3F');
      assert.equal(init.signal, controller.signal);
      assert.equal(token, 'owner');

      return calls === 1 ? new Response(new Uint8Array([0, 1, 255]))
        : Response.json({ error: 'Expired', code: 'microsoft_download_not_found' }, { status: 404 });
    },
  });

  const options = { signal: controller.signal, token: 'owner' };

  assert.deepEqual(
    new Uint8Array(await (await client.downloadMicrosoftFile('file /?', options)).arrayBuffer()),
    new Uint8Array([0, 1, 255])
  );
  await assert.rejects(client.downloadMicrosoftFile('file /?', options), (error: unknown) => {
    assert.ok(error instanceof ApiClientError);
    assert.equal(error.code, 'microsoft_download_not_found');

    return true;
  });

  assert.equal(calls, 2);
});

test('all MCP management operations use the signed-in transport and preserve the wire contract', async () => {
  const serverId = 'tasks /?';
  const endpoint = { label: 'Docs', url: 'https://docs.example/mcp', tools: ['search'] };
  const callback = { state: 'mcp-9b2222a7-0d7e-45fc-bbed-e33b9c0f8336', code: 'one-time', issuer: 'https://tasks.example' };
  const prefix = '/integrations/mcp';
  const requests = [
    { method: 'GET', path: '/endpoints', response: { mode: 'approved-origins', origins: ['https://docs.example'], servers: [{ ...endpoint, id: 'doc' }] } },
    { method: 'POST', path: '/endpoints', body: { ...endpoint, token: 'fixture' }, response: { id: 'doc' } },
    { method: 'DELETE', path: '/endpoints/tasks%20%2F%3F', response: { connected: false } },
    { method: 'GET', path: '/servers', response: { servers: [{ id: 'tasks', connected: false }] } },
    { method: 'POST', path: '/servers/tasks%20%2F%3F/connect', response: { state: callback.state, authorizationUrl: 'https://tasks.example/authorize' } },
    { method: 'POST', path: '/servers/tasks%20%2F%3F/complete', body: callback, response: { connected: true } },
    { method: 'DELETE', path: '/servers/tasks%20%2F%3F', response: { connected: false } },
  ];
  let count = 0;
  const client = new IntegrationsClient({ async request(path, init) {
    const expected = requests[count++];
    assert.equal(path, prefix + expected.path);
    assert.equal(init.method, expected.method);
    assert.deepEqual(init.body && JSON.parse(String(init.body)), expected.body);
    if (expected.body) assert.equal(new Headers(init.headers).get('Content-Type'), 'application/json');
    return Response.json(expected.response);
  } });
  assert.deepEqual(await client.listMcpEndpoints(), requests[0].response);
  assert.deepEqual(await client.saveMcpEndpoint({ ...endpoint, token: 'fixture' }), requests[1].response);
  assert.deepEqual(await client.removeMcpEndpoint(serverId), requests[2].response);
  assert.deepEqual(await client.listPersonalMcpServers(), requests[3].response);
  assert.deepEqual(await client.startPersonalMcpConnection(serverId), requests[4].response);
  assert.deepEqual(await client.completePersonalMcpConnection(serverId, callback), requests[5].response);
  assert.deepEqual(await client.disconnectPersonalMcpServer(serverId), requests[6].response);
  assert.equal(count, requests.length);
});

test('MCP callback errors retain the HTTP status and the message from GAIA', async () => {
  const client = new IntegrationsClient({ async request() {
    return Response.json({ error: 'Invalid MCP authorization response.' }, { status: 400 });
  } });
  await assert.rejects(client.completePersonalMcpConnection('tasks', { state: 'expired', code: 'code', issuer: 'https://tasks.example' }),
    (error: unknown) => error instanceof ApiClientError && error.status === 400 && error.message === 'Invalid MCP authorization response.');
});
