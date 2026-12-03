import { createServer } from 'node:https';
import { request } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import assert from 'node:assert/strict';
import { machineCallbackHeaders, machineCallbackPath, machineUpgradeHeaders } from './MachineRunCallbackPolicy.ts';

/** TLS ingress to one newly allocated loopback API, never an arbitrary destination. */
export async function startMachineRunIngress(input: {
  host: string; apiPort: number; certificate: string; privateKey: string; port?: number;
}) {
  assert(Number.isInteger(input.apiPort) && input.apiPort > 0 && input.apiPort < 65_536);
  assert(input.port === undefined || Number.isInteger(input.port) && input.port > 0 && input.port < 65_536);
  const sockets = new Set<Duplex>();
  const runnerSockets = new Set<Duplex>();
  let runnerBlocked = false;
  const server = createServer({ cert: input.certificate, key: input.privateKey }, (incoming, outgoing) => {
    if (incoming.url === '/qualification-health') {
      outgoing.writeHead(204).end();
      return;
    }
    const path = machineCallbackPath(incoming.url);
    if (incoming.method !== 'POST' || !path) {
      outgoing.writeHead(404).end();
      return;
    }
    const upstream = request({
      hostname: '127.0.0.1', port: input.apiPort,
      path, method: 'POST', headers: machineCallbackHeaders(incoming.headers)
    }, response => {
      outgoing.setHeader('Content-Type', 'application/json');
      outgoing.setHeader('Cache-Control', 'no-store');
      outgoing.setHeader('X-Content-Type-Options', 'nosniff');
      if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300 && response.statusCode < 400) {
        response.resume();
        outgoing.writeHead(502).end('{"code":"invalid_upstream_status"}');
        return;
      }
      outgoing.writeHead(response.statusCode);
      response.pipe(outgoing);
    });
    upstream.on('error', () => { outgoing.destroy(); });
    incoming.on('aborted', () => { upstream.destroy(); });
    outgoing.on('close', () => { upstream.destroy(); });
    incoming.pipe(upstream);
  });
  server.on('connection', socket => track(socket));
  server.on('upgrade', (incoming, client, head) => {
    if (incoming.method !== 'GET' || !['/runner', '/workspace-machines/connect'].includes(incoming.url ?? '')) {
      client.destroy();
      return;
    }
    if (runnerBlocked && incoming.url === '/runner') {
      client.destroy();
      return;
    }
    const upstream = connect(input.apiPort, '127.0.0.1');
    track(upstream);
    if (incoming.url === '/runner') {
      runnerSockets.add(upstream);
      upstream.on('close', () => { runnerSockets.delete(upstream); });
    }
    upstream.once('connect', () => {
      const headers = Object.entries(machineUpgradeHeaders(incoming.headers, input.apiPort))
        .map(([name, value]) => `${name}: ${value}\r\n`).join('');
      upstream.write(`GET ${incoming.url} HTTP/1.1\r\n${headers}\r\n`);
      if (head.length) upstream.write(head);
      client.pipe(upstream).pipe(client);
    });
    client.on('error', () => { upstream.destroy(); });
    client.on('close', () => { upstream.destroy(); });
    upstream.on('error', () => { client.destroy(); });
    upstream.on('close', () => { client.destroy(); });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(input.port ?? 0, input.host, resolve);
  });
  return {
    authority: `${input.host}:${(server.address() as AddressInfo).port}`,
    disconnect() { for (const socket of sockets) socket.destroy(); },
    blockRunner() {
      runnerBlocked = true;
      for (const socket of runnerSockets) socket.destroy();
    },
    restoreRunner() { runnerBlocked = false; },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
  function track(socket: Duplex): void {
    sockets.add(socket);
    socket.on('error', () => { socket.destroy(); });
    socket.on('close', () => { sockets.delete(socket); });
  }
}
