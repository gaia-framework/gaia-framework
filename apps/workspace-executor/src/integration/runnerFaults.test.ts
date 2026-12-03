import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ActionRequest, ActionResponse } from '@gaia-framework/action-executor-core';
import type { CommandRecord } from '../runtime/CommandJournal.js';

const image = process.env.WORKSPACE_EXECUTOR_TEST_IMAGE;
const options = { timeout: 60_000, skip: !image };
const execute = promisify(execFile);
const activeCommand: ActionRequest = {
  id: 'active-command', action: 'exec',
  payload: { async: true, command: 'echo effect >> effects.txt; echo ready; while [ ! -f release ]; do sleep 0.1; done; echo finished >> finished.txt' },
};

test('executor SIGKILL during an active command preserves uncertainty without replay', options, async context => {
  const fixture = await createFixture(context);
  const first = await fixture.start();
  await startActive(fixture, first);
  await fixture.kill();
  const replacement = await fixture.start();

  const state = await invoke(replacement, { id: 'inspect', action: 'command_status', payload: { commandId: activeCommand.id } });
  assert.equal((state.payload as { status: string }).status, 'outcome_unknown');
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await invoke(replacement, activeCommand)).error, 'command_outcome_unknown');
  }
  assert.equal((await invoke(replacement, { ...activeCommand, payload: { async: true, command: 'echo duplicate >> effects.txt' } })).error,
    'command_id_conflict');
  assert.equal(await fixture.read('/workspace/effects.txt'), 'effect\n');
  assert.equal(await fixture.exists('/workspace/finished.txt'), false);
  assert.equal((await fixture.record(activeCommand.id)).status, 'started');
});

test('socket loss around cancellation recovers the committed receipt without replay', options, async context => {
  const fixture = await createFixture(context);
  const first = await fixture.start();
  await startActive(fixture, first);
  const reconnected = await fixture.disconnect(first);
  const running = await invoke(reconnected, { id: 'still-running', action: 'command_status', payload: { commandId: activeCommand.id } });
  assert.equal((running.payload as { status: string }).status, 'running');
  const cancellation = { id: 'cancel-command', action: 'exec_cancel', payload: { commandId: activeCommand.id } };

  // Stop inbound reads before sending: acceptance is observed only through the independent volume read.
  reconnected.pause();
  reconnected.send(JSON.stringify(cancellation));
  const receipt = await fixture.completed(cancellation.id);
  const afterLoss = await fixture.disconnect(reconnected);
  const completed = await fixture.completed(activeCommand.id);
  assert.equal((completed.response?.payload as { cancelled: boolean }).cancelled, true);
  assert.equal(completed.response?.success, false);
  assert.deepEqual(withoutRunId(await invoke(afterLoss, cancellation)), receipt.response);
  const duplicate = await invoke(afterLoss, activeCommand);
  assert.deepEqual(withoutRunId(duplicate), completed.response);
  await fixture.release();
  await delay(250);
  assert.equal(await fixture.read('/workspace/effects.txt'), 'effect\n');
  assert.equal(await fixture.exists('/workspace/finished.txt'), false);

  await fixture.kill();
  const replacement = await fixture.start();
  assert.deepEqual(withoutRunId(await invoke(replacement, cancellation)), receipt.response);
  assert.deepEqual(await fixture.record(activeCommand.id), completed);
});

test('completion before a disconnected cancellation stays completed and is not executed twice', options, async context => {
  const fixture = await createFixture(context);
  const first = await fixture.start();
  await startActive(fixture, first);
  await fixture.release();
  const completed = await fixture.completed(activeCommand.id);
  assert.equal(completed.response?.success, true);
  assert.equal((completed.response?.payload as { cancelled: boolean }).cancelled, false);
  const reconnected = await fixture.disconnect(first);
  const cancellation = { id: 'late-cancel', action: 'exec_cancel', payload: { commandId: activeCommand.id } };
  const result = await invoke(reconnected, cancellation);
  assert.equal((result.payload as { status: string }).status, 'completed');
  assert.deepEqual((result.payload as { response: ActionResponse }).response, completed.response);
  await invoke(reconnected, cancellation);
  await invoke(reconnected, activeCommand);
  assert.deepEqual(await fixture.record(activeCommand.id), completed);
  assert.equal(await fixture.read('/workspace/effects.txt'), 'effect\n');
  assert.equal(await fixture.read('/workspace/finished.txt'), 'finished\n');
});

async function startActive(fixture: Awaited<ReturnType<typeof createFixture>>, socket: WebSocket): Promise<void> {
  const response = await invoke(socket, activeCommand);
  assert.equal((response.payload as { status: string }).status, 'running');
  await until(async () => await fixture.exists('/workspace/effects.txt'));
  assert.equal((await fixture.record(activeCommand.id)).status, 'started');
}

async function createFixture(context: TestContext) {
  const name = `gaia-runner-fault-${randomUUID()}`;
  const volumes = [`${name}-files`, `${name}-state`];
  const docker = async (...args: string[]) => (await execute('docker', args, { timeout: 15_000, windowsHide: true })).stdout;
  const server = createServer((_request, response) => response.writeHead(404).end());
  const sockets = new WebSocketServer({ server });
  const createdVolumes: string[] = [];
  context.after(async () => {
    try {
      const owned = (await docker('ps', '-aq', '--filter', `label=gaia.runner-fault=${name}`)).trim();
      if (owned) await docker('rm', '--force', name);
    } finally {
      for (const socket of sockets.clients) socket.terminate();
      await new Promise<void>(resolve => sockets.close(() => resolve()));
      await new Promise<void>(resolve => server.close(() => resolve()));
      for (const volume of createdVolumes) await docker('volume', 'rm', volume);
    }
    assert.equal((await docker('ps', '-aq', '--filter', `label=gaia.runner-fault=${name}`)).trim(), '');
    assert.equal((await docker('volume', 'ls', '-q', '--filter', `label=gaia.runner-fault=${name}`)).trim(), '');
  });
  server.listen(0, '0.0.0.0');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  for (const volume of volumes) {
    await docker('volume', 'create', '--label', `gaia.runner-fault=${name}`, volume);
    createdVolumes.push(volume);
  }
  const connection = async (): Promise<WebSocket> => {
    const [socket] = await once(sockets, 'connection', { signal: AbortSignal.timeout(10_000) });
    return socket;
  };
  const read = (filename: string) => docker('exec', name, 'cat', filename);
  const filename = (id: string) => `/workspace-state/commands/${createHash('sha256').update(id).digest('hex')}.json`;
  const record = async (id: string): Promise<CommandRecord> =>
    JSON.parse(await read(filename(id)));
  return {
    read, record,
    async exists(filename: string): Promise<boolean> {
      return (await docker('exec', name, 'sh', '-c', 'if test -f "$1"; then echo yes; fi', 'fixture', filename)).trim() === 'yes';
    },
    async start(): Promise<WebSocket> {
      const connected = connection();
      void connected.catch(() => undefined);
      await docker('run', '--detach', '--name', name, '--label', `gaia.runner-fault=${name}`,
        '--add-host', 'host.docker.internal:host-gateway',
        '--mount', `type=volume,source=${volumes[0]},target=/workspace`,
        '--mount', `type=volume,source=${volumes[1]},target=/workspace-state`,
        ...Object.entries({ WORKSPACE_DIR: '/workspace', WORKSPACE_STATE_DIR: '/workspace-state',
          BACKEND_WS_URL: `ws://host.docker.internal:${port}/runner`, BACKEND_HTTP_URL: `http://host.docker.internal:${port}/api`,
          RUN_ID: name, RUN_TOKEN: 'fixture-access', RUN_REFRESH_TOKEN: 'fixture-refresh', RUN_GENERATION: '1',
          RUN_TOKEN_EXPIRES_AT: new Date(Date.now() + 3_600_000).toISOString(),
        }).flatMap(([key, value]) => ['--env', `${key}=${value}`]), image!);
      return connected;
    },
    async kill(): Promise<void> {
      await docker('kill', '--signal', 'KILL', name);
      assert.equal((await docker('inspect', '--format', '{{.State.ExitCode}}', name)).trim(), '137');
      await docker('rm', name);
    },
    async disconnect(socket: WebSocket): Promise<WebSocket> {
      const connected = connection();
      socket.terminate();
      return connected;
    },
    async completed(id: string): Promise<CommandRecord> {
      await until(async () => {
        const raw = await docker('exec', name, 'sh', '-c', 'if test -f "$1"; then cat "$1"; fi', 'fixture', filename(id));
        try {
          return raw.length > 0 && (JSON.parse(raw) as CommandRecord).status === 'completed';
        } catch (error) {
          // The initial exclusive claim may still be writing; completed records are atomically renamed.
          if (error instanceof SyntaxError) return false;
          throw error;
        }
      });
      return record(id);
    },
    async release(): Promise<void> { await docker('exec', name, 'touch', '/workspace/release'); },
  };
}

async function invoke(socket: WebSocket, request: ActionRequest): Promise<ActionResponse> {
  const response = once(socket, 'message', { signal: AbortSignal.timeout(5_000) });
  socket.send(JSON.stringify(request));
  const [data] = await response;
  const value = JSON.parse(String(data)) as ActionResponse;
  assert.equal(value.id, request.id);
  return value;
}

function withoutRunId(response: ActionResponse): ActionResponse {
  const { runId: _runId, ...value } = response as ActionResponse & { runId?: string };
  return value;
}

async function until(predicate: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!await predicate()) {
    assert.ok(Date.now() < deadline, 'Timed out waiting for the durable command state');
    await delay(50);
  }
}
