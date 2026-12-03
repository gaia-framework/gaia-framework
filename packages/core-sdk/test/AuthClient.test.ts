import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiClientError, AuthClient, createApiClientError } from '../src/clients/AuthClient.js';

test('classifies non-JSON gateway responses as retryable backend outages', async () => {
  const error = await createApiClientError(
    new Response('<html>Bad Gateway</html>', {
      status: 502,
      headers: { 'Content-Type': 'text/html' },
    }),
    'Backend authentication failed',
  );

  assert.ok(error instanceof ApiClientError);
  assert.equal(error.status, 502);
  assert.equal(error.code, 'backend_unavailable');
  assert.equal(error.retryable, true);
  assert.equal(error.message, 'The backend service is temporarily unavailable. Please try again.');
});

test('preserves structured authentication failures from GAIA', async () => {
  const error = await createApiClientError(Response.json({
    error: 'The Microsoft credential was rejected.',
    code: 'invalid_identity_token',
    retryable: false,
  }, { status: 401 }), 'Backend authentication failed');

  assert.equal(error.status, 401);
  assert.equal(error.code, 'invalid_identity_token');
  assert.equal(error.retryable, false);
  assert.equal(error.message, 'The Microsoft credential was rejected.');
});

test('passes through Microsoft link results from both current and older servers', async () => {
  for (const outcome of [undefined, 'linked', 'already_linked'] as const) {
    const client = new AuthClient({ request: async () => Response.json({ linked: true, provider: 'msentra', outcome }) });
    const result = await client.completeMsalLink('access-token', 'link-token');
    assert.equal(result.linked, true);
    assert.equal(result.outcome, outcome);
  }
});

test('preserves Microsoft identity-link conflicts from GAIA', async () => {
  const client = new AuthClient({
    request: async () => Response.json({
      error: 'This Microsoft account is linked to another GAIA account.',
      code: 'identity_link_conflict',
    }, { status: 409 }),
  });

  await assert.rejects(
    client.completeMsalLink('microsoft-access-token', 'link-token'),
    (error: unknown) => error instanceof ApiClientError
      && error.status === 409
      && error.code === 'identity_link_conflict'
      && error.message === 'This Microsoft account is linked to another GAIA account.',
  );
});

test('email login and CLI operation creation use the backend request fields', async () => {
  const bodies: unknown[] = [];
  const client = new AuthClient({ request: async (_path, init) => {
    bodies.push(JSON.parse(String(init.body)));
    return Response.json({});
  } });
  await client.loginWithCredentials('user@example.test', 'test-password');
  const operation = {
    action: 'account_email_change', redirect_uri: 'http://127.0.0.1:48000/callback',
    code_challenge: 'challenge', code_challenge_method: 'S256', state: 'example-state',
  } as const;
  await client.startCliOperationAuthorization({ ...operation, client_id: 'gaia-admin-cli' });
  assert.deepEqual(bodies, [{ email: 'user@example.test', password: 'test-password' }, operation]);
});
