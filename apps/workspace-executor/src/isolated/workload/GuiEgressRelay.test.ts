import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, Socket } from 'node:net';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GuiEgressRelay } from './GuiEgressRelay.js';
import { guiConnectHeader, readGuiHeader, writeGuiBytes } from '../protocol/GuiDeliveryFrames.js';

const firefox = 'CONNECT example.com:443 HTTP/1.1\r\nUser-Agent: Mozilla/5.0 Firefox/128.0\r\nProxy-Connection: keep-alive\r\nConnection: keep-alive\r\nHost: example.com:443\r\n\r\n';
test('bounded Firefox CONNECT headers preserve exact host binding without accepting auth/body/pipelining', () => {
  assert.equal(guiConnectHeader(Buffer.from(firefox)), 'example.com');
  for (const raw of [firefox.replace('Host: example.com', 'Host: foreign.com'), firefox.replace('User-Agent:', 'Proxy-Authorization:'),
  firefox.replace('Proxy-Connection: keep-alive', 'Content-Length: 1'), firefox.replace('Connection: keep-alive', 'Connection: upgrade'),
  firefox.replace('Host: example.com:443', 'Host: example.com:443\r\nHost: example.com:443'),
  firefox + 'second request', firefox.replace('CONNECT', 'GET'), firefox.replace('example.com', '127.0.0.1'),
  firefox.replace('User-Agent: ', ' User-Agent: '), firefox.replace(':443 HTTP', ':80 HTTP')]) assert.throws(() => guiConnectHeader(Buffer.from(raw)));
});

test('real fixed loopback relay forwards only after bound Unix acknowledgement and drains both original streams', { skip: process.platform !== 'linux' }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-gui-relay-'));
  await chmod(directory, 0o700);
  const socketPath = join(directory, 'egress.sock'), peers = new Map<Socket, Promise<void>>();
  let observed: unknown;
  const server = createServer({ allowHalfOpen: true }, socket => {
    peers.set(socket, new Promise(resolve => socket.once('close', () => resolve())));
    socket.on('error', () => undefined);
    void (async () => {
      const header = await readGuiHeader(socket, '\n', 4096);
      observed = JSON.parse(header.toString());
      await writeGuiBytes(socket, 'HTTP/1.1 200 Connection Established\r\n\r\n');
      socket.on('data', data => { socket.write(data); });
      socket.once('end', () => socket.end());
      socket.resume();
    })().catch(() => socket.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  await chmod(socketPath, 0o600);
  const relay = new GuiEgressRelay({ workspaceId: 'workspace_1', generation: 7 }, false, socketPath);
  const client = new Socket({ allowHalfOpen: true }), closed = new Promise<void>(resolve => client.once('close', () => resolve()));
  client.on('error', () => undefined);
  // This test owns the peer's writable half; stop sends a FIN, not a peer-side close.
  client.once('end', () => { if (!client.writableEnded) client.end(); });
  try {
    await relay.start();
    await new Promise<void>((resolve, reject) => {
      client.once('error', reject);
      client.connect(3128, '127.0.0.1', resolve);
    });
    const ready = readGuiHeader(client, '\r\n\r\n', 128);
    await writeGuiBytes(client, firefox.slice(0, 30));
    await writeGuiBytes(client, firefox.slice(30));
    assert.equal((await ready).toString(), 'HTTP/1.1 200 Connection Established\r\n\r\n');
    assert.deepEqual(observed, { type: 'workspace.gui.tunnel', version: 1, workspaceId: 'workspace_1', generation: 7, hostname: 'example.com' });
    const data = new Promise<Buffer>(resolve => client.once('data', resolve));
    client.resume();
    await writeGuiBytes(client, 'opaque-tls-bytes');
    assert.equal((await data).toString(), 'opaque-tls-bytes');
    await relay.stop();
    client.resume();
    await closed;
  } finally {
    client.destroy();
    await relay.stop();
    await closed;
    for (const socket of peers.keys()) socket.destroy();
    await Promise.all(peers.values());
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await rm(directory, { recursive: true });
  }
});

test('packaged policy failure prevents the fixed loopback listener and preserves its error', { skip: process.platform !== 'linux' }, async () => {
  const original = new Error('actual policy observation failed');
  const relay = new GuiEgressRelay({ workspaceId: 'workspace_1', generation: 7 }, true, '/not-opened/egress.sock', async () => { throw original; });
  await assert.rejects(relay.start(), error => error === original);
  await relay.stop();
});
