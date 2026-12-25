// A real loopback API is reachable only through the operator's exact GET rule.
// No host network or credentials enter the disposable app.
import { DebugSession } from '@gaia-framework/action-executor-core/debug';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';

const authenticated = process.argv.includes('--authenticated');
const serviceScope = { sessionId: 'fixture', owner: 'test' };
const fixtureToken = 'short-lived-browser-fixture';
if (authenticated) process.env.GAIA_CODE_BROWSER_TOKEN_FIXTURE = fixtureToken;
const calls = [];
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
const git = (...args) =>
  execFileSync('git', args, {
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
const files = plain ? vanillaFiles : reactFiles;
try {
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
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
      url: 'http://127.0.0.1:' + api.address().port + '/unused',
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
      url: 'http://127.0.0.1:' + api.address().port + '/count',
    },
  ]);
  const source = {
    serviceScope,
    root,
    revision,
    tree: async () => git('write-tree'),
    files: async () =>
      Object.keys(files).map((path) => ({
        path,
        mode: '100644',
        hash: git('rev-parse', ':' + path),
      })),
    gitEnv: process.env,
    dockerEnv: process.env,
  };
  const send = (action, args = {}) => debug.request(source, { action, ...args });
  await send('start', {
    runtime: 'browser',
    path: entry,
    breakpointPath: component,
    lines: [9],
  });
  const state = debug.snapshot;
  for (let i = 0; i < 180 && ['starting', 'running'].includes(state.state); i++) await wait(100);
  assert.equal(state.state, 'paused', state.output.slice(-750));
  assert.match(state.output, /Chromium sandbox verified/);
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
  async function refresh(expectedPage) {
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
  await send('stop');
  console.log(
    `PASS Chromium sandbox, ${component} mapping, locals, GET allowlist, method and query rejection, capture and click`,
  );
} finally {
  debug.close();
  api.close();
  api.closeAllConnections();
  rmSync(root, { recursive: true, force: true });
}
