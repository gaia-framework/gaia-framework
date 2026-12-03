import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'mocha';
import { setImmediate as nextTurn } from 'node:timers/promises';
import WebSocket, { WebSocketServer } from 'ws';
import { WorkspaceGuiSocketAuthorization } from '../../../../src/infrastructure/websockets/adapters/ws/WSAdapter.js';
import type { WorkspaceRun } from '../../../../src/shared/domain/models/workspaces/WorkspaceRun.js';

const nonce = 'a'.repeat(43), expiresAt = () => new Date(Date.now() + 60_000).toISOString();
const run: WorkspaceRun = {
  id: 'workspace_1', userId: 'user_1', parentRunId: 'parent_1', generation: 7, gui: true,
  durable: true, status: 'running', runnerImage: 'qualified-fixture-only', runnerProvider: 'docker', createdAt: new Date()
};
const request = (id = '1') => ({
  type: 'workspace.gui.egress.authorize', version: 1, nonce, connectionId: 'connection_1',
  requestId: id, workspaceId: run.id, generation: run.generation, hostname: 'example.com', port: 443
});
async function pair() {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  assert.ok(typeof address !== 'string' && address);
  let originalClosed!: Promise<void>;
  const accepted = new Promise<WebSocket>(resolve => server.once('connection', socket => {
    originalClosed = new Promise(done => socket.once('close', () => done()));
    resolve(socket);
  }));
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`), clientClosed = new Promise<void>(resolve => client.once('close', () => resolve()));
  client.on('error', () => undefined);
  await new Promise<void>((resolve, reject) => {
    client.once('open', resolve);
    client.once('error', reject);
  });
  const socket = await accepted;
  socket.on('error', () => undefined);

  return {
    client, socket, async close() {
      client.terminate();
      socket.terminate();
      await Promise.all([clientClosed, originalClosed]);
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  };
}
const message = (socket: WebSocket): Promise<unknown> => new Promise((resolve, reject) => socket.once('message', data => {
  try { resolve(JSON.parse(data.toString())); } catch (error) { reject(error); }
}));

describe('Workspace GUI original authenticated socket authorization', () => {
  it('permits starting transport ready/watchdog but never grants starting egress', async () => {
    const p = await pair(), expiry = expiresAt();
    let current: WorkspaceRun = { ...run, status: 'starting' };
    const auth = new WorkspaceGuiSocketAuthorization(p.socket, {
      verifyGuiRunnerTransportCredential: async () => ({ run: current, expiresAt: expiry }),
      verifyGuiRunnerCredential: async () => {
        if (current.status !== 'running') throw new Error('Privileged GUI requires running');
        return { run: current, expiresAt: expiry };
      },
    }, 'original-test-credential', nonce, 'connection_1', { run: current, expiresAt: expiry });
    try {
      const ready = message(p.client);
      await auth.start(Promise.resolve());
      await ready;
      await auth.observe();
      await assert.rejects(auth.handle(request()), /requires running/);
      current = { ...current, status: 'running' };
      const reply = message(p.client);
      await auth.handle(request('2'));
      assert.equal((await reply as { allowed: boolean }).allowed, true);
    } finally {
      await p.close();
      await auth.drain();
    }
  });

  it('emits ready only after original registration and current verification, then matches a one-use control', async () => {
    const p = await pair(), expiry = expiresAt();
    let register!: () => void, verified = 0;
    const registration = new Promise<void>(resolve => { register = resolve; });
    const auth = new WorkspaceGuiSocketAuthorization(p.socket, {
      verifyGuiRunnerTransportCredential: async () => {
        verified++;
        return { run, expiresAt: expiry };
      }, verifyGuiRunnerCredential: async () => {
        verified++;
        return { run, expiresAt: expiry };
      }
    },
      'actual-test-port-credential', nonce, 'connection_1', { run, expiresAt: expiry });
    try {
      let received = false;
      const ready = message(p.client).then(value => {
        received = true;
        return value;
      });
      const started = auth.start(registration);
      await nextTurn();
      assert.equal(verified, 0);
      assert.equal(received, false);
      register();
      await started;
      assert.deepEqual(await ready, {
        type: 'workspace.gui.ready', version: 1, nonce, connectionId: 'connection_1',
        workspaceId: run.id, generation: 7, parentRunId: run.parentRunId, userId: run.userId, expiresAt: expiry
      });
      const reply = message(p.client);
      await auth.handle(request());
      assert.deepEqual(await reply, { ...request(), type: 'workspace.gui.egress.authorized', allowed: true, expiresAt: expiry });
      assert.equal(verified, 2);
      await assert.rejects(auth.handle(request()));
    } finally {
      register();
      await p.close();
      await auth.drain();
    }
  });

  it('retains original accepted current read after seal and refuses a same-ID fresh entry', async () => {
    const p = await pair(), expiry = expiresAt();
    let hold = false, entered!: () => void, release!: () => void;
    const observed = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
    const auth = new WorkspaceGuiSocketAuthorization(p.socket, {
      verifyGuiRunnerTransportCredential: async () => ({ run, expiresAt: expiry }), verifyGuiRunnerCredential: async () => {
        if (hold) {
          entered();
          await held;
        }
        return { run, expiresAt: expiry };
      }
    }, 'test-credential', nonce, 'connection_1', { run, expiresAt: expiry });
    try {
      await auth.start(Promise.resolve());
      hold = true;
      const pending = auth.handle(request());
      void pending.catch(() => undefined);
      await observed;
      p.socket.close(1000);
      let drained = false;
      const drain = auth.drain().then(() => { drained = true; });
      await nextTurn();
      assert.equal(drained, false);
      await assert.rejects(auth.handle(request('2')));
      release();
      await assert.rejects(pending);
      await drain;
    } finally {
      release();
      await p.close();
      await auth.drain();
    }
  });

  it('a changed original Run/owner/generation refuses control without publishing success', async () => {
    const p = await pair(), expiry = expiresAt();
    let current = run;
    const auth = new WorkspaceGuiSocketAuthorization(p.socket, { verifyGuiRunnerTransportCredential: async () => ({ run, expiresAt: expiry }), verifyGuiRunnerCredential: async () => ({ run: current, expiresAt: expiry }) },
      'test-credential', nonce, 'connection_1', { run, expiresAt: expiry });
    try {
      await auth.start(Promise.resolve());
      current = { ...run, parentRunId: 'foreign_parent' };
      await assert.rejects(auth.handle(request()));
      await assert.rejects(auth.handle({ ...request('2'), nonce: 'b'.repeat(43) }));
      await assert.rejects(auth.handle({ ...request('2'), allowed: true }));
    } finally {
      await p.close();
      await auth.drain();
    }
  });

  it('coalesces only a held original authority observation and retains it through seal', async () => {
    const p = await pair(), expiry = expiresAt();
    let hold = false, calls = 0, entered!: () => void, release!: () => void;
    const observed = new Promise<void>(resolve => { entered = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const auth = new WorkspaceGuiSocketAuthorization(p.socket, {
      verifyGuiRunnerCredential: async () => ({ run, expiresAt: expiry }), verifyGuiRunnerTransportCredential: async () => {
        calls++;
        if (hold) {
          entered();
          await held;
        }
        return { run, expiresAt: expiry };
      }
    }, 'test-credential', nonce, 'connection_1', { run, expiresAt: expiry });
    try {
      await auth.start(Promise.resolve());
      hold = true;
      const original = auth.observe();
      void original.catch(() => undefined);
      await observed;
      assert.equal(auth.observe(), original);
      assert.equal(calls, 2);
      auth.seal();
      assert.equal(auth.observe(), original);
      assert.equal(calls, 2);
      release();
      await assert.rejects(original);
    } finally {
      release();
      await p.close();
      await auth.drain();
    }
  });

  it('a missing GUI verification capability never creates ready authority', async () => {
    const p = await pair();
    try { assert.throws(() => new WorkspaceGuiSocketAuthorization(p.socket, {}, 'test', nonce, 'connection_1', { run, expiresAt: expiresAt() })); }
    finally { await p.close(); }
  });
});
