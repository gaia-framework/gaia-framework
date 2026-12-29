import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fetchSession, type SessionCall, type SessionTransport } from './session-transport.ts';

const origin = 'https://login.microsoftonline.com';
const tenant = '11111111-1111-1111-1111-111111111111';
const audience = '22222222-2222-2222-2222-222222222222';
const issuer = origin + '/{tenantid}/v2.0';
const keys = origin + '/common/discovery/v2.0/keys';

// Only replace discovery in this test child. Exercise GAIA's actual tenant,
// audience, scope and session policy on the HTTP routes.
export function discovery(env: Record<string, string>, publicKey: string) {
  assert(process.send && env.HOST === '127.0.0.1');
  Object.assign(env, {
    GAIA_AUTH_AZURE_ENABLED: 'true',
    MS_ENTRA_ID_APP_CLIENT_ID: audience,
    MS_ENTRA_ID_APP_AUDIENCE: audience,
    MS_ENTRA_APP_REGISTRATION_TENANT_ID: tenant,
  });
  const normal = globalThis.fetch;
  globalThis.fetch = async (request, options) => {
    const url = new URL(request instanceof Request ? request.url : request);
    if (url.origin !== origin) return normal(request, options);
    if (url.href === origin + '/organizations/v2.0/.well-known/openid-configuration')
      return Response.json({ issuer, jwks_uri: keys });
    assert.equal(url.href, keys);
    return Response.json({ keys: [JSON.parse(publicKey)] });
  };
}

export async function entraFixture() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = JSON.stringify({
    ...(await exportJWK(publicKey)),
    kid: 'lab',
    use: 'sig',
    alg: 'RS256',
    issuer,
  });
  const oid = randomUUID();

  async function login(
    endpoint: string,
    web: string,
    call: SessionCall,
    email: string,
    transport: SessionTransport = fetchSession,
  ) {
    async function credential(tid = tenant, scp = 'api.access') {
      return new SignJWT({ tid, oid, sub: oid, preferred_username: email, name: 'QA', scp })
        .setProtectedHeader({ alg: 'RS256', kid: 'lab', typ: 'JWT' })
        .setAudience(audience)
        .setIssuer(origin + '/' + tid + '/v2.0')
        .setIssuedAt()
        .setNotBefore(Math.floor(Date.now() / 1000) - 1)
        .setExpirationTime('3m')
        .sign(privateKey);
    }
    const verify = (token: string) =>
      transport(endpoint + '/auth/verify', {
        headers: { 'x-gaia-client': 'gaia-web', origin: web, authorization: 'Bearer ' + token },
      });
    for (const token of [await credential(randomUUID()), await credential(tenant, 'other.scope')]) {
      const response = await verify(token);
      assert.ok([401, 403].includes(response.status), 'invalid Entra credential returned ' + response.status);
    }
    const { linkToken } = await call('/auth/link-tokens', { provider: 'msentra' });
    assert.ok(linkToken);
    const valid = await credential();
    await call('/auth/link/msentra/verify', { linkToken }, valid);
    const result = await verify(valid);
    assert.equal(result.status, 200, 'Entra login failed: ' + result.status);
    return result;
  }
  return { jwk, login };
}
