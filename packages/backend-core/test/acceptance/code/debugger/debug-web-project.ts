import { snapshot } from './snapshot.ts';
import { hostExecutable } from '@gaia-framework/action-executor-core/checkout';
// A real loopback API is reachable only through the operator's exact GET rule.
// No host network or credentials enter the disposable app.
import { DebugSession } from '@gaia-framework/action-executor-core/debug';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mock } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

const authenticated = process.argv.includes('--authenticated');
const serviceScope = { sessionId: 'fixture', owner: 'test' };
const fixtureToken = 'short-lived-browser-fixture';
if (authenticated) process.env.GAIA_CODE_BROWSER_TOKEN_FIXTURE = fixtureToken;
const calls: { method?: string; path?: string; authorization?: string; cookie?: string }[] = [];
const api = createServer((req, res) => {
  calls.push({
    method: req.method,
    path: req.url,
    authorization: req.headers.authorization,
    cookie: req.headers.cookie,
  });
  if (authenticated && req.headers.authorization !== 'Bearer ' + fixtureToken) {
    res.writeHead(401);
    return res.end();
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ count: calls.length + 2 }));
});
const debug = new DebugSession();
const root = mkdtempSync(join(tmpdir(), 'gaia-web-'));
const git = (...args: string[]) =>
  execFileSync(hostExecutable('git', root), args, {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
const entry = 'frontend/index.html';
const plain = process.argv.includes('--vanilla');
const component = plain ? 'frontend/src/counter.ts' : 'frontend/src/Counter.tsx';
const vanillaFiles = {
  [entry]:
    '<button id="run" style="width:120px;height:80px">Loading</button><script type="module" src="./src/counter.ts"></script>',
  [component]: `const button = document.querySelector<HTMLButtonElement>('#run')!;
button.addEventListener('click', refresh);
void refresh();
async function refresh() {
  const denied = await fetch('/api/count?other=1');
  const write = await fetch('/api/count', {method: 'POST'});
  const response = await fetch('/api/count?page=1&size=10', {headers: {Authorization:'must stay in guest'}});
  const n: number = response.ok ? (await response.json()).count : response.status;
  button.textContent = [n, denied.status, write.status].join(' ');
}`,
};
const reactFiles = {
  [entry]: '<div id="root"></div><script type="module" src="/src/main.tsx"></script>',
  'frontend/src/main.tsx': `import {createRoot} from 'react-dom/client';
import Counter from './Counter';
import './style.css';
createRoot(document.getElementById('root')!).render(<Counter />);`,
  'frontend/src/style.css': 'body { margin: 0; } button { width: 120px; height: 80px; }',
  [component]: `import {useEffect, useState} from 'react';
export default function Counter() {
  const [value, setValue] = useState('Loading');
  async function refresh() {
    const denied = await fetch('/api/count?other=1');
    const write = await fetch('/api/count', {method: 'POST'});
    const response = await fetch('/api/count?page=1&size=10', {headers: {Authorization:'must stay in guest'}});
    const n: number = response.ok ? (await response.json()).count : response.status;
    setValue([n, denied.status, write.status].join(' '));
  }
  useEffect(() => { void refresh(); }, []);
  return <button onClick={refresh}>{value}</button>;
}`,
};
const files = { ...(plain ? vanillaFiles : reactFiles) };
files['frontend/details.html'] = `<!doctype html>
  <title>Details</title>
  <p>Second page</p>
  <button style="position:absolute;left:80px;top:150px;width:160px;height:60px"
    onclick="this.textContent=String(Number(this.textContent)+1)">0</button>
  <a style="position:absolute;left:8px;top:330px;width:130px;height:60px" href="/summary.html">Summary</a>`;
files['frontend/summary.html'] = '<!doctype html><title>Summary</title><p>Third page</p>';
files[entry] += `
  <a href="/details.html" aria-label="Details" style="position:absolute;top:240px;left:8px;width:90px;height:50px"></a>
  <form style="position:absolute;top:120px;left:8px">
    <input aria-label="Note" style="height:40px">
    <output></output>
  </form>
  <script>
    const form = document.querySelector('form');
    window.addEventListener('resize', () => {
      const viewport = document.querySelector('#viewport') || document.createElement('div');
      viewport.id = 'viewport';
      viewport.textContent = innerWidth + 'x' + innerHeight + (matchMedia('(max-width: 600px)').matches ? ' compact' : ' wide');
      form.append(viewport);
    });
    form.onsubmit = (event) => {
      event.preventDefault();
      form.querySelector('output').textContent = form.querySelector('input').value;
    };
  </script>`;
try {
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  const address = api.address();
  assert.ok(address && typeof address !== 'string');
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  mkdirSync(join(root, 'frontend/src'), { recursive: true });
  for (const [file, source] of Object.entries(files)) writeFileSync(join(root, file), source);
  git('add', 'frontend');
  const revision = git('write-tree');
  process.env.GAIA_CODE_DEBUG_BROWSER_ROUTES = JSON.stringify([
    {
      revision,
      entry,
      route: '/api/count',
      url: 'http://127.0.0.1:' + address.port + '/unused',
    },
    {
      revision,
      entry,
      route: '/api/count?page=1&size=10',
      ...(authenticated
        ? {
            bearer: {
              ...serviceScope,
              name: 'FIXTURE',
              expiresAt: new Date(Date.now() + 120000).toISOString(),
            },
          }
        : {}),
      url: 'http://127.0.0.1:' + address.port + '/count',
    },
  ]);
  const source = {
    serviceScope,
    root,
    revision,
    tree: () => Promise.resolve( git('write-tree')),
    files: () => Promise.resolve(
      Object.keys(files).map((path) => ({
        path,
        mode: '100644',
        hash: git('rev-parse', ':' + path),
      }))),
    gitEnv: process.env,
    dockerEnv: process.env,
  };
  const send = (action: string, args: object = {}) => debug.request(source, { action, ...args });
  await send('start', {
    runtime: 'browser',
    path: entry,
    breakpointPath: component,
    lines: [9],
    width: 1080,
    height: 750,
  });
  const state = snapshot(debug);
  for (let i = 0; i < 500 && ['starting', 'running'].includes(state.state); i++) await wait(100);
  assert.equal(state.state, 'paused', state.output.slice(-750));
  assert.match(state.output, /Chromium sandbox verified/);
  assert.equal(state.browserInput, true, 'Rebuild and pin the web guest to enable interactive input');
  assert.equal(state.viewportWidth, 1080);
  assert.equal(state.viewportHeight, 750);
  await assert.rejects(send('browserInput', { operation: 'key', key: 'Tab' }), { status: 409 });
  assert.equal(state.frames[0].path, component);
  assert.equal(state.frames[0].line, 9);
  assert.deepEqual(
    state.points.map((p) => [p.path, p.line]),
    [[component, 9]],
  );
  assert.equal(state.variables.find((v) => v.name === 'n')?.value, '3');
  await send('breakpoints', { path: component, lines: [] });
  await send('continue');
  for (let i = 0; i < 15; i++) {
    await wait(150);
    await send('capture');
    if (state.page === '3 403 405') break;
  }
  assert.equal(state.page, '3 403 405');
  const before = state.screenshot;
  async function refresh(expectedPage: string) {
    await send('click', { x: 21, y: 21 });
    for (let i = 0; i < 20 && state.page !== expectedPage; i++) {
      await wait(150);
      await send('capture');
    }
    assert.equal(state.page, expectedPage);
  }
  await refresh('4 403 405');
  assert.notEqual(before, state.screenshot);
  const expected = {
    method: 'GET',
    path: '/count',
    authorization: authenticated ? 'Bearer ' + fixtureToken : undefined,
    cookie: undefined,
  };
  assert.deepEqual(calls, [expected, expected]);
  if (authenticated) {
    // Revoke while Chromium is still running. The broker must withhold the
    // request instead of falling back to the guest's Authorization header.
    delete process.env.GAIA_CODE_BROWSER_TOKEN_FIXTURE;
    await refresh('502 403 405');
    assert.equal(calls.length, 2);
    process.env.GAIA_CODE_BROWSER_TOKEN_FIXTURE = fixtureToken;
    await refresh('5 403 405');
    assert.deepEqual(calls, [expected, expected, expected]);
    assert.ok(!state.output.includes(fixtureToken));
    console.log('PASS live service credential withdrawal and recovery');
  }
  await send('click', { x: 44, y: 137 });
  await send('browserInput', { operation: 'text', text: 'Café 🌱!' });
  await send('browserInput', { operation: 'key', key: 'Backspace' });
  await send('browserInput', { operation: 'key', key: 'Enter' });
  assert.match(state.page ?? '', /Café 🌱$/);
  for (const [width, height, layout] of [
    [390, 840, 'compact'],
    [1600, 960, 'wide'],
  ] as const) {
    await send('browserInput', { operation: 'resize', width, height });
    assert.equal(state.viewportWidth, width);
    assert.equal(state.viewportHeight, height);
    const expected = width + 'x' + height + ' ' + layout;
    for (let n = 0; n < 15 && !state.page?.includes(expected); n++) {
      await wait(100);
      await send('capture');
    }
    assert.ok(state.page?.endsWith(expected), state.page);
    assert.match(state.page ?? '', /Café 🌱/);
    await assert.rejects(send('click', { x: width, y: 120 }), { status: 400 });
    await send('click', { x: width - 1, y: height - 1 });
  }
  console.log('PASS portrait and wide media queries, retained form state and input bounds');
  await assert.rejects(send('browserInput', { operation: 'key', key: 'unknown' }), { status: 400 });
  console.log('PASS focused form input, Unicode editing, submit and invalid key rejection');
  await send('click', { x: 44, y: 263 });
  assert.match(state.page ?? '', /Second page/);
  assert.equal(state.viewportWidth, 1600);
  console.log('PASS same-origin link navigation returned the new document');
  for (const [width, height] of [
    [360, 465],
    [1280, 720],
    [360, 465],
  ] as const) {
    await send('browserInput', { operation: 'resize', width, height });
    assert.equal(state.viewportWidth, width);
    assert.equal(state.viewportHeight, height);
  }
  await send('capture');
  await send('click', { x: 159, y: 180 });
  assert.match(state.page ?? '', /\b1\b/);
  if (process.argv.includes('--lost-reply')) {
    // Discard a real reply at the adapter boundary after Chromium has handled
    // the request. The counter on the page is the source of truth.
    const channel = debug['current']?.['active'];
    assert.ok(channel, 'Expected an active browser channel');
    const request = channel.request.bind(channel);
    for (const [lost, reason, counter] of [
      ['click', 'browser_input_unconfirmed', /\b2\b/],
      ['capture', 'browser_capture_unavailable', /\b3\b/],
    ] as const) {
      let clicks = 0;
      const interrupted = mock.method(channel, 'request', async (action: string, ...args: [object?, number?]) => {
        if (action === 'click') clicks++;
        const reply = await request(action, ...args);
        if (action === lost) throw new Error('Simulated lost reply');
        return reply;
      });
      try {
        const tap = () => send('click', { x: 159, y: 180 });
        await assert.rejects(tap(), { status: 503, reason });
        assert.equal(state.page, undefined);
        assert.equal(state.screenshot, undefined);
        await assert.rejects(tap(), { status: 409 });
        assert.equal(clicks, 1);
      } finally {
        interrupted.mock.restore();
      }
      await send('capture');
      assert.match(state.page ?? '', counter);
    }
    console.log('PASS lost tap and capture replies cleared the old view without replay');
  }
  await send('click', { x: 72, y: 356 });
  assert.match(state.page ?? '', /Third page/);
  // Inspect the response to each gesture before sending another capture.
  for (const [operation, expected] of [
    ['back', /Second page/],
    ['forward', /Third page/],
    ['reload', /Third page/],
    ['back', /Second page/],
  ] as const) {
    await send('browserInput', { operation });
    assert.match(state.page ?? '', expected, operation);
    assert.ok((state.screenshot?.length ?? 0) > 1000);
  }
  console.log('PASS first tap after phone and desktop resizing, back, forward and reload');
  // A renderer can recover after losing a worker. Inspect the kernel counter
  // as well, so an apparently successful page cannot mask PID exhaustion.
  const container = debug['current']?.['container'];
  assert.ok(container, 'Expected the browser guest to still be running');
  const budget = execFileSync(
    hostExecutable('docker', root),
    [
      'exec',
      container,
      'sh',
      '-c',
      'if [ -r /sys/fs/cgroup/pids.events ]; then cat /sys/fs/cgroup/pids.events; fi',
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 10000 },
  );
  if (budget.trim()) {
    assert.match(budget, /^max 0$/m, 'Browser guest hit its PID limit during the test');
    console.log('PASS browser guest had no process or thread creation denials');
  } else {
    console.log('SKIP browser PID counters unavailable on this host');
  }
  await send('stop');
  assert.equal(state.state, 'ended');
  assert.equal(state.screenshot, undefined);
  assert.equal(state.page, undefined);
  console.log('PASS stopped debugger released browser frame and page text');
  console.log(
    `PASS Chromium sandbox, ${component} mapping, locals, GET allowlist, method and query rejection, capture and click`,
  );
} finally {
  debug.close();
  api.close();
  api.closeAllConnections();
  rmSync(root, { recursive: true, force: true });
}
