import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ActionRequest, ActionResponse } from '@gaia-framework/action-executor-core';

test('compiled durable runner reuses recorded results after process replacement', { timeout: 20_000 }, async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-durable-process-'));
  const image = process.env.WORKSPACE_EXECUTOR_TEST_IMAGE;
  const docker = promisify(execFile);
  const resourcePrefix = `gaia-durable-test-${randomUUID()}`;
  const volumes = [`${resourcePrefix}-files`, `${resourcePrefix}-state`];
  const workspace = path.join(directory, 'workspace');
  const state = path.join(directory, 'state');
  await mkdir(workspace);
  await mkdir(state);
  const server = createServer((_request, response) => response.writeHead(404).end());
  const sockets = new WebSocketServer({ server });
  server.listen(0, image ? '0.0.0.0' : '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  let child: ChildProcess | undefined;
  const stop = async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;

    const exit = once(child, 'exit');
    if (image) await docker('docker', ['rm', '--force', resourcePrefix]);
    else child.kill('SIGKILL');
    await exit;
  };
  context.after(async () => {
    await stop();
    for (const socket of sockets.clients) socket.terminate();
    await new Promise<void>(resolve => sockets.close(() => resolve()));
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (image) {
      for (const volume of volumes) await docker('docker', ['volume', 'rm', volume]);
    }
    await rm(directory, { recursive: true, force: true });
  });
  if (image) {
    for (const volume of volumes) await docker('docker', ['volume', 'create', volume]);
  }

  const start = async (): Promise<WebSocket> => {
    const connected = once(sockets, 'connection', { signal: AbortSignal.timeout(5_000) });
    const args = image ? [
      'run', '--rm', '--name', resourcePrefix,
      '--mount', `type=volume,source=${volumes[0]},target=/workspace`,
      '--mount', `type=volume,source=${volumes[1]},target=/workspace-state`,
      ...['WORKSPACE_DIR', 'WORKSPACE_STATE_DIR', 'BACKEND_WS_URL', 'BACKEND_HTTP_URL',
        'RUN_ID', 'RUN_TOKEN', 'RUN_REFRESH_TOKEN', 'RUN_GENERATION', 'RUN_TOKEN_EXPIRES_AT'].flatMap(name => ['--env', name]),
      image,
    ] : [fileURLToPath(new URL('../index.js', import.meta.url))];
    const host = image ? 'host.docker.internal' : '127.0.0.1';
    child = spawn(image ? 'docker' : process.execPath, args, {
      env: {
        ...process.env,
        WORKSPACE_DIR: image ? '/workspace' : workspace,
        WORKSPACE_STATE_DIR: image ? '/workspace-state' : state,
        BACKEND_WS_URL: `ws://${host}:${port}/runner`,
        BACKEND_HTTP_URL: `http://${host}:${port}/api`,
        RUN_ID: 'durable-process-test',
        RUN_TOKEN: 'fixture-access',
        RUN_REFRESH_TOKEN: 'fixture-refresh',
        RUN_GENERATION: '1',
        RUN_TOKEN_EXPIRES_AT: new Date(Date.now() + 3_600_000).toISOString(),
      },
      stdio: 'ignore',
      windowsHide: true,
    });
    const [socket] = await connected;

    return socket;
  };
  const invoke = async (socket: WebSocket, request: ActionRequest): Promise<ActionResponse> => {
    const response = once(socket, 'message', { signal: AbortSignal.timeout(5_000) });
    socket.send(JSON.stringify(request));
    const [data] = await response;

    return JSON.parse(String(data));
  };
  const request = { id: 'stable-write', action: 'write_file', payload: { path: 'preserved.txt', content: 'original' } };
  const first = await start();
  assert.equal((await invoke(first, { id: 'nested', action: 'write_file', payload: { path: 'nested/marker', content: '' } })).success, true);
  assert.equal((await invoke(first, { id: 'cwd', action: 'cd', payload: { path: 'nested' } })).success, true);
  assert.equal((await invoke(first, request)).success, true);
  await stop();

  const restarted = await start();
  assert.equal((await invoke(restarted, request)).success, true);
  const conflict = await invoke(restarted, { ...request, payload: { path: 'preserved.txt', content: 'changed' } });
  assert.equal(conflict.error, 'command_id_conflict');
  const read = await invoke(restarted, { id: 'read-preserved', action: 'read_file', payload: { path: 'preserved.txt' } });
  assert.equal((read.payload as { content: string }).content, 'original');
  const inspected = await invoke(restarted, { id: 'inspect', action: 'command_status', payload: { commandId: request.id } });
  assert.equal((inspected.payload as { status: string }).status, 'completed');
});
