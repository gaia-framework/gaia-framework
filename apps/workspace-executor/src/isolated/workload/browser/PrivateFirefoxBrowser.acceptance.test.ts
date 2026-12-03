import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { chmod, readFile, readdir, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import type { ActionResponse } from '@gaia-framework/action-executor-core';
import { PrivateFirefoxBrowser } from './PrivateFirefoxBrowser.js';
import { WorkloadRuntime } from '../WorkloadRuntime.js';
import { WorkloadActionClient } from '../../transport/WorkloadActionClient.js';

const execute = promisify(execFile);
const options = { skip: process.platform !== 'linux' || process.env.GAIA_RUN_PRIVATE_BROWSER_ACCEPTANCE !== 'true', timeout: 90_000 };
const profile = '/workspace-home/.gaia-browser';
const binding = { workspaceId: '9c8a6402-5ff8-4821-b772-554815f28023', generation: 1 };

// A fresh disposable container owns this retained home, display and action socket.
test('browser refuses shared or aliased retained home before creating a browser process', options, async () => {
  await chmod('/workspace-home', 0o777);
  try { await assert.rejects(new PrivateFirefoxBrowser(() => { }).start(), /unavailable/); }
  finally { await chmod('/workspace-home', 0o700); }
  await symlink('/tmp', profile);
  try { await assert.rejects(new PrivateFirefoxBrowser(() => { }).start(), /unavailable/); }
  finally { await rm(profile); }
  assert.deepEqual(await browserProcesses(), []);
});

test('actual private browser preserves site state across normal restart and receives only Unix GUI actions', options, async () => {
  const observations: Array<{ previous: string | null; typed?: string; fillsDisplay?: boolean; focusTarget?: { x: number; y: number }; target?: { x: number; y: number } }> = [];
  let focused = 0;
  let hovered = false;
  let visit = '/initial/';
  const served: string[] = [];
  const server = createServer((request, response) => {
    if (request.method === 'POST') {
      let body = '';
      request.on('data', bytes => {
        body += bytes;
        if (body.length > 4096) request.destroy();
      });
      request.on('end', () => {
        const value = JSON.parse(body);
        if (request.url === visit + 'hovered') hovered = value.hovered === true;
        else if (request.url === visit + 'focused') { if (value.focused === true) focused++; }
        else if (request.url === visit + 'observed' || request.url === visit + 'typed') observations.push(value);
        else {
          response.writeHead(404).end();
          return;
        }
        response.end('ok');
      });
      return;
    }
    if (request.method !== 'GET' || request.url !== visit) {
      response.writeHead(404).end();
      return;
    }
    served.push(visit);
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', 'text/html');
    response.end(`<!doctype html><title>GAIA private browser</title><input id="entry" style="position:fixed;left:16px;bottom:32px" autofocus><script>
      const previous = localStorage.getItem('gaia-qualified'); localStorage.setItem('gaia-qualified', 'retained browser bytes');
      const entry = document.querySelector('input');
      requestAnimationFrame(() => { entry.focus(); requestAnimationFrame(() => {
        const rect = entry.getBoundingClientRect();
        const target = {x:Math.round(mozInnerScreenX + rect.x + 10),y:Math.round(mozInnerScreenY + rect.y + rect.height / 2)};
        const focusTarget = {x:Math.round(mozInnerScreenX + rect.x + rect.width * 0.75),y:target.y};
        fetch('observed', {method:'POST',body:JSON.stringify({previous,target,focusTarget,fillsDisplay:outerWidth === screen.width && outerHeight === screen.height})});
      }); });
      entry.onpointerenter = event => fetch('hovered', {method:'POST',body:JSON.stringify({hovered:event.isTrusted})});
      entry.onmouseup = () => fetch('focused', {method:'POST',body:JSON.stringify({focused:document.activeElement === entry})});
      document.querySelector('input').onkeydown = event => { if(event.key === 'Enter')
        fetch('typed', {method:'POST',body:JSON.stringify({previous,typed:event.target.value})}); };
      </script>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    await browserSession(origin + visit, async invoke => {
      await waitFor(() => observations.length === 1);
      assert.equal(observations[0].previous, null);
      assert.equal(observations[0].fillsDisplay, true);
      const target = observations[0].target;
      assert(target && target.x >= 0 && target.x < 1280 && target.y >= 0 && target.y < 800);
      const screenshot = await invoke('gui_screenshot');
      const bytes = Buffer.from((screenshot.payload as { image: string }).image, 'base64');
      assert.deepEqual(bytes.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      await writeFile('/workspace/browser-qualification.png', bytes);
      // The focus click and the native double-click must start distinct mouse gestures.
      const focusTarget = observations[0].focusTarget;
      assert(focusTarget && focusTarget.x > target.x && focusTarget.x < 1280 && focusTarget.y === target.y);
      await invoke('gui_move', focusTarget);
      await waitFor(() => hovered);
      await invoke('gui_click', focusTarget);
      await waitFor(() => focused === 1);
      await invoke('gui_type', { text: 'original browser input bytes' });
      await invoke('gui_keypress', { keys: ['Return'] });
      await waitFor(() => observations.length === 2);
      assert.equal(observations[1].typed, 'original browser input bytes');

      await invoke('gui_double_click', target);
      await invoke('gui_type', { text: 'changed' });
      await invoke('gui_keypress', { keys: ['Return'] });
      await waitFor(() => observations.length === 3);
      assert.equal(observations[2].typed, 'changed browser input bytes');

      await invoke('gui_keypress', { keys: ['ctrl', 'a'] });
      await invoke('gui_type', { text: 'selected and replaced' });
      await invoke('gui_keypress', { keys: ['Return'] });
      await waitFor(() => observations.length === 4);
      assert.equal(observations[3].typed, 'selected and replaced');
    });
    // A restored copy of the first page can report again during Firefox startup.
    visit = '/reopened/';
    await browserSession(origin + visit, async () => {
      await waitFor(() => observations.length === 5);
      assert.equal(observations[4].previous, 'retained browser bytes');
      assert.equal((await stat(profile)).mode & 0o777, 0o700);
    });
  } finally {
    await writeFile('/workspace/browser-observations.json', JSON.stringify({ served, observations, focused }, null, 2));
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('unexpected browser loss drains the action endpoint without restarting the browser or clearing its profile', options, async () => {
  const runtime = new WorkloadRuntime(binding, true, true);
  const originalExitCode = process.exitCode;
  await runtime.start();
  try {
    const processes = await browserProcesses();
    const parent = originalBrowserParent(processes);
    const focused = (await execute('/usr/bin/xdotool', ['getwindowfocus'])).stdout.trim();
    assert.equal((await execute('/usr/bin/xdotool', ['getwindowpid', focused])).stdout.trim(), String(parent.pid));
    process.kill(parent.pid, 'SIGKILL');
    await waitFor(() => process.exitCode === 1);
    await runtime.stop();
    await waitFor(async () => (await browserProcesses()).length === 0);
    assert((await stat(profile)).isDirectory(), 'Unexpected loss must retain browser state');
  } finally {
    await runtime.stop();
    process.exitCode = originalExitCode;
    await rm('/run/gaia-action/action.sock', { force: true });
  }
});

test('normal packaged workload entrypoint starts its explicit browser and drains the browser process group on SIGTERM', options, async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../main.js', import.meta.url))], {
    env: {
      ...process.env, GAIA_ISOLATED_WORKLOAD: 'true', GAIA_WORKSPACE_ID: binding.workspaceId,
      GAIA_WORKSPACE_GENERATION: '2', GAIA_WORKLOAD_GUI: 'true', GAIA_WORKLOAD_BROWSER: 'true'
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  try {
    await new Promise<void>((resolve, reject) => {
      let output = '';
      child.stdout.on('data', bytes => {
        output += bytes;
        if (output.includes('Isolated workload action service ready')) resolve();
        if (output.length > 4096) reject(new Error('Unexpected startup output'));
      });
      child.once('error', reject);
      child.once('close', () => reject(new Error('Browser workload exited before readiness')));
    });
    assert((await browserProcesses()).length > 0);
    child.kill('SIGTERM');
    const [code, signal] = await closed;
    assert.equal(code, 0);
    assert.equal(signal, null);
    assert.deepEqual(await browserProcesses(), []);
    await writeFile('/workspace/browser-entrypoint.json', JSON.stringify({ pid: child.pid, code, signal, browserProcesses: [] }));
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await closed;
    await rm('/run/gaia-action/action.sock', { force: true });
  }
});

async function browserSession(url: string, exercise: (invoke: ReturnType<typeof actions>) => Promise<void>): Promise<void> {
  const runtime = new WorkloadRuntime(binding, true, true);
  await runtime.start();
  const client = new WorkloadActionClient('/run/gaia-action/action.sock', binding), invoke = actions(client);
  try {
    const processes = await browserProcesses();
    assert(processes.length > 0);
    assert(processes.every(item => !/--(?:no-sandbox|remote-debugging|marionette)/.test(item.command)));
    const parent = originalBrowserParent(processes);
    const windows = (await execute('/usr/bin/xdotool', ['search', '--all', '--onlyvisible', '--pid', String(parent.pid)]))
      .stdout.trim().split('\n');
    assert.equal(windows.length, 1, 'The original parent must have one visible window');
    const window = windows[0];
    assert.match(window, /^[1-9]\d*$/);
    assert.equal((await execute('/usr/bin/xdotool', ['getwindowpid', window])).stdout.trim(), String(parent.pid));
    assert.equal((await execute('/usr/bin/xdotool', ['getwindowfocus'])).stdout.trim(), window);
    await execute('/usr/bin/xdotool', ['windowfocus', '--sync', window]);
    // A native tab change has an observable title; the location shortcut alone has no completion signal.
    await invoke('gui_keypress', { keys: ['ctrl', 't'] });
    await waitFor(async () => {
      const { stdout } = await execute('/usr/bin/xdotool', ['getwindowname', window]);
      return /^(?:New Tab — )?Mozilla Firefox$/.test(stdout.trim());
    });
    assert.equal((await execute('/usr/bin/xdotool', ['getwindowpid', window])).stdout.trim(), String(parent.pid));
    assert.equal((await execute('/usr/bin/xdotool', ['getwindowfocus'])).stdout.trim(), window);
    await invoke('gui_keypress', { keys: ['ctrl', 'l'] });
    await invoke('gui_type', { text: url });
    await invoke('gui_keypress', { keys: ['Return'] });
    try {
      await exercise(invoke);
    } catch (error) {
      // This private acceptance fixture contains only the synthetic page and its test inputs.
      const screenshot = await invoke('gui_screenshot').catch(() => undefined);
      if (screenshot?.payload) {
        const { image } = screenshot.payload as { image: string };
        await writeFile('/workspace/browser-failure.png', Buffer.from(image, 'base64')).catch(() => { });
      }
      throw error;
    }
    await writeFile('/workspace/browser-processes.json', JSON.stringify(processes, null, 2));
  } finally {
    client.close();
    await runtime.stop();
    await waitFor(async () => (await browserProcesses()).length === 0);
    await rm('/run/gaia-action/action.sock', { force: true });
  }
}

function actions(client: WorkloadActionClient) {
  return async (action: string, payload: unknown = {}): Promise<ActionResponse> => {
    let response: ActionResponse | undefined;
    await client.handleMessage({ id: randomUUID(), action, payload },
      { env: { rootDir: '/workspace' }, sendResp: value => { response = value; } });
    assert(response?.success, response?.error);
    return response;
  };
}

function originalBrowserParent(processes: Array<{ pid: number; command: string }>) {
  const parents = processes.filter(item => item.command.includes('--profile /workspace-home/.gaia-browser ')
    && item.command.includes('--new-window ') && !item.command.includes('-contentproc'));
  assert.equal(parents.length, 1, 'The original profile must have one owned Firefox parent');
  return parents[0];
}

async function browserProcesses(): Promise<Array<{ pid: number; command: string }>> {
  const observed = await Promise.all((await readdir('/proc')).filter(name => /^\d+$/.test(name)).map(async pid => {
    try {
      if (!(await readlink(`/proc/${pid}/exe`)).includes('/firefox-esr')) return undefined;
      return { pid: Number(pid), command: (await readFile(`/proc/${pid}/cmdline`, 'utf8')).replaceAll('\0', ' ') };
    } catch { return undefined; }
  }));
  return observed.filter((item): item is { pid: number; command: string } => item !== undefined);
}

async function waitFor(predicate: () => boolean | Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await predicate()) return;
    await delay(50);
  }
  throw new Error('Browser condition was not observed');
}
