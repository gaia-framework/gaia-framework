import { hostExecutable } from '@gaia-framework/action-executor-core/checkout';
// Requires Docker, compiled backend-core and an immutable debug image prepared by the operator.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Debugger, Frames } from '@gaia-framework/action-executor-core/debug';

const decoder = new Frames();
const packet = { type: 'event', seq: 1, event: 'output', body: { output: '🌏 (Pdb) debug> ' } };
const json = JSON.stringify(packet);
const frame = Buffer.from('Content-Length: ' + Buffer.byteLength(json) + '\r\n\r\n' + json);
const received: unknown[] = [];
for (const byte of Buffer.concat([frame, frame]))
  decoder.consume(Buffer.from([byte]), (parsed) => received.push(parsed));
assert.deepEqual(received, [packet, packet]);
assert.throws(() => decoder.consume(Buffer.from('Content-Length: 4000000\r\n\r\n'), () => {}));

const image = process.env.GAIA_CODE_DEBUG_IMAGE;
assert.ok(image, 'GAIA_CODE_DEBUG_IMAGE is required');
assert.match(image, /^(?:[\w./:-]+@)?sha256:[a-f0-9]{64}$/);
const name = 'gaia-debug-check-' + randomUUID();
const docker = (...args: string[]) => execFileSync(hostExecutable('docker', process.cwd()), args, { windowsHide: true, timeout: 30000 });

function writeScript(path: string, script: string) {
  execFileSync(
    hostExecutable('docker', process.cwd()),
    [
      'exec',
      '-i',
      name,
      'node',
      '-e',
      'require("fs").writeFileSync(process.argv[1],require("fs").readFileSync(0))',
      path,
    ],
    { input: script, windowsHide: true },
  );
}

async function waitForState(state: Debugger['snapshot'], test: () => unknown) {
  for (let i = 0; i < 200; i++) {
    if (test()) return;
    if (state.state === 'error') throw new Error(state.reason);
    await delay(100);
  }
  assert.fail(JSON.stringify(state));
}

async function stepThroughCall(runtime: string, path: string, script: string) {
  writeScript(path, script);
  const debug = Debugger.start(name, { path, runtime, lines: [5] });
  const state = debug.snapshot;
  assert.equal(state.state, 'starting');
  const paused = () => state.state === 'paused';

  try {
    await waitForState(state, paused);
    await debug.act({ action: 'continue' });
    await waitForState(state, () => paused() && state.line === 5);
    const depth = state.frames.length;
    await debug.act({ action: 'stepIn' });
    await waitForState(state, () => paused() && state.frames.length > depth);
    assert.match(state.frames[0].name, /plusThree/);
    assert.equal(state.line, 3);
    assert.ok(state.variables.some((v) => v.name === 'value' && v.value === '30'));
    await debug.act({ action: 'stepOut' });
    await waitForState(state, () => paused() && state.frames.length === depth);
    assert.ok([5, 6].includes(state.line));
    await debug.act({ action: 'continue' });
    await waitForState(state, () => state.state === 'ended');
    assert.match(state.output, /33/);
    console.log(runtime, 'passed step into function, argument inspection and step out');
  } finally {
    debug.close();
  }
}

async function exercise(runtime: string, path: string, script: string) {
  writeScript(path, script);
  const debug = Debugger.start(name, { path, runtime, lines: [3] });
  const state = debug.snapshot;

  try {
    await waitForState(state, () => state.state === 'paused' && state.line === 1);
    await debug.act({ action: 'continue' });
    await waitForState(state, () => state.state === 'paused' && state.line === 3);
    assert.equal(state.frames[0].path, path);
    assert.ok(state.breakpoints.includes(3));
    assert.ok(state.variables.some((v) => v.name === 'amount' && v.value === '30'));
    await debug.act({ action: 'breakpoints', lines: [] });
    assert.deepEqual(state.breakpoints, []);
    await debug.act({ action: 'next' });
    await waitForState(state, () => state.state === 'paused' && state.line === 4);
    await debug.act({ action: 'continue' });
    await waitForState(state, () => state.state === 'ended');
    assert.match(state.output, /33/);
    assert.equal(state.line, undefined);
    assert.deepEqual(state.frames, []);
    console.log(runtime, 'passed entry, verified breakpoint, stack, locals, clear, step and completion');
  } finally {
    debug.close();
  }
}

async function inspectNestedFrames() {
  writeScript('maths.py', 'def verify(payload):\n    n = payload["count"]\n    raise ValueError(n)\n');
  writeScript('scenario.py', 'from maths import verify\nouter = 10\nverify({"count":3})\n');
  const debug = Debugger.start(name, { runtime: 'python', path: 'scenario.py' });
  const state = debug.snapshot;
  try {
    await waitForState(state, () => state.state === 'paused');
    await debug.act({ action: 'breakpoints', path: 'maths.py', lines: [3], conditions: ['n == 3'] });
    await debug.act({ action: 'exceptions', enabled: true });
    await debug.act({ action: 'continue' });
    await waitForState(state, () => state.state === 'paused' && state.frames[0]?.path === 'maths.py');
    assert.equal(state.frames[0].line, 3);
    const reference = state.variables.find((v) => v.name === 'payload')?.reference;
    assert.ok(reference, 'Expected an expandable payload');
    await debug.act({ action: 'expand', reference });
    assert.ok(state.expanded.some((v) => v.name.includes('count') && v.value === '3'));
    const outer = state.frames.find((f) => f.path === 'scenario.py');
    assert.ok(outer, 'Expected an outer frame');
    await debug.act({ action: 'frame', frameId: outer.id });
    assert.ok(state.variables.some((v) => v.name === 'outer' && v.value === '10'));
    await assert.rejects(debug.act({ action: 'expand', reference: 999999 }));
    await debug.act({ action: 'thread', threadId: state.threadId });
    await debug.act({ action: 'continue' });
    await waitForState(state, () => state.state === 'paused' && state.exception);
    assert.ok(state.breakOnExceptions);
    await debug.act({ action: 'stop' });
    console.log('PASS multiple sources, condition, expandable data, thread, frame and exception');
  } finally {
    debug.close();
  }
}

async function interrupt(runtime: string, path: string, script: string) {
  writeScript(path, script);
  const debug = Debugger.start(name, { path, runtime });
  const paused = () => waitForState(debug.snapshot, () => debug.snapshot.state === 'paused');

  try {
    await paused();
    await debug.act({ action: 'continue' });
    await delay(450);
    assert.equal(debug.snapshot.state, 'running');
    await debug.act({ action: 'pause' });
    await paused();
    assert.ok(debug.snapshot.frames.length);
    await debug.act({ action: 'stop' });
    assert.equal(debug.snapshot.state, 'ended');
    console.log(runtime, 'passed pause and stop');
  } finally {
    debug.close();
  }
}

docker(
  'run',
  '-d',
  '--init',
  '--name',
  name,
  '--rm',
  '--pull=never',
  '--network=none',
  '--cap-drop=ALL',
  '--security-opt=no-new-privileges',
  '--read-only',
  '--tmpfs',
  '/tmp:rw,size=96m',
  '--tmpfs',
  '/work:rw,uid=1000,gid=1000,size=32m',
  '--user',
  '1000:1000',
  '-w',
  '/work',
  '--entrypoint',
  'sleep',
  image,
  '180',
);
try {
  assert.throws(() => Debugger.start(name, { path: '../test.py', runtime: 'python' }));
  await exercise('python', 'check.py', 'amount=30\nprint("(Pdb) ")\namount+=3\nprint(amount)\n');
  await exercise(
    'node',
    'check.js',
    'let amount=30;\nconsole.log("debug> ");\namount+=3;\nconsole.log(amount);\n',
  );
  await stepThroughCall(
    'python',
    'function.py',
    `amount = 30
def plusThree(value):
    return value + 3

result = plusThree(amount)
print(result)
`,
  );
  await stepThroughCall(
    'node',
    'function.js',
    `const amount = 30;
function plusThree(value) {
  return value + 3;
}
const result = plusThree(amount);
console.log(result);
`,
  );
  await inspectNestedFrames();
  await interrupt('python', 'loop.py', 'amount=0\nwhile True:\n    amount+=1\n');
  await interrupt('node', 'loop.js', 'let amount=0;\nwhile(true) amount++;\n');
} finally {
  docker('rm', '-f', name);
}
