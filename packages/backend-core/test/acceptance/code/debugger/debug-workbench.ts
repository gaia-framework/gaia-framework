import { snapshot } from './snapshot.ts';
import { hostExecutable } from '@gaia-framework/action-executor-core/checkout';
// Run from the Framework root against a pinned image built with web/gaia-code.
// The test reads the committed client only. Nothing is paired, typed or published.
import { DebugSession } from '@gaia-framework/action-executor-core/debug';
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';

const git = (...args: string[]) => execFileSync(hostExecutable('git', process.cwd()), args, { encoding: 'utf8', windowsHide: true }).trim();
const entry = 'apps/code-frontend/index.html';
const component = 'apps/code-frontend/src/pages/Access.tsx';
const revision = git('rev-parse', 'HEAD^{tree}');
const selected = [
  'apps/code-frontend/src',
  entry,
  'apps/code-frontend/package.json',
  'apps/code-frontend/tsconfig.json',
  'packages/code-preview-client/src',
];
const files = git('ls-tree', '-r', revision, '--', ...selected)
  .split('\n')
  .map((row) => {
    const [info, path] = row.split('\t');
    const [mode, , hash] = info.split(' ');
    assert.match(mode, /^100(644|755)$/);
    return { mode, path, hash };
  });
const lines = git('show', revision + ':' + component).split('\n');
const line = 1 + lines.findIndex((row) => row.includes('new InterruptedDraft('));
assert.ok(line, 'Update this test if the Access component has moved');
const source = {
  root: process.cwd(),
  revision,
  files: () => Promise.resolve( files),
  tree: () => Promise.resolve( git('rev-parse', 'HEAD^{tree}')),
  gitEnv: process.env,
  dockerEnv: process.env,
};
const debug = new DebugSession();
const send = (action: string, args: object = {}) => debug.request(source, { ...args, action });
try {
  await send('start', { runtime: 'browser', path: entry, breakpointPath: component, lines: [line] });
  const state = snapshot(debug);
  for (let i = 0; i < 200 && ['starting', 'running'].includes(state.state); i++) await wait(100);
  assert.equal(state.state, 'paused', state.output.slice(-500));
  assert.match(state.output, /Chromium sandbox verified/);
  assert.equal(state.frames[0].path, component);
  assert.equal(state.frames[0].line, line);
  assert.ok(state.variables.some((v) => v.name === 'Studio'));
  await send('breakpoints', { path: component, lines: [] });
  await send('continue');
  for (let i = 0; i < 25; i++) {
    await wait(150);
    await send('capture');
    if (state.page?.includes('Pairing code')) break;
  }
  assert.match(state.page ?? '', /Pairing code/);
  assert.match(state.screenshot ?? '', /^\/9j/);
  await send('stop');
  console.log('PASS GAIA Code workbench at ' + component + ':' + line + ', Studio, resume and render');
} finally {
  debug.close();
}
