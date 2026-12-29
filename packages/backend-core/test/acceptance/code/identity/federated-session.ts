// Isolated acceptance host only. Substitute the discovery key, never the verifier,
// GAIA account linking, session cookies or Code authorization.
import { exportSPKI, generateKeyPair, SignJWT } from 'jose';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fetchSession, type SessionCall, type SessionTransport } from './session-transport.ts';

export const audience = '123456-code-lab.apps.googleusercontent.com';

export async function fixture() {
  const pair = await generateKeyPair('RS256');
  const subject = randomUUID();
  const pem = await exportSPKI(pair.publicKey);

  async function sign(payload: { email: string; nonce: string }, overrides: { nonce?: string } = {}) {
    return new SignJWT({
      sub: subject,
      email: payload.email,
      email_verified: true,
      hd: 'example.test',
      nonce: payload.nonce,
      ...overrides,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'qa' })
      .setIssuer('https://accounts.google.com')
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime('2m')
      .sign(pair.privateKey);
  }

  async function login(
    endpoint: string,
    web: string,
    call: SessionCall,
    email: string,
    transport: SessionTransport = fetchSession,
  ) {
    const { linkToken } = await call('/auth/link-tokens', { provider: 'google' });
    assert.ok(linkToken);
    const link = { purpose: 'identity_link', authorizationToken: linkToken };
    const challenge = await call('/auth/google/challenges', link);
    assert.ok(challenge.nonce && challenge.challengeToken);
    const { linked } = await call('/auth/google/complete', {
      ...link,
      nonce: challenge.nonce,
      challengeToken: challenge.challengeToken,
      credential: await sign({ email, nonce: challenge.nonce }),
    });
    assert.ok(linked);
    const purpose = 'login';
    const headers = { 'content-type': 'application/json', 'x-gaia-client': 'gaia-web', origin: web };
    const post = (resource: string, data: unknown) =>
      transport(endpoint + '/auth/google/' + resource, {
        method: 'POST',
        headers,
        body: JSON.stringify(data),
      });
    const start = await post('challenges', { purpose });
    assert.equal(start.status, 201);
    const { challengeToken, nonce } = await start.json();
    assert.ok(nonce && challengeToken);
    const complete = (credential: string) => post('complete', { purpose, challengeToken, nonce, credential });
    const bad = await complete(await sign({ email, nonce }, { nonce: randomUUID() }));
    assert.ok([400, 401, 403].includes(bad.status), 'mismatched nonce must fail: ' + bad.status);
    const credential = await sign({ email, nonce });
    const result = await complete(credential);
    assert.equal(result.status, 200, 'federated login failed: ' + result.status);
    const replay = await complete(credential);
    assert.ok([400, 401, 403, 409].includes(replay.status), 'challenge replay must fail: ' + replay.status);
    return result;
  }
  return { pem, login };
}
