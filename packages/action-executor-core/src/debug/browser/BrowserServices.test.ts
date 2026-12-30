import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { browserPolicy } from '../../debug.js';
import { BrowserServices } from './BrowserServices.js';

test('browser routes require an operator rule for this entry and revision', async (t) => {
  const previous = process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES;
  t.after(() => {
    if (previous === undefined) delete process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES;
    else process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES = previous;
  });
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url!);
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/redirect') res.writeHead(302, { location: '/denied' });
    if (req.url === '/large') return res.end(JSON.stringify('x'.repeat(131072)));
    if (req.url === '/invalid') return res.end('not JSON');
    if (req.url === '/text') res.setHeader('Content-Type', 'text/plain');
    res.end('{}');
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });

  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  const rule = {
    entry: 'test/index.html',
    revision: 'head',
    route: '/api/count',
    url: origin + '/count',
  };
  for (const route of ['/api/count?', '/api/count?id=1&id=2', '/api/count?id=%2f', '/api/count?id=a?b']) {
    process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES = JSON.stringify([{ ...rule, route }]);
    assert.throws(() => new BrowserServices(rule.revision, rule.entry));
  }
  for (const url of [
    'file:///etc/hosts',
    'http://example.org',
    origin + '/?token=no',
    'https://user@example.org/data',
  ]) {
    process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES = JSON.stringify([{ ...rule, url }]);
    assert.throws(() => new BrowserServices(rule.revision, rule.entry));
  }
  process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES = JSON.stringify([rule]);
  assert.deepEqual(new BrowserServices('previous', rule.entry).routes, []);
  assert.deepEqual(new BrowserServices('head', 'another.html').routes, []);
  const allowed = new BrowserServices('head', rule.entry);
  await assert.rejects(allowed.read('/api/count?x=5'));
  assert.equal((await allowed.read(rule.route)).json, '{}');
  allowed.close();
  await assert.rejects(allowed.read(rule.route));
  for (const path of ['/redirect', '/large', '/invalid', '/text']) {
    process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES = JSON.stringify([{ ...rule, url: origin + path }]);
    await assert.rejects(new BrowserServices(rule.revision, rule.entry).read(rule.route));
  }
  assert.deepEqual(requests, ['/count', '/redirect', '/large', '/invalid', '/text']);
});

test('browser proxy enforces per-launch capacity and aborts pending requests on stop', async (t) => {
  const previous = process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES;
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end('{}');
  });
  t.after(() => {
    server.close();
    server.closeAllConnections();
    if (previous === undefined) delete process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES;
    else process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES = previous;
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const rule = {
    entry: 'index.html',
    revision: 'head',
    route: '/api/stats',
    url: 'http://127.0.0.1:' + address.port,
  };
  process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES = JSON.stringify([rule]);
  const services = new BrowserServices(rule.revision, rule.entry);
  const pending = Array.from({ length: 4 }, () => services.read(rule.route));
  await assert.rejects(services.read(rule.route), /unavailable/);
  await Promise.all(pending);
  for (let i = 4; i < 32; i++) await services.read(rule.route);
  await assert.rejects(services.read(rule.route), /unavailable/);
  services.close();

  const replacement = new BrowserServices(rule.revision, rule.entry);
  const active = replacement.read(rule.route);
  replacement.close();
  await assert.rejects(active, { name: 'AbortError' });
});

test('relative and unrecognized browser policies are never passed to Docker', async (t) => {
  const previous = process.env.GAIA_CODE_DEBUG_BROWSER_SECCOMP;
  t.after(() => {
    if (previous === undefined) delete process.env.GAIA_CODE_DEBUG_BROWSER_SECCOMP;
    else process.env.GAIA_CODE_DEBUG_BROWSER_SECCOMP = previous;
  });
  for (const path of ['relative.json', fileURLToPath(import.meta.url)]) {
    process.env.GAIA_CODE_DEBUG_BROWSER_SECCOMP = path;
    await assert.rejects(browserPolicy(), /Provision the browser seccomp profile/);
  }
});

test('operator bearer grants are scoped, revocable and cannot echo a token to the browser', async (t) => {
  const scope = { sessionId: 'task', owner: 'qa' };
  const previous = process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES;
  const variable = 'GAIA_CODE_BROWSER_TOKEN_TEST_' + process.pid;
  const token = 'local-dummy-access-token';
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.headers.authorization));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
    delete process.env[variable];
    if (previous === undefined) delete process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES;
    else process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES = previous;
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const bearer = {
    ...scope,
    name: 'TEST_' + process.pid,
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  };
  const policy = {
    revision: 'rev',
    entry: 'index.html',
    route: '/api/count',
    url: 'http://127.0.0.1:' + address.port,
    bearer,
  };
  process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES = JSON.stringify([policy]);
  const launch = (context?: typeof scope) => new BrowserServices(policy.revision, policy.entry, context);
  assert.deepEqual(launch().routes, []);
  assert.deepEqual(launch({ ...scope, owner: 'other' }).routes, []);
  assert.deepEqual(launch({ ...scope, sessionId: 'other' }).routes, []);
  const live = launch(scope);
  assert.deepEqual(live.routes, [policy.route]);
  await assert.rejects(live.read(policy.route), /unavailable/);
  process.env[variable] = token;
  await assert.rejects(live.read(policy.route), /unavailable/);
  delete process.env[variable];
  await assert.rejects(live.read(policy.route), /unavailable/);
  bearer.expiresAt = new Date(0).toISOString();
  process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES = JSON.stringify([policy]);
  assert.deepEqual(launch(scope).routes, []);
});
