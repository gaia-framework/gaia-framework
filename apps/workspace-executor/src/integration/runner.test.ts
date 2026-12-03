import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ActionResponse } from '@gaia-framework/action-executor-core';

interface Upload {
  url?: string;
  authorization?: string;
  hash?: string;
  body: Buffer;
}

interface RunnerReply extends ActionResponse<Record<string, unknown>> {
  runId: string;
}

const run = promisify(execFile);

async function startRunner(context: TestContext) {
  const tempRoot = await realpath(tmpdir());
  const fixtureRoot = await mkdtemp(path.join(tempRoot, 'gaia-workspace-runner-'));
  const workspace = path.join(fixtureRoot, 'workspace');
  let stopChild = async () => {};
  let stopServer = async () => {};
  context.after(async () => {
    await stopChild();
    await stopServer();
    assert.equal(path.dirname(fixtureRoot), tempRoot);
    assert.ok(path.basename(fixtureRoot).startsWith('gaia-workspace-runner-'));

    await rm(fixtureRoot, { recursive: true, force: true });
  });
  await mkdir(path.join(workspace, 'nested'), { recursive: true });
  await writeFile(path.join(fixtureRoot, 'outside.txt'), 'must not be read');

  const token = randomBytes(24).toString('hex');
  const image = process.env.WORKSPACE_EXECUTOR_TEST_IMAGE;
  const containerName = `gaia-workspace-test-${randomBytes(8).toString('hex')}`;
  const runnerRoot = image ? '/workspace' : workspace;
  const runnerPaths = image ? path.posix : path;
  const runId = 'transport-test-run';
  const uploads: Upload[] = [];
  const server = createServer(async (request, response) => {
    if (request.url !== `/api/v1/workspaces/runs/${runId}/artifacts`) {
      response.writeHead(404).end();
      return;
    }

    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401).end();
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    uploads.push({
      url: request.url,
      authorization: request.headers.authorization,
      hash: String(request.headers['x-gaia-artifact-sha256']),
      body: Buffer.concat(chunks),
    });
    response.writeHead(201, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ mediaId: 'fixture-media', path: 'artifacts/result.txt' }));
  });
  const sockets = new WebSocketServer({
    server,
    path: '/runner',
    verifyClient: (info: { req: IncomingMessage }) => info.req.headers.authorization === `Bearer ${token}`,
  });
  stopServer = async () => {
    for (const socket of sockets.clients) socket.terminate();
    await new Promise<void>(resolve => sockets.close(() => resolve()));
    if (server.listening) {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  };
  server.listen(0, image ? '0.0.0.0' : '127.0.0.1');
  await once(server, 'listening');
  const address = server.address() as AddressInfo;
  const connection = once(sockets, 'connection', { signal: AbortSignal.timeout(15_000) });
  const callbackHost = image ? 'host.docker.internal' : '127.0.0.1';
  const args = image ? [
    'run', '--rm', '--name', containerName,
    '--mount', `type=bind,source=${workspace},target=/workspace`,
    '--env', 'RUN_ID', '--env', 'RUN_TOKEN', '--env', 'WORKSPACE_DIR',
    '--env', 'BACKEND_WS_URL', '--env', 'BACKEND_HTTP_URL', image,
  ] : [fileURLToPath(new URL('../index.js', import.meta.url))];
  const child = spawn(image ? 'docker' : process.execPath, args, {
    env: {
      ...process.env,
      WORKSPACE_DIR: runnerRoot,
      BACKEND_WS_URL: `ws://${callbackHost}:${address.port}/runner`,
      BACKEND_HTTP_URL: `http://${callbackHost}:${address.port}/api/v1`,
      RUN_ID: runId,
      RUN_TOKEN: token,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output = (output + String(chunk)).slice(-4000); });
  child.stderr.on('data', chunk => { output = (output + String(chunk)).slice(-4000); });
  stopChild = async () => {
    if (image && child.pid) {
      assert.ok(containerName.startsWith('gaia-workspace-test-'));
      await run('docker', ['rm', '--force', containerName]).catch(error => {
        if (!String(error.stderr).includes('No such container')) throw error;
      });
    }
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit');
      child.kill();
      await stopped;
    }
  };

  const [socket, request] = await Promise.race([
    connection,
    once(child, 'exit').then(() => { throw new Error(`Runner exited before connecting: ${output}`); }),
  ]);
  assert.equal(request.headers.authorization, `Bearer ${token}`, output);

  return {
    socket: socket as WebSocket,
    nested: runnerPaths.join(runnerRoot, 'nested'),
    outside: runnerPaths.resolve(runnerRoot, '..', 'outside.txt'),
    outsideDirectory: runnerPaths.dirname(runnerRoot),
    shellPwd: image || process.platform !== 'win32' ? 'pwd' : 'cd',
    uploads, runId, token,
  };
}

async function invoke(socket: WebSocket, action: string, payload: unknown = {}): Promise<RunnerReply> {
  const response = once(socket, 'message', { signal: AbortSignal.timeout(10_000) });
  const id = randomBytes(8).toString('hex');
  socket.send(JSON.stringify({ id, action, payload }));
  const [message] = await response;
  const result = JSON.parse(String(message)) as RunnerReply;
  assert.equal(result.id, id);
  assert.equal(result.action, action);

  return result;
}

test('compiled runner preserves working directory across file and shell commands', { timeout: 30_000 }, async context => {
  const runner = await startRunner(context);
  const nested = runner.nested;

  assert.equal((await invoke(runner.socket, 'cd', { path: 'nested' })).success, true);
  const directory = await invoke(runner.socket, 'get_current_working_directory');
  assert.equal(directory.runId, runner.runId);
  assert.equal(directory.payload?.cwd, nested);

  assert.equal((await invoke(runner.socket, 'write_file', { path: 'hello.txt', content: 'hello' })).success, true);
  const file = await invoke(runner.socket, 'read_file', { path: 'hello.txt' });
  assert.equal(file.payload?.content, 'hello');

  assert.equal((await invoke(runner.socket, 'move_file', {
    sourcePath: 'hello.txt',
    destinationPath: 'moved/hello.txt',
  })).success, true);
  assert.equal((await invoke(runner.socket, 'read_file', { path: 'hello.txt' })).success, false);
  assert.equal((await invoke(runner.socket, 'read_file', { path: 'moved/hello.txt' })).payload?.content, 'hello');
  assert.equal((await invoke(runner.socket, 'delete_file', { path: 'moved/hello.txt' })).success, true);
  assert.equal((await invoke(runner.socket, 'read_file', { path: 'moved/hello.txt' })).success, false);

  const shell = await invoke(runner.socket, 'exec', { command: runner.shellPwd });
  assert.equal(shell.success, true, shell.error);
  assert.equal(String(shell.payload?.stdout).trim(), nested);

  const outside = await invoke(runner.socket, 'read_file', { path: runner.outside });
  assert.equal(outside.success, false);
  assert.match(outside.error ?? '', /escapes/);
  assert.equal((await invoke(runner.socket, 'delete_file', { path: runner.outside })).success, false);
  assert.equal((await invoke(runner.socket, 'move_file', {
    sourcePath: runner.outside,
    destinationPath: 'outside.txt',
  })).success, false);
  assert.equal((await invoke(runner.socket, 'cd', { path: runner.outsideDirectory })).success, false);
  assert.equal((await invoke(runner.socket, 'get_current_working_directory')).payload?.cwd, nested);
  const unknown = await invoke(runner.socket, 'not_an_action');
  assert.equal(unknown.success, false);
});

test('compiled runner streams artifact bytes and Run authority over a real HTTP callback', { timeout: 30_000 }, async context => {
  const runner = await startRunner(context);
  const content = 'A disposable workspace deliverable.\n';
  const malformed = once(runner.socket, 'message', { signal: AbortSignal.timeout(10_000) });
  runner.socket.send('invalid JSON');
  assert.deepEqual(JSON.parse(String((await malformed)[0])), { error: 'Invalid JSON' });

  const invalidEnvelopes = [
    null, [], 1, 'text', {},
    { id: 'missing-action' },
    { action: 'exec' },
    { id: '', action: 'exec' },
    { id: 'bad-action', action: 42 },
  ];

  for (const envelope of invalidEnvelopes) {
    const rejected = once(runner.socket, 'message', { signal: AbortSignal.timeout(10_000) });
    runner.socket.send(JSON.stringify(envelope));
    assert.deepEqual(JSON.parse(String((await rejected)[0])), { error: 'Invalid action request' });
  }

  const write = await invoke(runner.socket, 'write_file', { path: 'artifacts/result.txt', content });
  assert.equal(write.success, true);

  const result = await invoke(runner.socket, 'publish_artifacts', { artifacts: [{ path: 'artifacts/result.txt' }] });
  assert.equal(result.success, true);
  assert.equal(runner.uploads.length, 1);
  assert.equal(runner.uploads[0].url, `/api/v1/workspaces/runs/${runner.runId}/artifacts`);
  assert.equal(runner.uploads[0].authorization, `Bearer ${runner.token}`);
  assert.equal(runner.uploads[0].body.toString(), content);
  assert.equal(runner.uploads[0].hash, createHash('sha256').update(content).digest('hex'));
  assert.deepEqual(result.payload?.artifacts, [{ mediaId: 'fixture-media', path: 'artifacts/result.txt' }]);
});
