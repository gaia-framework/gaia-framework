import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, rm, stat, writeFile, chmod, readdir } from 'node:fs/promises';
import { connect } from 'node:net';
import { dirname } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { ActionRequest, ActionResponse } from '@gaia-framework/action-executor-core';
import { PrivateX11Display } from './PrivateX11Display.js';
import { WorkloadRuntime } from '../WorkloadRuntime.js';
import { WorkloadActionClient } from '../../transport/WorkloadActionClient.js';

const execute = promisify(execFile);
const options = { skip: process.platform !== 'linux' || process.env.GAIA_RUN_PRIVATE_X11_ACCEPTANCE !== 'true', timeout: 30_000 };

// Opt-in only in a disposable workload container: this suite owns display :99 and /workspace.
test('private display requires its own cookie, refuses TCP and removes temporary authority on normal stop', options, async () => {
  await assertSharedRuntimeRefused();
  const display = new PrivateX11Display(() => assert.fail('Unexpected display exit'));
  const environment = await display.start();
  try {
    assert.equal((await stat(environment.XAUTHORITY!)).mode & 0o777, 0o600);
    assert.equal((await stat(dirname(environment.XAUTHORITY!))).mode & 0o777, 0o700);
    const result = await execute('/usr/bin/xdpyinfo', [], { env: { ...process.env, ...environment } });
    assert.match(result.stdout, /1280x800/);
    await assert.rejects(execute('/usr/bin/xdpyinfo', [], { env: { ...process.env, ...environment, XAUTHORITY: '/dev/null' } }));
    await assertTcpRefused();
  } finally { await display.stop(); }
  await assert.rejects(stat(dirname(environment.XAUTHORITY!)), { code: 'ENOENT' });
  await display.stop();
});

async function assertSharedRuntimeRefused(): Promise<void> {
  const before = await readdir('/run/gaia-display');
  try {
    await chmod('/run/gaia-display', 0o777);
    await assert.rejects(new PrivateX11Display(() => { }).start(), /unavailable/);
    assert.deepEqual(await readdir('/run/gaia-display'), before);
  } finally { await chmod('/run/gaia-display', 0o700); }
}

test('a second display fails without adopting or killing the existing display', options, async () => {
  const first = new PrivateX11Display(() => assert.fail('First display was replaced'));
  const environment = await first.start();
  try {
    const second = new PrivateX11Display(() => { });
    await assert.rejects(second.start(), /unavailable/);
    await second.stop();
    assert.match((await execute('/usr/bin/xdpyinfo', [], { env: { ...process.env, ...environment } })).stdout, /1280x800/);
  } finally { await first.stop(); }
});

test('unexpected display loss is reported once and is not automatically restarted', options, async () => {
  let failures = 0;
  const display = new PrivateX11Display(() => { failures++; });
  await display.start();
  const children = (await readFile(`/proc/self/task/${process.pid}/children`, 'utf8')).trim().split(/\s+/);
  const candidates: number[] = [];
  for (const candidate of children) {
    if ((await readFile(`/proc/${candidate}/cmdline`, 'utf8')).startsWith('/usr/bin/Xvfb\0')) candidates.push(Number(candidate));
  }
  assert.equal(candidates.length, 1);
  process.kill(candidates[0], 'SIGKILL');
  for (let attempt = 0; attempt < 100 && failures === 0; attempt++) await delay(10);
  assert.equal(failures, 1);
  await display.stop();
  assert.throws(() => process.kill(candidates[0], 0), { code: 'ESRCH' });
});

test('real workload action transport delivers display info, pointer, text and screenshot without a display network port', options, async () => {
  const binding = { workspaceId: 'c6d51699-b3db-4c15-9c7f-9c351431711a', generation: 1 };
  const runtime = new WorkloadRuntime(binding, true);
  await runtime.start();
  const client = new WorkloadActionClient('/run/gaia-action/action.sock', binding);
  const terminal = spawn('/usr/bin/xterm', ['-title', 'GAIA-private-display-test', '-geometry', '80x24+0+0', '-e',
    '/bin/sh', '-c', 'IFS= read -r line; printf "%s" "$line" > /workspace/gui-input.txt'], { stdio: 'ignore' });
  const terminalClosed = once(terminal, 'close');
  try {
    const window = await terminalWindow();
    await execute('/usr/bin/xdotool', ['windowfocus', '--sync', window]);
    const invoke = (action: string, payload: unknown = {}) => invokeAction(client, { id: action, action, payload });
    const info = await invoke('gui_display_info');
    assert.equal((info.payload as { width: number }).width, 1280);
    assert.equal((info.payload as { height: number }).height, 800);
    await invoke('gui_move', { x: 30, y: 30 });
    await invoke('gui_click', { x: 30, y: 30 });
    const screenshot = await invoke('gui_screenshot');
    const bytes = Buffer.from((screenshot.payload as { image: string }).image, 'base64');
    assert.deepEqual(bytes.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    await writeFile('/workspace/gui-qualification.png', bytes);
    await invoke('gui_type', { text: 'workload-owned GUI bytes' });
    await invoke('gui_keypress', { keys: ['Return'] });
    await terminalClosed;
    assert.equal(await readFile('/workspace/gui-input.txt', 'utf8'), 'workload-owned GUI bytes');
    await assertTcpRefused();
  } finally {
    client.close();
    if (terminal.exitCode === null && terminal.signalCode === null) terminal.kill('SIGTERM');
    await terminalClosed;
    await runtime.stop();
    await rm('/run/gaia-action/action.sock', { force: true });
  }
});

async function terminalWindow(): Promise<string> {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { return (await execute('/usr/bin/xdotool', ['search', '--onlyvisible', '--name', '^GAIA-private-display-test$'])).stdout.trim(); }
    catch { await delay(20); }
  }
  throw new Error('Test terminal did not appear');
}

async function invokeAction(client: WorkloadActionClient, request: ActionRequest): Promise<ActionResponse> {
  let response: ActionResponse | undefined;
  await client.handleMessage(request, { env: { rootDir: '/workspace' }, sendResp: value => { response = value; } });
  assert(response?.success, response?.error);
  return response;
}

async function assertTcpRefused(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port: 6099 });
    socket.once('error', error => {
      socket.destroy();
      if ((error as NodeJS.ErrnoException).code === 'ECONNREFUSED') resolve(); else reject(error);
    });
    socket.once('connect', () => {
      socket.destroy();
      reject(new Error('Private display exposed a TCP port'));
    });
    socket.setTimeout(1000, () => {
      socket.destroy();
      reject(new Error('Display TCP check timed out'));
    });
  });
}
