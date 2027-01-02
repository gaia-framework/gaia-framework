import { generateKeyPairSync, sign } from 'node:crypto';
import { hostExecutable } from '@gaia-framework/action-executor-core/checkout';
// Standalone local acceptance drill. Requires Node 24, OpenSSL 3 and built backend-core.
import { fork, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { request } from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { TOTP, URI } from 'otpauth';
import { checkRoutes, type RouteTransport } from '../host/route-check.ts';
import type { SessionPayload, SessionTransport } from './session-transport.ts';

type TlsReply = { status: number; data: SessionPayload; cookies: string[] };

const withoutCode = process.argv.includes('--without-code');
const browser = process.argv.includes('--browser');
const bootTimeoutMs = process.argv.includes('--slow-start') ? 540_000 : 180_000;
assert.ok(!(browser && withoutCode), 'Browser MFA needs an enabled Code host.');
const root = mkdtempSync(join(tmpdir(), 'gaia-code-mfa-'));
const web = 'https://assistant.gaia.test';
const hostname = 'api.gaia.test';
const google = await (await import('./federated-session.ts')).fixture();
const entra = await (await import('./entra-session.ts')).entraFixture();
let host;
try {
  mkdirSync(join(root, 'source'));
  execFileSync(
    hostExecutable('openssl', root),
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=api.gaia.test',
      '-addext',
      'subjectAltName=DNS:api.gaia.test,DNS:assistant.gaia.test',
      '-out',
      'tls.crt',
      '-keyout',
      'tls.key',
    ],
    { cwd: root, stdio: 'ignore', windowsHide: true, env: { ...process.env, MSYS2_ARG_CONV_EXCL: '*' } },
  );
  const ca = readFileSync(join(root, 'tls.crt'));
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  assert.ok(address && typeof address !== 'string');
  const { port } = address;
  await new Promise((r) => probe.close(r));
  const args = withoutCode ? ['--without-code'] : [];
  host = fork(new URL('../host/production-host.ts', import.meta.url), args, {
    windowsHide: true,
    silent: true,
    env: {
      ...process.env,
      LAB_PORT: String(port),
      LAB_ROOT: root,
      LAB_DISK: 'disk-a',
      LAB_TLS_MFA: 'yes',
      LAB_IDENTITY: 'sqlite',
      LAB_MONITOR: 'no',
      LAB_ENTRA_JWK: entra.jwk,
      LAB_GOOGLE_PEM: google.pem,
      GAIA_CODE_COORDINATOR_URL: '',
      GAIA_CODE_REPLICA_KEY: '',
    },
  });
  host.stdout?.resume();
  host.stderr?.resume();
  const signal = AbortSignal.timeout(bootTimeoutMs);
  assert.equal(
    (await Promise.race([once(host, 'message', { signal }), once(host, 'exit', { signal })]))[0],
    'ready',
  );
  console.log('Production host ready');
  const { nonce } = JSON.parse(readFileSync(join(root, 'qa.json'), 'utf8'));
  const password = { email: 'workspace-' + nonce + '@example.test', password: 'Fixture-' + nonce + '!' };

  function call(
    path: string,
    body?: unknown,
    session: Record<string, string> = {},
    trust = true,
    servername = hostname,
  ) {
    const headers = {
      'x-gaia-client': 'gaia-web',
      host: hostname + ':' + port,
      origin: web,
      'content-type': 'application/json',
      ...session,
    };
    return new Promise<TlsReply>((resolve, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          servername,
          port,
          ca: trust ? ca : undefined,
          agent: false,
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true,
          headers,
          method: body ? 'POST' : 'GET',
          path: '/api/v1' + path,
          signal: AbortSignal.timeout(15000),
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            console.log(path, res.statusCode);
            const response = Buffer.concat(chunks).toString();
            let data: SessionPayload;
            try {
              data = JSON.parse(response);
            } catch {
              data = {};
            }
            resolve({ status: res.statusCode ?? 0, data, cookies: res.headers['set-cookie'] ?? [] });
          });
          res.on('error', reject);
        },
      );
      req.on('error', reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
  }

  function session(response: TlsReply) {
    assert.ok(response.cookies.some((c) => /;\s*Secure\b/i.test(c) && /;\s*HttpOnly\b/i.test(c)));
    assert.ok(response.data.csrfToken);
    return {
      cookie: response.cookies.map((c) => c.split(';')[0]).join('; '),
      'x-gaia-csrf': response.data.csrfToken,
    };
  }
  await assert.rejects(call('/auth/capabilities', undefined, {}, false), {
    code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
  });
  await assert.rejects(call('/auth/capabilities', undefined, {}, true, 'wrong.gaia.test'), {
    code: 'ERR_TLS_CERT_ALTNAME_INVALID',
  });
  const loopback: RouteTransport = {
    ca,
    lookup(name, options, callback) {
      assert.equal(name, hostname);
      if (options.all) callback(null, [{ address: '127.0.0.1', family: 4 }]);
      else callback(null, '127.0.0.1', 4);
    },
  };
  const api = 'https://' + hostname + ':' + port + '/api/v1/';
  if (withoutCode) {
    // Without a registered Code module, a valid Assistant session must still
    // see a missing route. The anonymous release gate must reject this host.
    await assert.rejects(checkRoutes(api, web, loopback), {
      message: '/code/capabilities expected HTTP 401, received 404',
    });
    const assistant = session(await call('/auth/login', password));
    assert.equal((await call('/code/capabilities', undefined, assistant)).status, 404);
    await call('/auth/logout', {}, assistant);
    console.log('PASS Assistant-only host rejected by Code route check');
  } else {
    await verifyMfa();
  }

  async function verifyMfa() {
    await checkRoutes(api, web, loopback);
    const baseline = session(await call('/auth/login', password));
    for (const [path, body] of [['/code/capabilities'], ['/code/pairings', {}]] as const) {
      const denied = await call(path, body, baseline);
      assert.equal(denied.status, 403);
      assert.equal(denied.data.reason, 'stronger_authentication');
      assert.ok(!denied.data.targets && !denied.data.code);
    }
    const enrollment = (await call('/auth/totp/enrollment/start', {}, baseline)).data;
    assert.ok(enrollment.otpauthUri);
    const otp = URI.parse(enrollment.otpauthUri);
    assert.ok(otp instanceof TOTP);
    const enroll = await call(
      '/auth/totp/enrollment/complete',
      { challengeToken: enrollment.challengeToken, code: otp.generate() },
      baseline,
    );
    assert.ok(enroll.data.authenticatorId);
    await call('/auth/logout', {}, baseline);
    if (browser) {
      const { verifyBrowserMfa } = await import('./browser-mfa.ts');
      await verifyBrowserMfa({
        api: new URL(api).origin,
        web,
        cert: ca,
        key: readFileSync(join(root, 'tls.key')),
        password,
        otp,
        call,
      });
    }
    await delay(otp.period * 1000 - (Date.now() % (otp.period * 1000)) + 500);
    const primary = await call('/auth/login', password);
    assert.equal(primary.data.requiresTotp, true);
    assert.ok(!primary.data.csrfToken);
    const challenge = { challengeToken: primary.data.challengeToken, code: otp.generate() };
    const elevated = session(await call('/auth/totp/login/complete', challenge));
    const loginCompletedAt = Date.now();
    const replay = await call('/auth/totp/login/complete', challenge);
    assert.ok([400, 401, 403, 409].includes(replay.status));
    for (const invalid of [
      { ...elevated, 'x-gaia-csrf': 'invalid' },
      { ...elevated, origin: 'https://wrong.gaia.test' },
    ]) {
      const refused = await call('/code/pairings', {}, invalid);
      assert.ok([400, 401, 403].includes(refused.status));
    }
    // Use the same HTTPS connection policy for federated login and GAIA MFA.
    const endpoint = 'https://' + hostname + ':' + port + '/api/v1';
    const transport: SessionTransport = async (url, options) => {
      assert.ok(url.startsWith(endpoint + '/auth/'));
      const r = await call(
        url.slice(endpoint.length),
        options.body ? JSON.parse(options.body) : undefined,
        options.headers,
      );
      return { status: r.status, json: async () => r.data, cookies: r.cookies };
    };

    async function authorized(path: string, body?: unknown, token?: string) {
      const r = await call(path, body, token ? { authorization: 'Bearer ' + token } : elevated);
      assert.ok(r.status >= 200 && r.status < 300, 'Link request failed ' + r.status);
      return r.data;
    }

    async function verifyPairing(credentials: Record<string, string>) {
      const { code } = (await call('/code/pairings', {}, credentials)).data;
      assert.ok(code);
      const { token } = (await call('/code/exchange', { code })).data;
      assert.ok(token);
      assert.equal((await call('/code/exchange', { code })).status, 401);
      const access = { authorization: 'Bearer ' + token };
      assert.equal((await call('/code/capabilities', undefined, access)).status, 200);
      assert.ok((await call('/auth/logout', {}, credentials)).status < 300);
      assert.equal((await call('/code/capabilities', undefined, access)).status, 401);
    }
    const local = (await call('/code/pairings', {}, elevated)).data;
    assert.ok(local.code);
    const localAccess = (await call('/code/exchange', { code: local.code })).data.token;
    assert.ok(localAccess);
    const { devices: initial } = await authorized('/code/devices');
    assert.ok(initial);
    assert.equal(initial.length, 1);
    const second = await authorized('/code/pairings', {});
    const { token: secondAccess } = (await call('/code/exchange', { code: second.code })).data;
    assert.ok(secondAccess);
    const { devices } = await authorized('/code/devices');
    assert.ok(devices);
    assert.equal(devices.length, 2);
    const other = devices.find((entry) => entry.id !== initial[0].id);
    assert.ok(other);
    const removed = await authorized('/code/devices', { id: other.id });
    assert.deepEqual(removed.devices, initial);
    const installation = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const { x, y } = installation.publicKey.export({ format: 'jwk' });
    const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(x!, 'base64url'), Buffer.from(y!, 'base64url')]);
    const { code } = await authorized('/code/pairings', {});
    const exchange = await call('/code/exchange', { code });
    const pairing = { authorization: 'Bearer ' + exchange.data.token };
    const { id, verificationCode } = (await call('/code/devices/enroll',
      { label: 'TLS fixture', platform: 'macos', publicKey: publicKey.toString('base64url') }, pairing)).data;
    assert.ok(id && verificationCode);
    assert.equal((await call('/code/devices/challenge', { id })).status, 409);
    await authorized('/code/devices/approve', { id, verificationCode, untilRemoved: true });
    assert.equal((await call('/code/capabilities', undefined, pairing)).status, 401);
    async function resume() {
      const { challenge } = (await call('/code/devices/challenge', { id })).data;
      assert.ok(challenge);
      const signature = sign('sha256', Buffer.from(challenge),
        { key: installation.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      return call('/code/devices/resume', { id, challenge, signature });
    }
    const remembered = await resume();
    assert.equal(remembered.status, 200);
    const trusted = { authorization: 'Bearer ' + remembered.data.token };
    assert.equal((await call('/code/capabilities', undefined, trusted)).status, 200);
    const disconnected = { authorization: 'Bearer ' + secondAccess };
    assert.equal((await call('/code/capabilities', undefined, disconnected)).status, 401);
    assert.equal((await call('/code/devices', { id: other.id }, elevated)).status, 404);
    await authorized('/code/capabilities', undefined, localAccess);
    console.log('PASS selective device revocation preserves the other paired client');
    for (const provider of [google, entra]) {
      const login = await provider.login(endpoint, web, authorized, password.email, transport);
      const pending = await login.json();
      assert.equal(pending.requiresTotp, true);
      assert.ok(pending.challengeToken && !pending.csrfToken);
      assert.ok(!login.cookies.some((c) => /;\s*HttpOnly\b/i.test(c)));
      await delay(otp.period * 1000 - (Date.now() % (otp.period * 1000)) + 500);
      const proof = { challengeToken: pending.challengeToken, code: otp.generate() };
      const signedIn = session(await call('/auth/totp/login/complete', proof));
      await verifyPairing(signedIn);
      console.log('PASS federated MFA', provider === google ? 'Google' : 'Entra');
    }
    // The original login can still review after the one-minute approval window,
    // but a different login on the same account must never refresh that window.
    await delay(Math.max(0, loginCompletedAt + 61000 - Date.now()));
    const stale = await call('/code/pairings', {}, elevated);
    assert.equal(stale.status, 403);
    assert.equal(stale.data.reason, 'recent_login');
    assert.ok(!stale.data.code);
    assert.equal((await call('/code/devices/approve', { id }, elevated)).status, 403);
    assert.equal((await resume()).status, 200);
    const device = { authorization: 'Bearer ' + localAccess };
    assert.equal((await call('/code/capabilities', undefined, device)).status, 200);
    assert.ok((await call('/auth/logout', {}, elevated)).status < 300);
    assert.equal((await call('/code/capabilities', undefined, trusted)).status, 401);
    assert.equal((await resume()).status, 401);
    console.log('PASS remembered device, recent authentication and explicit parent logout');
    assert.equal(
      (await call('/code/capabilities', undefined, { authorization: 'Bearer ' + localAccess })).status,
      401,
    );
    console.log(
      'PASS TLS validation, secure cookie, baseline rejection, TOTP, replay denial, pairing and parent logout',
    );
  }
} finally {
  if (host?.pid && host.exitCode === null && host.signalCode === null) {
    const ended = once(host, 'exit');
    host.kill();
    await ended;
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
