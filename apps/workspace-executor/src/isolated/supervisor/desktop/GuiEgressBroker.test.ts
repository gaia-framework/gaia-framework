import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, Socket } from 'node:net';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { GuiEgressBroker, type GuiBrokerPorts } from './GuiEgressBroker.js';
import { readGuiHeader, writeGuiBytes, type GuiRuntimePolicy } from '../../protocol/GuiDeliveryFrames.js';
import type { GuiEgressPermit } from '../../../runtime/RunnerConnection.js';

const linux = process.platform === 'linux', binding = { workspaceId: 'workspace_1', generation: 7 };
const policy = {
  version: 1, architecture: 'linux/amd64', supervisorImage: 'sha256:' + 'a'.repeat(64), workloadImage: 'sha256:' + 'b'.repeat(64),
  destinations: [{ host: 'example.com', ipv4: ['93.184.216.34'] }]
} satisfies GuiRuntimePolicy;
function closed(socket: Socket): Promise<void> { return new Promise(resolve => socket.once('close', () => resolve())); }

async function fixture(overrides: Partial<GuiBrokerPorts> = {}, authorize?: (host: string) => Promise<GuiEgressPermit>, replyAfterEnd = false, runtimePolicy: GuiRuntimePolicy = policy) {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-gui-broker-'));
  await chmod(directory, 0o700);
  const peers = new Map<Socket, Promise<void>>(), connections: string[] = [], lookups: string[] = [];
  const target = createServer({ allowHalfOpen: true }, socket => {
    peers.set(socket, closed(socket));
    socket.on('error', () => undefined);
    const received: Buffer[] = [];
    socket.on('data', data => { if (replyAfterEnd) received.push(data); else socket.write(data); });
    socket.once('end', () => {
      if (replyAfterEnd) socket.write(Buffer.concat(received));
      socket.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    target.once('error', reject);
    target.listen(0, '127.0.0.1', resolve);
  });
  const address = target.address();
  assert.ok(address && typeof address !== 'string');
  const io: GuiBrokerPorts = {
    lookup: async host => {
      lookups.push(host);
      return [{ address: '93.184.216.34', family: 4 }];
    },
    createSocket: () => new Socket({ allowHalfOpen: true }), connect: (socket, selected) => {
      connections.push(selected);
      socket.connect({ host: '127.0.0.1', port: address.port });
    }, ...overrides
  };
  const broker = new GuiEgressBroker(binding, runtimePolicy, authorize ?? (async () => ({
    expiresAt: Date.now() + 60_000,
    controlPeer: '203.0.113.9', assertCurrent() { }
  })), ['control.example.com'], directory, io);
  await broker.start();
  const clients = new Map<Socket, Promise<void>>();
  const connect = async (input: unknown = { type: 'workspace.gui.tunnel', version: 1, ...binding, hostname: 'example.com' }) => {
    const socket = new Socket({ allowHalfOpen: true });
    clients.set(socket, closed(socket));
    socket.on('error', () => undefined);
    // This test owns the peer's writable half; a remote FIN alone is not its close.
    socket.once('end', () => { if (!socket.writableEnded) socket.end(); });
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject);
      socket.connect(join(directory, 'egress.sock'), resolve);
    });
    const response = readGuiHeader(socket, '\r\n\r\n', 128);
    void response.catch(() => undefined);
    await writeGuiBytes(socket, JSON.stringify(input) + '\n');
    return { socket, response };
  };

  return {
    broker, connect, connections, lookups, async close() {
      for (const socket of clients.keys()) socket.destroy();
      await broker.stop();
      await Promise.all(clients.values());
      for (const socket of peers.keys()) socket.destroy();
      await Promise.all(peers.values());
      await new Promise<void>((resolve, reject) => target.close(error => error ? reject(error) : resolve()));
      await rm(directory, { recursive: true });
    }
  };
}

test('real Unix broker obtains current permit then one numeric connection and forwards accepted bytes', { skip: !linux }, async () => {
  const f = await fixture();
  try {
    const { socket, response } = await f.connect();
    assert.equal((await response).toString(), 'HTTP/1.1 200 Connection Established\r\n\r\n');
    assert.deepEqual(f.lookups, ['example.com']);
    assert.deepEqual(f.connections, ['93.184.216.34']);
    const echoed = new Promise<Buffer>(resolve => socket.once('data', resolve));
    socket.resume();
    await writeGuiBytes(socket, 'original-bytes');
    assert.equal((await echoed).toString(), 'original-bytes');
    const finished = closed(socket);
    socket.end();
    socket.resume();
    await finished;
    assert.equal(socket.destroyed, true);
  } finally { await f.close(); }
});

test('all DNS answers must be admitted; private second answer cannot trigger any connect', { skip: !linux }, async () => {
  const f = await fixture({ lookup: async () => [{ address: '93.184.216.34', family: 4 }, { address: '169.254.169.254', family: 4 }] });
  try {
    const connection = await f.connect();
    await assert.rejects(connection.response);
    assert.deepEqual(f.connections, []);
  }
  finally { await f.close(); }
});

test('public HTTPS authorizes fresh public answers and enforces operator and control-plane exclusions', { skip: !linux }, async () => {
  const runtimePolicy = { ...policy, publicHttps: { excludedDomains: ['admin.example.net'], excludedIpv4: ['8.8.8.8'] } };
  let address = '1.1.1.1';
  const f = await fixture({ lookup: async () => [{ address, family: 4 }] }, undefined, false, runtimePolicy);
  const open = (hostname: string) => f.connect({ type: 'workspace.gui.tunnel', version: 1, ...binding, hostname });
  try {
    const accepted = await open('public.example.org');
    await accepted.response;
    accepted.socket.end();
    accepted.socket.resume();
    for (const host of ['admin.example.net', 'service.admin.example.net', 'control.example.com', 'example.com']) {
      await assert.rejects((await open(host)).response);
    }
    for (address of ['8.8.8.8', '168.63.129.16', '169.254.169.254', '10.2.3.4', '127.0.0.1']) {
      await assert.rejects((await open('public.example.org')).response);
    }
    assert.deepEqual(f.connections, ['1.1.1.1']);
  } finally { await f.close(); }
});

test('foreign generation and non-allowlisted destination refuse before authorization or lookup', { skip: !linux }, async () => {
  let checks = 0;
  const f = await fixture({}, async () => {
    checks++;
    throw new Error('must not authorize');
  });
  try {
    for (const input of [{ type: 'workspace.gui.tunnel', version: 1, ...binding, generation: 8, hostname: 'example.com' },
    { type: 'workspace.gui.tunnel', version: 1, ...binding, hostname: 'foreign.example.com' }]) {
      const connection = await f.connect(input);
      await assert.rejects(connection.response);
    }
    assert.equal(checks, 0);
    assert.deepEqual(f.lookups, []);
    assert.deepEqual(f.connections, []);
  } finally { await f.close(); }
});

test('actual control-peer address cannot be reused as a GUI destination', { skip: !linux }, async () => {
  const f = await fixture({}, async () => ({ expiresAt: Date.now() + 60_000, controlPeer: '93.184.216.34', assertCurrent() { } }));
  try {
    const connection = await f.connect();
    await assert.rejects(connection.response);
    assert.deepEqual(f.connections, []);
  }
  finally { await f.close(); }
});

test('stop retains original in-flight resolver until settlement and never connects its late answer', { skip: !linux }, async () => {
  let entered!: () => void, release!: (rows: { address: string; family: number }[]) => void;
  const observed = new Promise<void>(resolve => { entered = resolve; });
  const pending = new Promise<{ address: string; family: number }[]>(resolve => { release = resolve; });
  const f = await fixture({
    lookup: () => {
      entered();
      return pending;
    }
  });
  try {
    const connection = await f.connect();
    await observed;
    let drained = false;
    const stop = f.broker.stop().then(() => { drained = true; });
    await nextTurn();
    assert.equal(drained, false);
    release([{ address: '93.184.216.34', family: 4 }]);
    await stop;
    await assert.rejects(connection.response);
    assert.deepEqual(f.connections, []);
  } finally {
    release([]);
    await f.close();
  }
});

test('revocation cancels only accepted original sockets and joins their natural close', { skip: !linux }, async () => {
  const f = await fixture();
  try {
    const connection = await f.connect();
    await connection.response;
    const ended = closed(connection.socket);
    f.broker.revoke();
    connection.socket.resume();
    await ended;
    assert.equal(connection.socket.destroyed, true);
    assert.deepEqual(f.connections, ['93.184.216.34']);
  } finally { await f.close(); }
});


test('client full-close during the original resolver prevents a late connection without discarding the resolver promise', { skip: !linux }, async () => {
  let entered!: () => void, release!: (rows: { address: string; family: number }[]) => void;
  const observed = new Promise<void>(resolve => { entered = resolve; });
  const pending = new Promise<{ address: string; family: number }[]>(resolve => { release = resolve; });
  const f = await fixture({
    lookup: () => {
      entered();
      return pending;
    }
  });
  try {
    const connection = await f.connect();
    await observed;
    const ended = closed(connection.socket);
    connection.socket.destroy();
    await ended;
    await assert.rejects(connection.response);
    await nextTurn();
    assert.deepEqual(f.connections, []);
    release([{ address: '93.184.216.34', family: 4 }]);
    await nextTurn();
    assert.deepEqual(f.connections, []);
  } finally {
    release([]);
    await f.close();
  }
});


test('client FIN during the original resolver closes admission and retains that resolver until settlement', { skip: !linux }, async () => {
  let entered!: () => void, release!: (rows: { address: string; family: number }[]) => void;
  const observed = new Promise<void>(resolve => { entered = resolve; });
  const pending = new Promise<{ address: string; family: number }[]>(resolve => { release = resolve; });
  const f = await fixture({
    lookup: () => {
      entered();
      return pending;
    }
  });
  try {
    const connection = await f.connect();
    await observed;
    const ended = closed(connection.socket);
    connection.socket.end();
    connection.socket.resume();
    await assert.rejects(connection.response);
    await ended;
    let drained = false;
    const stop = f.broker.stop().then(() => { drained = true; });
    await nextTurn();
    assert.equal(drained, false);
    assert.deepEqual(f.connections, []);
    release([{ address: '93.184.216.34', family: 4 }]);
    await stop;
    assert.deepEqual(f.connections, []);
  } finally {
    release([]);
    await f.close();
  }
});

test('an established tunnel keeps its response direction after the client request FIN', { skip: !linux }, async () => {
  const f = await fixture({}, undefined, true);
  try {
    const connection = await f.connect();
    await connection.response;
    const chunks: Buffer[] = [], ended = closed(connection.socket);
    connection.socket.on('data', chunk => chunks.push(chunk));
    connection.socket.end('response-only-after-request-fin');
    connection.socket.resume();
    await ended;
    assert.equal(Buffer.concat(chunks).toString(), 'response-only-after-request-fin');
  } finally { await f.close(); }
});
