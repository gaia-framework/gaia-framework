import assert from 'node:assert/strict';
import { test } from 'node:test';
import WebSocket, { WebSocketServer } from 'ws';
import { RunnerGuiAuthorization } from './RunnerConnection.js';

const nonce = 'a'.repeat(43);
async function pair() {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  let peerClosed!: Promise<void>;
  const accepted = new Promise<WebSocket>(resolve => server.once('connection', socket => {
    peerClosed = new Promise(done => socket.once('close', () => done()));
    resolve(socket);
  }));
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`), clientClosed = new Promise<void>(resolve => client.once('close', () => resolve()));
  const context = new RunnerGuiAuthorization(client, nonce, 'workspace_1', 7, Date.now() + 60_000, () => undefined);
  client.once('upgrade', response => context.setControlPeer(response.socket.remoteAddress));
  client.on('error', () => undefined);
  const errors: unknown[] = [];
  client.on('message', bytes => {
    try { context.receive(JSON.parse(bytes.toString())); } catch (error) {
      errors.push(error);
      context.seal();
      client.close(1008);
    }
  });
  await new Promise<void>((resolve, reject) => {
    client.once('open', resolve);
    client.once('error', reject);
  });
  const peer = await accepted;
  peer.on('error', () => undefined);
  const expiry = new Date(Date.now() + 30_000).toISOString();
  const ready = {
    type: 'workspace.gui.ready', version: 1, nonce, connectionId: 'connection_1', workspaceId: 'workspace_1', generation: 7,
    parentRunId: 'parent_1', userId: 'user_1', expiresAt: expiry
  };

  return {
    client, peer, context, errors, ready, async close() {
      context.seal();
      client.terminate();
      peer.terminate();
      await Promise.all([clientClosed, peerClosed]);
      await context.drain();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  };
}

function send(socket: WebSocket, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => socket.send(JSON.stringify(value), error => error ? reject(error) : resolve()));
}

function nextMessage(socket: WebSocket): Promise<unknown> {
  return new Promise((resolve, reject) => socket.once('message', bytes => { try { resolve(JSON.parse(bytes.toString())); } catch (error) { reject(error); } }));
}

async function ready(p: Awaited<ReturnType<typeof pair>>) {
  const observed = nextMessage(p.client);
  await send(p.peer, p.ready);
  await observed;
  p.context.assertReady();
}

test('TCP open is not GUI ready; original nonce and credential-bound ready precede exact per-flow permit', async () => {
  const p = await pair();
  try {
    assert.throws(() => p.context.assertReady());
    await ready(p);
    const received = nextMessage(p.peer), permit = p.context.authorize('example.com');
    const request = await received;
    assert.ok(request && typeof request === 'object' && 'requestId' in request && request.requestId === '1');
    await send(p.peer, { ...request, type: 'workspace.gui.egress.authorized', allowed: true, expiresAt: p.ready.expiresAt });
    const actual = await permit;
    assert.equal(actual.controlPeer, '127.0.0.1');
    actual.assertCurrent();
    p.context.seal();
    assert.throws(() => actual.assertCurrent());
    assert.throws(() => p.context.authorize('example.com'));
  } finally { await p.close(); }
});

test('seal settles only original accepted pending refusal; same-ID unsolicited frame gains no authority', async () => {
  const p = await pair();
  try {
    await ready(p);
    const received = nextMessage(p.peer), pending = p.context.authorize('example.com');
    void pending.catch(() => undefined);
    const request = await received;
    assert.ok(request && typeof request === 'object');
    p.context.seal();
    await assert.rejects(pending);
    assert.throws(() => p.context.receive({ ...request, type: 'workspace.gui.egress.authorized', allowed: true, expiresAt: p.ready.expiresAt }));
  } finally { await p.close(); }
});

test('wrong ready nonce and expiry extension refuse without activating a replacement socket', async () => {
  for (const mutate of [(value: Record<string, unknown>) => ({ ...value, nonce: 'b'.repeat(43) }),
  (value: Record<string, unknown>) => ({ ...value, expiresAt: new Date(Date.now() + 120_000).toISOString() })]) {
    const p = await pair();
    try {
      assert.throws(() => p.context.receive(mutate(p.ready)));
      assert.throws(() => p.context.assertReady());
    }
    finally { await p.close(); }
  }
});

test('duplicate ready and wrong-destination reply cannot reset the original credential or permit', async () => {
  const p = await pair();
  try {
    await ready(p);
    assert.throws(() => p.context.receive(p.ready));
    const received = nextMessage(p.peer), pending = p.context.authorize('example.com');
    void pending.catch(() => undefined);
    const request = await received;
    assert.ok(request && typeof request === 'object');
    assert.throws(() => p.context.receive({ ...request, type: 'workspace.gui.egress.authorized', hostname: 'foreign.example.com', allowed: true, expiresAt: p.ready.expiresAt }));
    p.context.seal();
    await assert.rejects(pending);
  } finally { await p.close(); }
});
