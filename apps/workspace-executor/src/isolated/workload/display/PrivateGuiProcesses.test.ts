import assert from 'node:assert/strict';
import test from 'node:test';
import type { ActionResponse } from '@gaia-framework/action-executor-core';
import { PrivateGuiExitUnconfirmedError, PrivateGuiProcesses } from './PrivateGuiProcesses.js';
import { PrivateX11Actions } from './PrivateX11Actions.js';
import { ControlledGuiClock, ControlledGuiLauncher, controlledDisplayEnvironment } from './testing/PrivateGuiProcessFixture.js';

test('AbortError/callback before close cannot settle process result; TERM escalates to KILL', async () => {
  const launcher = new ControlledGuiLauncher(), clock = new ControlledGuiClock(), controller = new AbortController();
  const processes = new PrivateGuiProcesses(launcher.launch, clock, controlledDisplayEnvironment);
  let settled = false;
  const result = processes.execute('/usr/bin/xdotool', ['mousedown', '1'], controller.signal).finally(() => { settled = true; });
  const rejected = assert.rejects(result, /cancelled|AbortError/);
  const child = await launcher.waitForChild(0);
  controller.abort();
  child.reportError();
  await Promise.resolve();
  assert.equal(settled, false);
  assert.equal(child.closed, false);
  assert.deepEqual(child.signals, ['SIGTERM']);
  clock.fire(500);
  await Promise.resolve();
  assert.deepEqual(child.signals, ['SIGTERM', 'SIGKILL']);
  assert.equal(settled, false);
  child.finish(null, 'SIGKILL');
  await rejected;
  assert.equal(settled, true);
});

test('cancelled drag starts release only after old child close and publishes only after release close', async () => {
  const launcher = new ControlledGuiLauncher(), clock = new ControlledGuiClock(), controller = new AbortController();
  let unavailable = 0;
  const received: { response?: ActionResponse } = {};
  const adapter = new PrivateX11Actions(() => unavailable++, new PrivateGuiProcesses(launcher.launch, clock, controlledDisplayEnvironment));
  const operation = adapter.handlers().gui_drag({ path: [{ x: 1, y: 2 }, { x: 3, y: 4 }] }, {
    action: 'gui_drag', messageId: 'original', env: { rootDir: '.', permissions: { gui: true }, abortSignal: controller.signal },
    sendResp: value => { received.response = value; },
  });
  (await launcher.waitForChild(0)).finish();
  const down = await launcher.waitForChild(1);
  controller.abort();
  down.reportError();
  clock.fire(500);
  await Promise.resolve();
  assert.equal(launcher.children.length, 2);
  assert.equal(Object.keys(received).length, 0);
  assert.equal(unavailable, 0);
  down.finish(null, 'SIGKILL');
  const release = await launcher.waitForChild(2);
  assert.equal(down.closed, true);
  assert.deepEqual(release.args, ['mouseup', '1']);
  assert.equal(Object.keys(received).length, 0);
  release.finish();
  await operation;
  assert.equal(received.response?.success, false);
  assert.deepEqual(received.response?.payload, { cancelled: true });
  assert.equal(unavailable, 1);
});

test('unconfirmed exit never launches release or emits terminal result and permanently fences the process port', async () => {
  const launcher = new ControlledGuiLauncher(), clock = new ControlledGuiClock(), controller = new AbortController();
  const processes = new PrivateGuiProcesses(launcher.launch, clock, controlledDisplayEnvironment);
  let unavailable = 0, responses = 0;
  const adapter = new PrivateX11Actions(() => unavailable++, processes);
  const operation = adapter.handlers().gui_drag({ path: [{ x: 1, y: 2 }, { x: 3, y: 4 }] }, {
    action: 'gui_drag', messageId: 'unknown-original', env: { rootDir: '.', permissions: { gui: true }, abortSignal: controller.signal },
    sendResp: () => { responses++; },
  });
  (await launcher.waitForChild(0)).finish();
  const down = await launcher.waitForChild(1);
  controller.abort();
  down.reportError();
  clock.fire(500);
  clock.fire(500);
  await operation;
  assert.equal(down.closed, false);
  assert.equal(responses, 0);
  assert.equal(unavailable, 1);
  assert.equal(launcher.children.length, 2);
  await assert.rejects(processes.execute('/usr/bin/xdotool', ['mouseup', '1'], new AbortController().signal), PrivateGuiExitUnconfirmedError);
  down.finish(null, 'SIGKILL');
  await assert.rejects(processes.execute('/usr/bin/xdotool', ['mouseup', '1'], new AbortController().signal), PrivateGuiExitUnconfirmedError);
  assert.equal(launcher.children.length, 2);
});

test('ordinary output or failure cannot settle without close, including no abort signal', async () => {
  const launcher = new ControlledGuiLauncher(), clock = new ControlledGuiClock();
  const processes = new PrivateGuiProcesses(launcher.launch, clock, controlledDisplayEnvironment);
  let settled = false;
  const result = processes.execute('/usr/bin/xdotool', ['click', '1'], new AbortController().signal).finally(() => { settled = true; });
  const rejected = assert.rejects(result, /AbortError/);
  const child = await launcher.waitForChild(0);
  child.reportFailure();
  await Promise.resolve();
  assert.equal(settled, false);
  assert.deepEqual(child.signals, ['SIGTERM']);
  child.finish(1);
  await rejected;
});

test('early output callback does not publish success until confirmed close', async () => {
  const launcher = new ControlledGuiLauncher(), clock = new ControlledGuiClock();
  const processes = new PrivateGuiProcesses(launcher.launch, clock, controlledDisplayEnvironment);
  let settled = false;
  const result = processes.execute('/usr/bin/import', ['-window', 'root', 'png:-'], new AbortController().signal)
    .finally(() => { settled = true; });
  const child = await launcher.waitForChild(0), bytes = Buffer.from('synthetic original output');
  child.reportOutput(bytes);
  await Promise.resolve();
  assert.equal(settled, false);
  child.finish();
  assert.deepEqual(await result, bytes);
});
