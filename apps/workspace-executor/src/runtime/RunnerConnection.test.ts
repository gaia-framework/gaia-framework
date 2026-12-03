import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { RunnerConnection } from './RunnerConnection.js';

test('renews HTTP authority and reconnects its real socket with the same generation', { timeout: 10_000 }, async context => {
  const environment = { rootDir: '.', runToken: 'initial-access' };
  let renewals = 0;
  const server = createServer(async (request, response) => {
    assert.equal(request.url, '/api/workspaces/runs/renewal-test/credentials/renew');
    assert.equal(request.headers.authorization, 'Bearer private-refresh');
    const chunks: Buffer[] = [];

    for await (const chunk of request) chunks.push(Buffer.from(chunk));

    assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()), { generation: 3 });
    renewals++;
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ runToken: 'renewed-access', expiresAt: new Date(Date.now() + 120_000).toISOString(), generation: 3 }));
  });
  const sockets = new WebSocketServer({ server });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const connection = new RunnerConnection({
    websocketUrl: `ws://127.0.0.1:${port}/runner`,
    httpUrl: `http://127.0.0.1:${port}/api${'/'.repeat(100_000)}`,
    runId: 'renewal-test',
    token: 'initial-access',
    refreshToken: 'private-refresh',
    generation: 3,
    expiresAt: new Date(Date.now() + 1_200).toISOString(),
    environment,
    execute: async request => ({ id: request.id, action: request.action, success: true }),
  });
  context.after(async () => {
    connection.stop();
    for (const socket of sockets.clients) socket.terminate();
    await new Promise<void>(resolve => sockets.close(() => resolve()));
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const first = once(sockets, 'connection');
  connection.start();
  const [, original] = await first;
  assert.equal(original.headers.authorization, 'Bearer initial-access');
  assert.equal(original.headers['x-gaia-workspace-protocol'], '2');
  const [renewedSocket, renewed] = await once(sockets, 'connection');
  assert.equal(renewed.headers.authorization, 'Bearer renewed-access');
  assert.equal(renewed.headers['x-gaia-workspace-generation'], '3');
  assert.equal(environment.runToken, 'renewed-access');
  assert.equal(renewals, 1);

  const reconnected = once(sockets, 'connection');
  renewedSocket.terminate();
  const [, afterOutage] = await reconnected;
  assert.equal(afterOutage.headers.authorization, 'Bearer renewed-access');
});

test('survives consecutive credential rotations and a renewal outage, then stops permanently on revocation', { timeout: 30_000 }, async context => {
  const generation = 7;
  const credentialLifetime = 1_600;
  const environment = { rootDir: '.', runToken: 'access-0' };
  const renewalRequests: RenewalRequest[] = [];
  const handlerErrors: unknown[] = [];
  const socketTokens: string[] = [];
  let issuedCredentials = 0;
  let expiresAt = Date.now() + credentialLifetime;
  let revoked = false;
  let fatalCalls = 0;
  let upgradeAttempts = 0;
  const server = createServer((request, response) => {
    void readJsonBody(request).then(body => {
      const status = renewalRequests.length === 3 ? 503 : issuedCredentials === 5 ? 410 : 200;
      renewalRequests.push({
        url: request.url,
        authorization: request.headers.authorization,
        body,
        status,
        receivedAt: Date.now(),
      });
      response.writeHead(status, { 'Content-Type': 'application/json' });

      if (status !== 200) {
        revoked = status === 410;
        response.end(JSON.stringify({ error: revoked ? 'revoked' : 'temporarily unavailable' }));
        return;
      }

      issuedCredentials++;
      expiresAt = Date.now() + credentialLifetime;
      response.end(JSON.stringify({ runToken: `access-${issuedCredentials}`, expiresAt: new Date(expiresAt).toISOString(), generation }));
    }).catch(error => {
      handlerErrors.push(error);
      response.writeHead(500);
      response.end();
    });
  });
  const sockets = new WebSocketServer({
    server,
    verifyClient: ({ req }: { req: IncomingMessage }) => !revoked && Date.now() < expiresAt
      && req.headers.authorization === `Bearer access-${issuedCredentials}`,
  });
  server.on('upgrade', () => { upgradeAttempts++; });
  sockets.on('connection', (_socket, request) => {
    socketTokens.push(request.headers.authorization ?? '');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const connection = new RunnerConnection({
    websocketUrl: `ws://127.0.0.1:${port}/runner`,
    httpUrl: `http://127.0.0.1:${port}/api`,
    runId: 'multiple-renewals',
    token: environment.runToken,
    refreshToken: 'test-refresh-authority',
    generation,
    expiresAt: new Date(expiresAt).toISOString(),
    environment,
    execute: async request => ({ id: request.id, action: request.action, success: true }),
    onFatal: () => { fatalCalls++; },
  });
  context.after(async () => {
    connection.stop();
    for (const socket of sockets.clients) socket.terminate();
    await new Promise<void>(resolve => sockets.close(() => resolve()));
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  let nextSocket = once(sockets, 'connection');
  connection.start();

  for (let credential = 0; credential <= 5; credential++) {
    const [socket, request] = await nextSocket;

    if (credential < 5) nextSocket = once(sockets, 'connection');

    assert.equal(request.headers.authorization, `Bearer access-${credential}`);
    assert.equal(request.headers['x-gaia-workspace-generation'], String(generation));
    assert.equal(request.headers['x-gaia-workspace-protocol'], '2');
    assert.match(request.headers['x-gaia-workspace-capabilities'], /credential_renewal/);
    assert.equal(environment.runToken, `access-${credential}`);
    const commandResult = once(socket, 'message');
    socket.send(JSON.stringify({ id: `command-${credential}`, action: 'fixture' }));
    const [result] = await commandResult;
    assert.deepEqual(JSON.parse(result.toString()), {
      id: `command-${credential}`, action: 'fixture', success: true, runId: 'multiple-renewals',
    });

    if (credential === 5) {
      await once(socket, 'close');
      assert.equal(fatalCalls, 1);
    }
  }

  assert.deepEqual(handlerErrors, []);
  assert.deepEqual(renewalRequests.map(request => request.status), [200, 200, 200, 503, 200, 200, 410]);

  for (const request of renewalRequests) {
    assert.equal(request.url, '/api/workspaces/runs/multiple-renewals/credentials/renew');
    assert.equal(request.authorization, 'Bearer test-refresh-authority');
    assert.deepEqual(request.body, { generation });
  }

  assert.ok(renewalRequests[4].receivedAt - renewalRequests[3].receivedAt >= 4_500, 'transient failures use the scheduled retry');
  assert.deepEqual(socketTokens, Array.from({ length: 6 }, (_, index) => `Bearer access-${index}`));
  assert.equal(upgradeAttempts, 6);
  assert.equal(environment.runToken, 'access-5');

  connection.start();
  await delay(5_200);
  assert.equal(renewalRequests.length, 7, 'revocation prevents further renewal requests');
  assert.equal(socketTokens.length, 6, 'revocation prevents reconnecting or restarting with stale authority');
  assert.equal(upgradeAttempts, 6, 'revocation prevents even attempting another socket handshake');
  assert.equal(fatalCalls, 1);
});

interface RenewalRequest {
  url: string | undefined;
  authorization: string | undefined;
  body: unknown;
  status: number;
  receivedAt: number;
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];

  for await (const chunk of request) chunks.push(Buffer.from(chunk));

  return JSON.parse(Buffer.concat(chunks).toString());
}
