import assert from 'node:assert/strict';
import test from 'node:test';
import { AdminClient } from '../src/clients/AdminClient.js';
import { AuthClient } from '../src/clients/AuthClient.js';
import { UsersClient } from '../src/clients/UsersClient.js';
import type { Transport } from '../src/transport/index.js';

test('account DELETE requests use encoded paths and verification headers without a body', async () => {
  const requests: Array<{ path: string; init: RequestInit }> = [];
  const transport: Transport = {
    request: async (path, init) => {
      requests.push({ path, init });
      return new Response(null, { status: 204 });
    },
  };

  await new AdminClient(transport).removeAllowedUser('alex+test@example.test', { passkeyVerificationToken: 'proof' });
  await new AuthClient(transport).disableTotp(undefined, 'proof');
  await new UsersClient(transport).unlinkIdentity('identity/with space', undefined, 'proof');

  assert.deepEqual(requests.map(({ path }) => path), [
    '/admin/allowed-users/alex%2Btest%40example.test',
    '/auth/totp',
    '/users/me/identities/identity%2Fwith%20space',
  ]);
  for (const { init } of requests) {
    assert.equal(init.method, 'DELETE');
    assert.equal(init.body, undefined);
    const headers = new Headers(init.headers);
    assert.equal(headers.get('x-passkey-verification-token'), 'proof');
    assert.equal(headers.has('content-type'), false);
  }
});

test('bodyless account DELETE requests omit an absent verification token', async () => {
  const transport: Transport = {
    request: async (_path, init) => {
      assert.equal(init.body, undefined);
      assert.equal(new Headers(init.headers).has('x-passkey-verification-token'), false);
      return new Response(null, { status: 204 });
    },
  };
  await new AuthClient(transport).disableTotp();
  await new UsersClient(transport).unlinkIdentity('identity');
});

test('recovery approval and TOTP enrollment start send a bodyless POST', async () => {
  const requests: Array<{ path: string; init: RequestInit }> = [];
  const transport: Transport = {
    request: async (path, init) => {
      requests.push({ path, init });
      return Response.json({});
    },
  };
  await new AdminClient(transport).approveRecoveryRequest('request', { passkeyVerificationToken: 'proof' });
  await new AuthClient(transport).startTotpEnrollment();

  assert.deepEqual(requests.map(({ path }) => path), [
    '/admin/recovery/access-requests/request/approve',
    '/auth/totp/enrollment/start',
  ]);
  for (const { init } of requests) {
    assert.equal(init.method, 'POST');
    assert.equal(init.body, undefined);
    assert.equal(new Headers(init.headers).has('content-type'), false);
  }
  assert.equal(new Headers(requests[0].init.headers).get('x-passkey-verification-token'), 'proof');
});
