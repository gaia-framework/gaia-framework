import 'reflect-metadata';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import sinon from 'sinon';
import type { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../../src/core/domain/ports/services/LoggerService.js';
import type { AuthorizationSessionService } from '../../../../src/modules/auth/application/services/sessions/AuthorizationSessionService.js';
import { BrowserSessionCookieService } from '../../../../src/modules/auth/infrastructure/api/v1/services/BrowserSessionCookieService.js';
import { TokenServiceImpl } from '../../../../src/modules/auth/infrastructure/services/TokenServiceImpl.js';
import { createAcceptanceBrowserSession } from '../../../acceptance/support/AcceptanceBrowserSession.ts';

const credentials = { email: 'owner@example.test', password: 'test-only-password' };
const base = 'http://127.0.0.1:12345';

function authenticationResponse(version: number, expiresIn: unknown = 900): Response {
  const headers = new Headers();

  headers.append('set-cookie', `gaia_access=access-${version}; Path=/; HttpOnly`);
  headers.append('set-cookie', `gaia_refresh=refresh-${version}; Path=/; HttpOnly`);

  return Response.json({ csrfToken: `csrf-${version}`, expiresIn }, { headers });
}

function unauthorized(middleware = true): Response {
  return Response.json({ error: 'Unauthorized' }, {
    status: 401,
    headers: middleware ? { 'www-authenticate': 'Bearer realm="gaia-api", error="invalid_token"' } : {}
  });
}

function scriptedFetch(responses: (Response | Error)[]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const send: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    const response = responses.shift();

    assert(response, 'Unexpected HTTP request');

    if (response instanceof Error) throw response;

    return response;
  };

  return { calls, send };
}

describe('Acceptance browser session', () => {
  afterEach(() => sinon.restore());

  it('rotates cookies and CSRF before replaying a middleware-rejected write once', async () => {
    const { calls, send } = scriptedFetch([authenticationResponse(1), unauthorized(),
    authenticationResponse(2), Response.json({ id: 'created' })]);
    let refreshes = 0;
    const request = await createAcceptanceBrowserSession(base, credentials,
      {
        fetch: send, onRefresh: () => {
          refreshes++;
        }
      });

    assert.deepEqual(await request('/conversations', { title: 'once' }), { id: 'created' });
    assert.deepEqual(calls.map(call => call.url), [
      `${base}/api/v1/auth/login`, `${base}/api/v1/conversations`,
      `${base}/api/v1/auth/session/refresh`, `${base}/api/v1/conversations`,
    ]);
    const refreshHeaders = new Headers(calls[2].init?.headers);

    assert.equal(refreshHeaders.get('cookie'), 'gaia_access=access-1; gaia_refresh=refresh-1');
    assert.equal(refreshHeaders.get('x-gaia-csrf'), 'csrf-1');
    const retryHeaders = new Headers(calls[3].init?.headers);

    assert.equal(retryHeaders.get('cookie'), 'gaia_access=access-2; gaia_refresh=refresh-2');
    assert.equal(retryHeaders.get('x-gaia-csrf'), 'csrf-2');
    assert.equal(calls[1].init?.body, calls[3].init?.body);
    assert.equal(refreshes, 1);
  });

  it('shares one rotation across concurrent middleware rejections', async () => {
    const { calls, send } = scriptedFetch([authenticationResponse(1), unauthorized(), unauthorized(),
    authenticationResponse(2), Response.json({ ok: true }), Response.json({ ok: true })]);
    const request = await createAcceptanceBrowserSession(base, credentials, { fetch: send });

    await Promise.all([request('/first'), request('/second')]);
    assert.equal(calls.filter(call => call.url.endsWith('/auth/session/refresh')).length, 1);
    assert.equal(calls.length, 6);
  });

  it('does not retry a second middleware rejection', async () => {
    const { calls, send } = scriptedFetch([authenticationResponse(1), unauthorized(), authenticationResponse(2), unauthorized()]);
    const request = await createAcceptanceBrowserSession(base, credentials, { fetch: send });

    await assert.rejects(request('/conversations', { title: 'revoked' }), /401/);
    assert.equal(calls.length, 4);
  });

  it('does not password-reauthenticate or replay when refresh rejects a revoked session', async () => {
    const { calls, send } = scriptedFetch([authenticationResponse(1), unauthorized(),
    Response.json({ error: 'invalid_session' }, { status: 401 })]);
    const request = await createAcceptanceBrowserSession(base, credentials, { fetch: send });

    await assert.rejects(request('/conversations', { title: 'revoked' }), /invalid_session/);
    assert.equal(calls.length, 3);
    assert.equal(calls.filter(call => call.url.endsWith('/auth/login')).length, 1);
  });

  it('does not replay application 401 responses without the middleware challenge', async () => {
    const { calls, send } = scriptedFetch([authenticationResponse(1), unauthorized(false)]);
    const request = await createAcceptanceBrowserSession(base, credentials, { fetch: send });

    await assert.rejects(request('/mutation', { title: 'once' }), /401/);
    assert.equal(calls.length, 2);
  });

  it('does not retry writes after uncertain network failures', async () => {
    const failure = new TypeError('fetch failed after an unknown server outcome');
    const { calls, send } = scriptedFetch([authenticationResponse(1), failure]);
    const request = await createAcceptanceBrowserSession(base, credentials, { fetch: send });

    await assert.rejects(request('/mutation', { title: 'once' }), error => error === failure);
    assert.equal(calls.length, 2);
  });

  it('does not retry an unavailable refresh service', async () => {
    const { calls, send } = scriptedFetch([authenticationResponse(1), unauthorized(),
    Response.json({ error: 'Service unavailable' }, { status: 503 })]);
    const request = await createAcceptanceBrowserSession(base, credentials, { fetch: send });

    await assert.rejects(request('/mutation', { title: 'once' }), /503/);
    assert.equal(calls.length, 3);
  });

  it('refreshes on demand before the session expires, preserving DELETE and rotated authority', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['Date'] });
    const { calls, send } = scriptedFetch([authenticationResponse(1), Response.json({ ok: true }),
    authenticationResponse(2), new Response(null, { status: 204 })]);
    const request = await createAcceptanceBrowserSession(base, credentials, { fetch: send });

    clock.tick(719_999);
    await request('/poll');
    assert.equal(calls.length, 2);
    clock.tick(1);
    await request('/workspaces/runs/retained', undefined, 'DELETE');
    assert.deepEqual(calls.map(call => call.url), [`${base}/api/v1/auth/login`, `${base}/api/v1/poll`,
    `${base}/api/v1/auth/session/refresh`, `${base}/api/v1/workspaces/runs/retained`]);
    const deleteHeaders = new Headers(calls[3].init?.headers);

    assert.equal(calls[3].init?.method, 'DELETE');
    assert.equal(calls[3].init?.body, undefined);
    assert.equal(deleteHeaders.get('cookie'), 'gaia_access=access-2; gaia_refresh=refresh-2');
    assert.equal(deleteHeaders.get('x-gaia-csrf'), 'csrf-2');
  });

  it('shares one proactive refresh across concurrent near-expiry requests', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['Date'] });
    const { calls, send } = scriptedFetch([authenticationResponse(1), authenticationResponse(2),
    Response.json({ ok: true }), Response.json({ ok: true })]);
    let refreshes = 0;
    const request = await createAcceptanceBrowserSession(base, credentials,
      {
        fetch: send, onRefresh: () => {
          refreshes++;
        }
      });

    clock.tick(720_000);
    await Promise.all([request('/first', undefined, 'DELETE'), request('/second', undefined, 'DELETE')]);
    assert.equal(calls.filter(call => call.url.endsWith('/auth/session/refresh')).length, 1);
    assert.equal(calls.filter(call => call.init?.method === 'DELETE').length, 2);
    assert.equal(refreshes, 1);
  });

  it('fails closed before dispatch when proactive refresh rejects a revoked session', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['Date'] });
    const { calls, send } = scriptedFetch([authenticationResponse(1),
    Response.json({ error: 'invalid_session' }, { status: 401 })]);
    const request = await createAcceptanceBrowserSession(base, credentials, { fetch: send });

    clock.tick(913_000);
    await assert.rejects(request('/retained', undefined, 'DELETE'), /invalid_session/);
    assert.equal(calls.length, 2);
    assert.equal(calls.filter(call => call.init?.method === 'DELETE').length, 0);
  });

  it('does not refresh or replay a CSRF rejection', async () => {
    const { calls, send } = scriptedFetch([authenticationResponse(1),
    Response.json({ code: 'csrf_validation_failed' }, { status: 403 })]);
    const request = await createAcceptanceBrowserSession(base, credentials, { fetch: send });

    await assert.rejects(request('/retained', undefined, 'DELETE'), /csrf_validation_failed/);
    assert.equal(calls.length, 2);
  });

  it('does not dispatch or retry when proactive refresh is unavailable', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['Date'] });
    const { calls, send } = scriptedFetch([authenticationResponse(1),
    Response.json({ error: 'Service unavailable' }, { status: 503 })]);
    const request = await createAcceptanceBrowserSession(base, credentials, { fetch: send });

    clock.tick(913_000);
    await assert.rejects(request('/retained', undefined, 'DELETE'), /503/);
    assert.equal(calls.length, 2);
    assert.equal(calls.filter(call => call.init?.method === 'DELETE').length, 0);
  });

  it('rejects authentication without a session lifetime', async () => {
    const { calls, send } = scriptedFetch([Response.json({ csrfToken: 'csrf-1' })]);

    await assert.rejects(createAcceptanceBrowserSession(base, credentials, { fetch: send }), /positive session lifetime/);
    assert.equal(calls.length, 1);
  });

  for (const expiresIn of [0, -1, null, '900']) {
    it(`rejects an invalid authentication lifetime: ${JSON.stringify(expiresIn)}`, async () => {
      const { calls, send } = scriptedFetch([authenticationResponse(1, expiresIn)]);

      await assert.rejects(createAcceptanceBrowserSession(base, credentials, { fetch: send }), /positive session lifetime/);
      assert.equal(calls.length, 1);
    });
  }

  it('refreshes before one loopback DELETE while the old JWT is valid and its CSRF has expired', async () => {
    const clock = sinon.useFakeTimers({ now: Date.parse('2026-10-21T22:53:34Z'), toFake: ['Date'] });
    const server = await startBrowserSessionServer();

    try {
      const request = await createAcceptanceBrowserSession(server.base, credentials);

      clock.tick(913_000);
      assert.equal(server.tokens.validateBearerToken(server.initial.access).isValid, true,
        'The old access token remains valid inside the configured 30-second JWT tolerance');
      assert.equal(server.cookies.validateCsrfToken(server.initial.csrf, 'loopback-session'), false,
        'The same session CSRF token has no expiry tolerance');
      await request('/workspaces/runs/retained', undefined, 'DELETE');
      assert.deepEqual(server.counts, { refreshes: 1, deleteRequests: 1, deletions: 1 });
    } finally {
      await server.stop();
    }
  });
});

async function startBrowserSessionServer() {
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const tokens = new TokenServiceImpl({
    jwtIssuer: 'https://loopback.gaia.test',
    audience: 'gaia-api',
    activeKid: 'loopback-test',
    privateKeyPem: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeys: { 'loopback-test': keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() },
    accessTokenLifetimeSeconds: 900,
    clockToleranceSeconds: 30,
  }, { warn: () => { } } as unknown as LoggerService);
  const config = {
    getString: (key: string) => key === 'nodeEnv' ? 'test' : 'loopback-only-csrf-key',
    getOptionalNumber: () => 900
  } as unknown as ConfigService;
  const cookies = new BrowserSessionCookieService(config, {} as AuthorizationSessionService);
  const counts = { refreshes: 0, deleteRequests: 0, deletions: 0 };
  const initial = { access: '', csrf: '' };
  const server = createServer((request, response) => {
    request.resume();
    response.setHeader('Content-Type', 'application/json');

    if (request.url === '/api/v1/auth/login' || request.url === '/api/v1/auth/session/refresh') {
      const access = tokens.generateBearerToken({ sub: 'owner', sid: 'loopback-session' }).token;
      const csrf = cookies.createCsrfToken('loopback-session');

      if (request.url.endsWith('/refresh')) counts.refreshes++;
      else Object.assign(initial, { access, csrf });

      response.setHeader('Set-Cookie', [`gaia_access=${access}; Max-Age=900; Path=/; HttpOnly`,
      `gaia_refresh=refresh-${counts.refreshes}; Path=/; HttpOnly`]);
      response.end(JSON.stringify({ csrfToken: csrf, expiresIn: 900 }));

      return;
    }

    if (request.method !== 'DELETE' || request.url !== '/api/v1/workspaces/runs/retained') {
      response.writeHead(405).end(JSON.stringify({ error: 'Unexpected cleanup request' }));

      return;
    }

    counts.deleteRequests++;
    const access = request.headers.cookie?.split('; ').find(cookie => cookie.startsWith('gaia_access='))?.slice(12) ?? '';

    if (!tokens.validateBearerToken(access).isValid) {
      response.setHeader('WWW-Authenticate', 'Bearer realm="gaia-api", error="invalid_token"');
      response.writeHead(401).end(JSON.stringify({ error: 'Unauthorized' }));

      return;
    }

    if (!cookies.validateCsrfToken(String(request.headers['x-gaia-csrf'] ?? ''), 'loopback-session')) {
      response.writeHead(403).end(JSON.stringify({ code: 'csrf_validation_failed' }));

      return;
    }

    counts.deletions++;
    response.writeHead(204).end();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();

  assert(address && typeof address === 'object');

  return {
    base: `http://127.0.0.1:${address.port}`,
    tokens,
    cookies,
    initial,
    counts,
    stop: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    })
  };
}
