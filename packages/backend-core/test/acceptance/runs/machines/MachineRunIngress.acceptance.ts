import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { request } from 'node:https';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import WebSocket, { WebSocketServer } from 'ws';
import { MACHINE_MANAGEMENT_SUBPROTOCOL } from '@gaia-framework/workspace-machine-protocol';
import { startMachineRunIngress } from './MachineRunIngress.ts';

const suite = process.env.GAIA_RUN_MACHINE_INGRESS_SECURITY_ACCEPTANCE === 'true' ? describe : describe.skip;
suite('Machine qualification TLS ingress boundary', function() {
  this.timeout(15_000);
  let directory: string, certificate: string;
  let ingress: Awaited<ReturnType<typeof startMachineRunIngress>>;
  let upstream: ReturnType<typeof createServer>, sockets: WebSocketServer;
  let upstreamPort: number, compromised = false;
  const requests: Array<{ path: string; headers: IncomingHttpHeaders }> = [];
  const workspace = '792555e4-d8d3-4fba-b04e-861a10a0df52';
  before(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-machine-ingress-'));
    const openssl = process.platform === 'win32' ? 'C:/Program Files/Git/usr/bin/openssl.exe' : '/usr/bin/openssl';
    execFileSync(openssl, ['req', '-x509', '-newkey', 'ed25519', '-noenc', '-keyout', join(directory, 'server.key'),
      '-out', join(directory, 'server.crt'), '-days', '1', '-subj', '/CN=machine-ingress-test', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
    certificate = await readFile(join(directory, 'server.crt'), 'utf8');
    upstream = createServer((incoming, outgoing) => {
      requests.push({ path: incoming.url!, headers: incoming.headers });
      incoming.resume();
      if (compromised) outgoing.writeHead(302, ['location', 'https://example.invalid/', 'set-cookie', 'injected=true', '__proto__', 'polluted', 'x-attacker', 'injected']);
      else outgoing.writeHead(200, { 'content-type': 'application/json' });
      outgoing.end('{"accepted":true}');
    });
    sockets = new WebSocketServer({ server: upstream });
    sockets.on('connection', (socket, incoming) => {
      requests.push({ path: incoming.url!, headers: incoming.headers });
      socket.on('message', bytes => socket.send(bytes));
    });
    await new Promise<void>(resolveListen => upstream.listen(0, '127.0.0.1', resolveListen));
    upstreamPort = (upstream.address() as AddressInfo).port;
    ingress = await startMachineRunIngress({
      host: '127.0.0.1', apiPort: upstreamPort, certificate,
      privateKey: await readFile(join(directory, 'server.key'), 'utf8')
    });
  });
  after(async () => {
    await ingress?.close();
    for (const socket of sockets?.clients ?? []) socket.terminate();
    await new Promise<void>(resolveClose => sockets.close(() => resolveClose()));
    await new Promise<void>(resolveClose => upstream.close(() => resolveClose()));
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert(basename(directory).startsWith('gaia-machine-ingress-'));
    await rm(directory, { recursive: true });
  });
  afterEach(() => {
    compromised = false;
    ingress.restoreRunner();
  });

  it('verifies TLS identity and serves only the fixed health route without upstream access', async () => {
    const count = requests.length;
    await assert.rejects(call('/qualification-health', 'GET', false));
    assert.equal((await call('/qualification-health', 'GET')).status, 204);
    assert.equal(requests.length, count);
  });
  it('rejects methods, absolute targets, queries and encoded traversal before forwarding', async () => {
    const count = requests.length;
    for (const path of [`http://example.invalid/`, `/api/v1/workspaces/runs/${workspace}/artifacts?target=elsewhere`,
      `/api/v1/workspaces/runs/${workspace}/%2e%2e/credentials/renew`, '/api/v1/computers']) {
      assert.equal((await call(path)).status, 404);
    }
    assert.equal((await call(`/api/v1/workspaces/runs/${workspace}/artifacts`, 'GET')).status, 404);
    assert.equal(requests.length, count);
  });
  it('forwards only callback authority and artifact metadata to a fixed loopback host', async () => {
    const result = await call(`/api/v1/workspaces/runs/${workspace}/artifacts`);
    assert.equal(result.status, 200);
    const forwarded = requests.at(-1)!;
    assert.equal(forwarded.path, `/api/v1/workspaces/runs/${workspace}/artifacts`);
    assert.equal(forwarded.headers.authorization, 'Bearer fixture-only');
    assert.equal(forwarded.headers.host, `127.0.0.1:${upstreamPort}`);
    assert.equal(forwarded.headers['x-attacker'], undefined);
    assert.equal(forwarded.headers['x-forwarded-host'], undefined);
  });
  it('rejects an upstream redirect and never reflects arbitrary response headers', async () => {
    compromised = true;
    const result = await call(`/api/v1/workspaces/runs/${workspace}/credentials/renew`);
    assert.equal(result.status, 502);
    for (const header of ['location', 'set-cookie', 'x-attacker', '__proto__']) assert.equal(Object.hasOwn(result.headers, header), false);
  });
  it('cuts only the owned runner upgrade and preserves management, then reconnects', async () => {
    const runner = await socket('/runner'), management = await socket('/workspace-machines/connect');
    assert.equal(management.protocol, MACHINE_MANAGEMENT_SUBPROTOCOL);
    const closed = once(runner, 'close');
    ingress.blockRunner();
    await closed;
    management.send('management alive');
    assert.equal(String((await once(management, 'message'))[0]), 'management alive');
    const refused = new WebSocket(`wss://${ingress.authority}/runner`, { ca: certificate, handshakeTimeout: 2000 });
    await once(refused, 'error');
    refused.terminate();
    ingress.restoreRunner();
    const replacement = await socket('/runner');
    replacement.close();
    management.close();
  });
  it('preserves Origin rejection and runner authority for the real upstream gateway', async () => {
    const client = new WebSocket(`wss://${ingress.authority}/workspace-machines/connect`, MACHINE_MANAGEMENT_SUBPROTOCOL, {
      ca: certificate, origin: 'https://example.invalid', headers: {
        authorization: 'Bearer fixture-only',
        'X-Gaia-Workspace-Generation': '1', 'X-Gaia-Workspace-Protocol': '2', 'X-Gaia-Workspace-Capabilities': 'command_journal'
      },
    });
    await once(client, 'open');
    const forwarded = requests.at(-1)!.headers;
    assert.equal(forwarded.origin, 'https://example.invalid');
    assert.equal(forwarded.authorization, 'Bearer fixture-only');
    assert.equal(forwarded['x-gaia-workspace-generation'], '1');
    assert.equal(forwarded.host, `127.0.0.1:${upstreamPort}`);
    client.close();
  });
  async function socket(path: string): Promise<WebSocket> {
    const protocols = path === '/workspace-machines/connect' ? [MACHINE_MANAGEMENT_SUBPROTOCOL] : [];
    const client = new WebSocket(`wss://${ingress.authority}${path}`, protocols, { ca: certificate, handshakeTimeout: 2000 });
    await once(client, 'open');
    return client;
  }
  async function call(path: string, method = 'POST', trusted = true): Promise<{ status?: number; headers: IncomingHttpHeaders }> {
    return new Promise((resolveCall, reject) => {
      const outgoing = request(`https://${ingress.authority}`, {
        path, method, ...(trusted ? { ca: certificate } : {}),
        headers: { authorization: 'Bearer fixture-only', 'x-attacker': 'ignored', 'x-forwarded-host': 'example.invalid' }
      }, incoming => {
        incoming.resume();
        incoming.once('end', () => resolveCall({ status: incoming.statusCode, headers: incoming.headers }));
      });
      outgoing.on('error', reject);
      outgoing.end();
    });
  }
});
