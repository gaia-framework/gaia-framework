import assert from 'node:assert/strict';
import test from 'node:test';
import type { ActionContext, ActionResponse } from '@gaia-framework/action-executor-core';
import { PrivateX11Actions, type PrivateDisplayProcess } from './PrivateX11Actions.js';
import { privateGuiCommand } from './PrivateGuiPayload.js';
import { createWorkloadActions } from '../createWorkloadActions.js';

function png(): Buffer {
  const value = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(value);
  value.write('IHDR', 12);
  value.writeUInt32BE(1280, 16);
  value.writeUInt32BE(800, 20);
  return value;
}

async function invoke(adapter: PrivateX11Actions, action: string, payload: unknown, signal?: AbortSignal): Promise<ActionResponse> {
  const received: { response?: ActionResponse } = {};
  const context: ActionContext = {
    action, messageId: 'original-command', env: { rootDir: '.', permissions: { gui: true }, abortSignal: signal },
    sendResp: value => {
      assert.equal(received.response, undefined);
      received.response = value;
    }
  };
  await adapter.handlers()[action](payload, context);
  assert.ok(received.response);
  return received.response;
}

test('held drag moves before release, rejects stale samples, and releases exactly once on lost contact', async () => {
  for (const disconnect of [false, true]) {
    const calls: string[] = [];
    let pressed!: () => void;
    const down = new Promise<void>(resolve => { pressed = resolve; });
    const adapter = new PrivateX11Actions(() => assert.fail('display drained'), {
      async execute(_file, args) {
        calls.push(args.join(' '));
        if (args[0] === 'mousedown') pressed();
        return Buffer.alloc(0);
      }
    });
    const sample = (sequence: number, release: boolean, dragId = 'original-command') => invoke(adapter, 'gui_drag_progress',
      { dragId, sequence, release, x: 42, y: 75 });
    assert.deepEqual((await sample(1, false)).payload, { accepted: false });
    const original = invoke(adapter, 'gui_drag', { interactive: true, path: [{ x: 1, y: 2 }, { x: 2, y: 3 }] });
    await down;
    assert.deepEqual((await sample(8, false, 'other-command')).payload, { accepted: false });
    assert.deepEqual((await sample(8, false)).payload, { accepted: true });
    assert.deepEqual((await sample(7, true)).payload, { accepted: false });
    for (let i = 0; !calls.includes('mousemove 42 75') && i < 50; i++) await new Promise(r => setTimeout(r, 10));
    assert(calls.includes('mousemove 42 75'));
    assert(!calls.includes('mouseup 1'));
    if (!disconnect) assert.deepEqual((await sample(9, true)).payload, { accepted: true });
    assert.equal((await original).success, !disconnect);
    assert.deepEqual(calls.filter(c => c.startsWith('mouse') && !c.startsWith('mousemove')), ['mousedown 1', 'mouseup 1']);
    assert.deepEqual((await sample(10, false)).payload, { accepted: false });
  }
});

test('ordered presses and releases reach X11 once, in order, across duplicate and conflicting samples', async () => {
  const calls: string[] = [];
  const adapter = new PrivateX11Actions(() => assert.fail('display drained'), {
    async execute(_file, args) {
      calls.push(args.join(' '));
      return Buffer.alloc(0);
    }
  });
  const p = { x: 10, y: 20 }, q = { x: 11, y: 21 };
  const sample = async (sequence: number, edges: typeof p[], release: boolean, dragId = 'original-command') =>
    (await invoke(adapter, 'gui_drag_progress', { dragId, sequence, buttonEdges: edges, release, ...q })).payload;
  const original = invoke(adapter, 'gui_drag', { path: [p, p], interactive: true, buttonEdges: [p, p] });
  assert.deepEqual(await sample(1, [p, p, q], true), { accepted: false });
  assert.deepEqual(await sample(1, [p, p, q], false, 'foreign'), { accepted: false });
  assert.deepEqual(await sample(1, [p, p, q], false), { accepted: true });
  assert.deepEqual(await sample(1, [p, p, q], false), { accepted: false });
  assert.deepEqual(await sample(2, [p, q, q, q], true), { accepted: false });
  assert.deepEqual(await sample(3, [p, p, q, q], true), { accepted: true });
  assert.equal((await original).success, true);
  assert.deepEqual(calls.join(' ').match(/mouse(?:down|up) 1/g), ['mousedown 1', 'mouseup 1', 'mousedown 1', 'mouseup 1']);
  assert.deepEqual(await sample(4, [p, p, q, q], true), { accepted: false });
});

test('a hover-only gesture moves without pressing and admits a later native click once', async () => {
  const calls: string[] = [];
  const adapter = new PrivateX11Actions(() => assert.fail('display drained'), {
    async execute(_file, args) {
      calls.push(args.join(' '));
      return Buffer.alloc(0);
    }
  });
  const p = { x: 8, y: 21 }, q = { x: 12, y: 25 };
  const original = invoke(adapter, 'gui_drag', { path: [p, p], interactive: true, buttonEdges: [] });
  assert.deepEqual(calls, ['mousemove 8 21']);
  const sample = { sequence: 1, dragId: 'original-command', ...q, release: true, buttonEdges: [q, q] };
  assert.deepEqual((await invoke(adapter, 'gui_drag_progress', { ...sample, dragId: 'another-command' })).payload, { accepted: false });
  assert.deepEqual((await invoke(adapter, 'gui_drag_progress', sample)).payload, { accepted: true });
  assert.deepEqual((await invoke(adapter, 'gui_drag_progress', sample)).payload, { accepted: false });
  assert.equal((await original).success, true);
  assert.deepEqual(calls.slice(1), ['mousemove 12 25 mousedown 1 mousemove 12 25 mouseup 1']);
});

test('failed ordered input releases the button only when the child could have pressed it', async () => {
  const point = { x: 8, y: 21 };

  for (const buttonEdges of [[], [point]]) {
    const calls: string[][] = [];
    let drained = false;
    const adapter = new PrivateX11Actions(() => { drained = true; }, {
      async execute(_file, args) {
        calls.push(args);
        if (calls.length === 1) throw new Error('Native input failed');
        return Buffer.alloc(0);
      },
    });

    const result = await invoke(adapter, 'gui_drag', { path: [point, point], interactive: true, buttonEdges });
    assert.equal(result.success, false);
    assert.equal(drained, true);
    const move = ['mousemove', '8', '21'];
    assert.deepEqual(calls, buttonEdges.length ? [[...move, 'mousedown', '1'], ['mouseup', '1']] : [move]);
  }
});

test('cancelling a held ordered gesture releases the native button', async () => {
  const calls: string[] = [], abort = new AbortController();
  const adapter = new PrivateX11Actions(() => { }, {
    async execute(_file, args) {
      calls.push(args.join(' '));
      return Buffer.alloc(0);
    }
  });
  const p = { x: 12, y: 24 };
  const original = invoke(adapter, 'gui_drag', { path: [p, p], interactive: true, buttonEdges: [p] }, abort.signal);
  abort.abort();
  assert.equal((await original).success, false);
  assert.deepEqual(calls, ['mousemove 12 24 mousedown 1', 'mouseup 1']);
});

test('headless composition does not expose GUI or create a display fallback', () => {
  const actions = createWorkloadActions(false).listActions();
  assert.ok(actions.includes('exec'));
  assert.equal(actions.some(action => action.startsWith('gui_')), false);
});

test('private payloads reject coercion, off-screen input, option injection and unbounded work', () => {
  for (const [action, payload] of [
    ['gui_click', { x: '1', y: 2 }], ['gui_move', { x: 1280, y: 1 }],
    ['gui_click', { x: 1, y: 2, button: 4 }], ['gui_move', { x: 1, y: 2, displayId: 'host' }],
    ['gui_keypress', { keys: ['--window', '1'] }], ['gui_keypress', { keys: ['ctrl+q'] }],
    ['gui_scroll', { x: 1, y: 2, scroll_y: 101 }], ['gui_type', { text: 'x'.repeat(10001) }],
    ['gui_wait', { ms: 5001 }], ['gui_drag', { path: Array.from({ length: 257 }, () => ({ x: 1, y: 2 })) }],
    ['gui_screenshot', { path: '/host/file' }], ['gui_display_info', { display: ':0' }],
  ] as const) assert.throws(() => privateGuiCommand(action, payload), /Invalid private GUI payload/);
  assert.deepEqual(privateGuiCommand('gui_keypress', { keys: ['ctrl', 'Return'] }).payload, { keys: ['ctrl', 'Return'] });
});

test('wheel input moves first and preserves notch direction, order and spacing through the final release', async () => {
  const calls: string[][] = [];
  const adapter = new PrivateX11Actions(() => assert.fail('display drained'), {
    async execute(file, args) {
      assert.equal(file, '/usr/bin/xdotool');
      calls.push(args);
      return Buffer.alloc(0);
    }
  });
  const point = { x: 10, y: 20 };
  const move = ['mousemove', '10', '20'];
  assert.equal((await invoke(adapter, 'gui_scroll', { ...point, scroll_x: 0, scroll_y: 0 })).success, true);
  assert.equal((await invoke(adapter, 'gui_scroll', { ...point, scroll_y: -50 })).success, true);
  assert.equal((await invoke(adapter, 'gui_scroll', { ...point, scroll_y: 100, scroll_x: -100 })).success, true);
  assert.deepEqual(calls, [
    move,
    [...move, 'click', '--delay', '0', '4'],
    [...move, 'click', '--delay', '100', '5', 'click', '--delay', '100', '5',
      'click', '--delay', '100', '6', 'click', '--delay', '0', '6'],
  ]);
});

test('private screenshots accept only the supported string modes or no mode', () => {
  assert.deepEqual(privateGuiCommand('gui_screenshot', {}).payload, {});
  for (const mode of ['display', 'all_displays', 'virtual']) {
    assert.deepEqual(privateGuiCommand('gui_screenshot', { mode }).payload, { mode });
    assert.throws(() => privateGuiCommand('gui_screenshot', { mode: [mode] }), /Invalid private GUI payload/);
  }
  for (const mode of [null, 1, {}, 'unknown']) {
    assert.throws(() => privateGuiCommand('gui_screenshot', { mode }), /Invalid private GUI payload/);
  }
});

test('null mouse input is rejected before moving the pointer or pressing a button', async () => {
  const commands: string[][] = [];
  const adapter = new PrivateX11Actions(() => assert.fail('invalid input must not fence the display'), {
    async execute(_file, args) {
      commands.push([...args]);
      return Buffer.alloc(0);
    },
  });
  const point = { x: 40, y: 20 };
  for (const [action, fields] of [
    ['gui_click', { button: null }],
    ['gui_scroll', { scroll_x: null, scroll_y: 50 }],
    ['gui_scroll', { scroll_x: -50, scroll_y: null }],
  ] as const) {
    assert.equal((await invoke(adapter, action, { ...point, ...fields })).success, false);
  }
  assert.equal(commands.length, 0);
  assert.equal((await invoke(adapter, 'gui_click', point)).success, true);
  assert.equal(commands.length, 1);
  assert.ok(commands[0].includes('click'));
  assert.equal(commands[0].at(-1), '1');
  assert.equal((await invoke(adapter, 'gui_scroll', { ...point, scroll_x: -50 })).success, true);
});

test('input uses fixed absolute executable and literal arguments with no shell or resolver', async () => {
  const calls: Array<{ file: string; args: string[] }> = [];
  const adapter = new PrivateX11Actions(() => assert.fail('unexpected failure'), {
    async execute(file, args) {
      calls.push({ file, args });
      return Buffer.alloc(0);
    },
  });
  const text = "$(touch /tmp/no); ' --window 1";
  assert.equal((await invoke(adapter, 'gui_type', { text })).success, true);
  assert.deepEqual(calls, [{ file: '/usr/bin/xdotool', args: ['type', '--clearmodifiers', '--delay', '1', '--', text] }]);
});

test('screenshot retains original PNG bytes and refuses wrong geometry or excessive output', async () => {
  let bytes = png(), failures = 0;
  const process: PrivateDisplayProcess = {
    async execute(file, args) {
      assert.equal(file, '/usr/bin/import');
      assert.deepEqual(args, ['-window', 'root', '-depth', '8', 'png:-']);
      return bytes;
    }
  };
  const original = await invoke(new PrivateX11Actions(() => failures++, process), 'gui_screenshot', {});
  assert.equal((original.payload as { image: string }).image, bytes.toString('base64'));
  bytes = png();
  bytes.writeUInt32BE(1920, 16);
  assert.equal((await invoke(new PrivateX11Actions(() => failures++, process), 'gui_screenshot', {})).success, false);
  bytes = Buffer.alloc(4 * 1024 * 1024 + 1);
  assert.equal((await invoke(new PrivateX11Actions(() => failures++, process), 'gui_screenshot', {})).success, false);
  assert.equal(failures, 2);
});

test('concurrent display request refuses immediately and pre-cancelled input never starts', async () => {
  let release!: () => void, started!: () => void, calls = 0;
  const began = new Promise<void>(resolve => { started = resolve; });
  const adapter = new PrivateX11Actions(() => assert.fail('unexpected failure'), {
    async execute() {
      calls++;
      started();
      await new Promise<void>(resolve => { release = resolve; });
      return Buffer.alloc(0);
    }
  });
  const first = invoke(adapter, 'gui_click', { x: 1, y: 2 });
  await began;
  assert.equal((await invoke(adapter, 'gui_move', { x: 2, y: 3 })).error, 'Private display is busy');
  const cancelled = new AbortController();
  cancelled.abort();
  assert.equal((await invoke(adapter, 'gui_type', { text: 'never' }, cancelled.signal)).success, false);
  release();
  assert.equal((await first).success, true);
  assert.equal(calls, 1);
});

test('cancelled drag releases the owned button before receipt and fences later input', async () => {
  const controller = new AbortController(), calls: string[][] = [];
  let unavailable = 0;
  const adapter = new PrivateX11Actions(() => unavailable++, {
    async execute(_file, args, signal) {
      calls.push(args);
      if (args[0] === 'mousedown') {
        controller.abort();
        signal.throwIfAborted();
      }
      assert.equal(signal.aborted, false);
      return Buffer.alloc(0);
    }
  });
  const result = await invoke(adapter, 'gui_drag', { path: [{ x: 1, y: 2 }, { x: 10, y: 20 }] }, controller.signal);
  assert.equal(result.success, false);
  assert.deepEqual(result.payload, { cancelled: true });
  assert.deepEqual(calls.map(args => args[0]), ['mousemove', 'mousedown', 'mouseup']);
  assert.equal(unavailable, 1);
  assert.equal((await invoke(adapter, 'gui_click', { x: 1, y: 2 })).error, 'Private display is unavailable');
  assert.equal(calls.length, 3);
});
