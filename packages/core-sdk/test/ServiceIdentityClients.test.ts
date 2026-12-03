import assert from 'node:assert/strict';
import test from 'node:test';
import { AdminClient } from '../src/clients/AdminClient.js';
import { ExternalIdentitiesClient } from '../src/clients/ExternalIdentitiesClient.js';
import { ApiClientError, isAssuranceChallengeDetails } from '../src/clients/AuthClient.js';
import type { Transport } from '../src/transport/index.js';

test('reads credential verification without provisioning a service', async () => {
  const preview = { requiredLevel: 'phishing_resistant', satisfied: false, maxAgeMinutes: 15 };
  const client = new AdminClient({
    request: async (path, init) => {
      assert.equal(path, '/admin/credential-verification');
      assert.equal(init.method, 'GET');
      assert.equal(init.body, undefined);
      return Response.json(preview);
    },
  } satisfies Transport);

  assert.deepEqual(await client.getCredentialVerification(), preview);
});

test('provisions a bot service through the fixed admin contract with action assurance', async () => {
  let request: { path: string; body: unknown; headers?: HeadersInit } | undefined;
  const response = {
    service: { id: 'bot-1', name: 'Discord production', type: 'service', servicePurpose: 'bot', status: 'active' },
    apiKey: {
      id: 'key-1', name: 'bot', authorizationMode: 'scoped',
      capabilities: ['bot:exchange-external-user'], secret: 'one-time',
    },
  } as const;
  const client = new AdminClient({
    request: async (path, init) => {
      request = { path, body: JSON.parse(String(init.body)), headers: init.headers };
      return Response.json(response);
    },
  } satisfies Transport);

  assert.deepEqual(await client.createBotService('Discord production', {
    passkeyVerificationToken: 'step-up-token',
  }), response);
  assert.deepEqual(request, {
    path: '/admin/bot-services',
    body: { name: 'Discord production' },
    headers: {
      'Content-Type': 'application/json',
      'x-passkey-verification-token': 'step-up-token',
    },
  });
});

test('exchanges only the external provider identity and returns the delegated session', async () => {
  let requestBody: unknown;
  const client = new ExternalIdentitiesClient({
    request: async (_path, init) => {
      requestBody = JSON.parse(String(init.body));
      return Response.json({
        linked: true, user: { id: 'user-1' }, access_token: 'delegated', token_type: 'bearer', expires_in: 900,
      });
    },
  } satisfies Transport);

  const result = await client.exchangeSession({ provider: 'discord', providerUserId: 'external-1' });

  assert.equal(result.linked, true);
  assert.deepEqual(requestBody, { provider: 'discord', providerUserId: 'external-1' });
  assert.equal('userId' in (requestBody as object), false);
});

test('preserves typed authorization failures from service identity endpoints', async () => {
  const client = new ExternalIdentitiesClient({
    request: async () => Response.json({
      error: 'A scoped bot service key is required.', code: 'forbidden', retryable: false,
    }, { status: 403 }),
  } satisfies Transport);

  await assert.rejects(
    client.exchangeSession({ provider: 'telegram', providerUserId: 'external-2' }),
    (error: unknown) => {
      assert.ok(error instanceof ApiClientError);
      assert.equal(error.status, 403);
      assert.equal(error.code, 'forbidden');
      return true;
    },
  );
});

test('preserves typed Admin credential assurance challenges', async () => {
  const client = new AdminClient({
    request: async () => Response.json({
      error: 'Additional verification is required.',
      code: 'assurance_required',
      details: {
        action: 'admin_credential_management',
        requiredLevel: 'elevated',
        currentLevel: 'baseline',
        reason: 'auth_too_old',
        maxAgeMinutes: 15,
      },
    }, { status: 403 }),
  } satisfies Transport);

  await assert.rejects(client.createBotService('Production bots'), (error: unknown) => {
    assert.ok(error instanceof ApiClientError);
    assert.equal(error.code, 'assurance_required');
    assert.equal(isAssuranceChallengeDetails(error.details), true);
    return true;
  });
});

test('accepts legacy plain-text success bodies for void Admin mutations', async () => {
  const requests: Array<{ path: string; method: string | undefined }> = [];
  const client = new AdminClient({
    request: async (path, init) => {
      requests.push({ path, method: init.method });
      return new Response('Operation completed successfully', { status: 200 });
    },
  } satisfies Transport);

  await client.createUser({
    name: 'Automation',
    provider: 'service',
    role: 'user',
    type: 'service',
    servicePurpose: 'general',
  });
  await client.setUserRole('user-1', 'admin');
  await client.addAllowedUser('operator@example.com');
  await client.removeAllowedUser('operator@example.com');

  assert.deepEqual(requests, [
    { path: '/admin/users', method: 'POST' },
    { path: '/admin/users/user-1', method: 'PUT' },
    { path: '/admin/allowed-users', method: 'POST' },
    { path: '/admin/allowed-users/operator%40example.com', method: 'DELETE' },
  ]);
});
