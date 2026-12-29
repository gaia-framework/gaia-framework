import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, realpath, rmdir } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';

// Loopback only. Use the real tray supervisor and its adjacent SEA without enrollment.
const binaryName = 'Gaia.Agent.Tray.exe';
const executable = await realpath(
  process.argv[2] ?? path.join(import.meta.dirname, '../bin/Release/net10.0-windows/win-x64/publish', binaryName),
);
assert.equal(path.basename(executable), binaryName, 'Expected a published Windows tray executable');

const counts = { budget: 0, disconnect: 0, revoked: 0, denied: 0, workspace: 0, migrate: 0, mismatch: 0 };
const previous = '41c576ca-01b5-4798-a134-2160509b454e';
type Scenario = keyof typeof counts;

function isScenario(value: string | null | undefined): value is Scenario {
  return !!value && Object.hasOwn(counts, value);
}

function hello(text: string) {
  const message: unknown = JSON.parse(text);
  if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'local_agent_hello') {
    return;
  }

  assert.ok('payload' in message && message.payload && typeof message.payload === 'object');
  const payload = message.payload;
  return {
    deviceId: 'deviceId' in payload ? payload.deviceId : undefined,
    actions: 'supportedActions' in payload ? payload.supportedActions : undefined,
  };
}

const server = http.createServer((req, res) => {
  const scenario = req.headers.authorization?.match(/^Bearer gdk_test_(\w+)$/)?.[1];
  if (req.method !== 'POST' || !isScenario(scenario)) {
    res.writeHead(401).end();
    return;
  }
  if (req.url === '/api/v1/sessions/local-agent') {
    counts[scenario]++;
    res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ sessionId: scenario }));
  } else if (req.url === '/api/v1/sessions/local-agent/verify') {
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ access_token: 'local-test-only' }));
  } else res.writeHead(404).end();
});
const sockets = new WebSocketServer({ server, path: '/local-agent' });
const actions: string[][] = [];
sockets.on('connection', (socket, request) => {
  socket.on('error', () => {});
  const scenario = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams.get('sessionId');
  if (!isScenario(scenario)) {
    socket.close(1008, 'Unknown scenario');
    return;
  }

  socket.on('message', (data) => {
    const message = hello(data.toString());
    if (!message) return;
    if (scenario === 'workspace') {
      assert.ok(Array.isArray(message.actions) && message.actions.every((item) => typeof item === 'string'));
      actions.push(message.actions);
    }
    if (scenario === 'migrate' || scenario === 'mismatch') assert.equal(message.deviceId, previous);
    socket.send(
      JSON.stringify({
        type: 'local_agent_device_registered',
        payload: { deviceId: scenario === 'migrate' ? previous : 'test-only' },
      }),
    );
    if (scenario === 'revoked' || scenario === 'denied') {
      const reason = scenario === 'revoked' ? 'Device revoked' : 'Permission denied';
      socket.send(JSON.stringify({ type: 'error', data: reason }));
    }
  });
});
const root = tmpdir();
assert.ok(path.isAbsolute(root), 'Tray smoke requires an absolute temporary directory');
const scratch = await mkdtemp(path.join(root, 'gaia-tray-'));
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const child = spawn(executable, ['--self-test-restart', String(address.port)], {
    timeout: 120_000,
    windowsHide: true,
    stdio: 'ignore',
    env: {
      SystemRoot: process.env.SystemRoot,
      TEMP: scratch,
      TMP: scratch,
      USERPROFILE: process.env.USERPROFILE,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
      APPDATA: process.env.APPDATA,
    },
  });
  const [exit] = await once(child, 'exit');
  assert.equal(exit, 0, 'Supervisor smoke failed with code ' + exit + ' after ' + JSON.stringify(counts));
  assert.deepEqual(counts, {
    budget: 4,
    disconnect: 1,
    revoked: 1,
    denied: 1,
    workspace: 2,
    migrate: 1,
    mismatch: 1,
  });
  assert.deepEqual(actions, [['local_agent_code_workspace'], ['local_agent_code_workspace']]);
  console.log(
    'PASS bounded restarts, explicit disconnect, revocation, permission denial, unchanged Code-only restart, stale grant refusal, legacy identity pinning and mismatch denial',
  );
} finally {
  for (const socket of sockets.clients) socket.terminate();
  sockets.close();
  server.close();
  await rmdir(scratch);
}
