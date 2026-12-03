import assert from 'node:assert/strict';
import test from 'node:test';
import { IntegrationsClient } from '../src/clients/IntegrationsClient.js';
import { ApiClientError } from '../src/clients/AuthClient.js';

test('Google integration routes preserve consent, canonical status, account changes, and independent defaults', async () => {
  const requests: { path: string; method?: string; body?: unknown }[] = [];
  const accounts = {
    accounts: [{
      providerAccountId: 'account /?',
      revocationPending: true,
      enabledCapabilities: [],
      grantedCapabilities: ['gmail.read']
    }],
    defaults: { drive: 'other' },
  };
  const responses = [
    accounts,
    { txnId: 'txn', url: 'https://accounts.google.com/authorize' },
    { txnId: 'txn', provider: 'google', status: 'pending' },
    { account: { providerAccountId: 'account /?', enabledCapabilities: ['drive.read'] } },
    { success: true }, { success: true }, { success: true },
  ];
  const client = new IntegrationsClient({
    async request(path, init) {
      requests.push({ path, method: init.method, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });

      if (init.body) assert.equal(new Headers(init.headers).get('Content-Type'), 'application/json');

      return Response.json(responses.shift());
    },
  });

  assert.deepEqual(await client.listGoogleAccounts(), accounts);

  const input = {
    capabilities: ['gmail.read'] as const,
    providerAccountId: 'account /?',
    redirectUri: 'https://gaia.example/#settings/integrations'
  };

  await client.startGoogleConnection({ ...input, capabilities: [...input.capabilities] });

  assert.equal((await client.getGoogleTransaction('txn /?')).status, 'pending');
  assert.deepEqual((await client.setGoogleCapabilities('account /?', ['drive.read'])).enabledCapabilities, ['drive.read']);
  await client.setGoogleDefault('gmail', 'account /?');
  await client.setGoogleDefault('drive', 'other');
  await client.disconnectGoogleAccount('account /?');

  assert.deepEqual(requests, [
    { path: '/integrations/google/accounts', method: 'GET' },
    { path: '/integrations/google/oauth/start', method: 'POST', body: input },
    { path: '/integrations/google/oauth/transactions/txn%20%2F%3F', method: 'GET' },
    {
      path: '/integrations/google/accounts/account%20%2F%3F',
      method: 'PATCH',
      body: { enabledCapabilities: ['drive.read'] }
    },
    { path: '/integrations/google/defaults/gmail', method: 'PUT', body: { providerAccountId: 'account /?' } },
    { path: '/integrations/google/defaults/drive', method: 'PUT', body: { providerAccountId: 'other' } },
    { path: '/integrations/google/accounts/account%20%2F%3F', method: 'DELETE' },
  ]);
});

test('Google operation errors retain API codes and do not retry uncertain disconnects', async () => {
  let requests = 0;
  const client = new IntegrationsClient({
    async request() {
      requests++;

      return Response.json({ error: 'Revocation is pending', code: 'google_revocation_pending', retryable: true }, { status: 503 });
    },
  });

  await assert.rejects(client.disconnectGoogleAccount('one'), (error: unknown) => {
    assert.ok(error instanceof ApiClientError);
    assert.equal(error.status, 503);
    assert.equal(error.code, 'google_revocation_pending');
    assert.equal(error.retryable, true);

    return true;
  });

  assert.equal(requests, 1);
});

test('Google downloads use authenticated transport and preserve bytes and cancellation', async () => {
  const controller = new AbortController();
  const bytes = new Uint8Array([0, 255, 1, 128]);
  const client = new IntegrationsClient({
    async request(path, init, token) {
      assert.equal(path, '/integrations/google/downloads/private%20%2F%3F');
      assert.equal(init.method, 'GET');
      assert.equal(init.signal, controller.signal);
      assert.equal(token, 'owner-token');

      return new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } });
    },
  });

  const response = await client.downloadGoogleFile('private /?', { signal: controller.signal, token: 'owner-token' });

  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
});

test('Google downloads retain expired or foreign-owner denial without retrying', async () => {
  let requests = 0;
  const client = new IntegrationsClient({
    async request() {
      requests++;

      return Response.json({ error: 'Download unavailable', code: 'google_download_not_found' }, { status: 404 });
    },
  });

  await assert.rejects(client.downloadGoogleFile('expired'), (error: unknown) => {
    assert.ok(error instanceof ApiClientError);
    assert.equal(error.status, 404);
    assert.equal(error.code, 'google_download_not_found');

    return true;
  });

  assert.equal(requests, 1);
});
