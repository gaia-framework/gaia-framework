import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForOwnedBrowserInputReadiness, type OwnedBrowserInputReadiness } from './PrivateFirefoxBrowser.js';

const title = `GAIA Workspace ${'1'.repeat(36)}`;
function controlled() {
  const calls: string[][] = [];
  let current = true, ready = true, arms = 0, pauses = 0;
  let retainedWindow: string | undefined;
  const owner: OwnedBrowserInputReadiness = {
    pid: 123, title,
    assertCurrent: () => { if (!current) throw new Error('original revoked'); },
    execute: async args => {
      calls.push([...args]);
      if (args[0] === 'search' || args[0] === 'getwindowfocus') return '44\n';
      if (args[0] === 'getwindowpid') return '123\n';
      if (args[0] === 'getwindowname') return title + '\n';
      return '';
    },
    pause: async () => { pauses++; }, ready: () => ready, arm: () => { arms++; },
    retainOwnedWindow: window => { retainedWindow = window; },
  };

  return {
    owner, calls, revoke: () => { current = false; }, noPaint: () => { ready = false; },
    arms: () => arms, pauses: () => pauses, retainedWindow: () => retainedWindow
  };
}

function held<T>() {
  let release: (value: T) => void = () => { throw new Error('uninitialized held promise'); };
  const promise = new Promise<T>(resolve => { release = resolve; });
  return { promise, release };
}

test('owned readiness requires exact initial and final visible PID nonce-title focus transcript', async () => {
  const control = controlled();
  assert.equal(await waitForOwnedBrowserInputReadiness(control.owner), '44');
  const search = ['search', '--all', '--onlyvisible', '--pid', '123', '--name', `^${title}`];
  assert.deepEqual(control.calls, [search, ['getwindowpid', '44'], ['getwindowname', '44'], ['windowfocus', '--sync', '44'],
    ['getwindowfocus'], search, ['getwindowpid', '44'], ['getwindowname', '44'], ['getwindowfocus']]);
  assert.equal(control.arms(), 1);
  assert.equal(control.pauses(), 0);
});

test('mapped but unfocused window exhausts SAME 100 steps without arm or late readiness', async () => {
  const control = controlled(), execute = control.owner.execute;
  control.owner.execute = args => args[0] === 'getwindowfocus' ? Promise.resolve('99\n') : execute(args);
  await assert.rejects(waitForOwnedBrowserInputReadiness(control.owner), /timed out/);
  assert.equal(control.arms(), 0);
  assert(control.calls.length <= 100);
  assert(control.pauses() > 0);
});

test('native focus without page paint/ack is pending and never returns ready', async () => {
  const control = controlled();
  control.noPaint();
  await assert.rejects(waitForOwnedBrowserInputReadiness(control.owner), /timed out/);
  assert.equal(control.arms(), 1);
  assert.equal(control.calls.length, 5);
  assert.equal(control.pauses(), 95);
  assert.equal(control.retainedWindow(), '44', 'Verified cleanup window survives unavailable paint without granting READY');
});

test('foreign window PID and stale nonce title are refused before arming', async () => {
  for (const field of ['getwindowpid', 'getwindowname']) {
    const control = controlled(), execute = control.owner.execute;
    control.owner.execute = args => args[0] === field ? Promise.resolve('foreign') : execute(args);
    await assert.rejects(waitForOwnedBrowserInputReadiness(control.owner), /changed/);
    assert.equal(control.arms(), 0);
    assert.equal(control.retainedWindow(), undefined);
  }
});

test('ambiguous mapped windows do not adopt first candidate or mint readiness', async () => {
  const control = controlled();
  control.owner.execute = async () => '44\n45\n';
  await assert.rejects(waitForOwnedBrowserInputReadiness(control.owner), /timed out/);
  assert.equal(control.arms(), 0);
  assert.equal(control.pauses(), 100);
});

test('final focus and visible-window loss refuse even with saved page acknowledgement', async () => {
  for (const field of ['search', 'getwindowfocus']) {
    const control = controlled(), execute = control.owner.execute;
    control.owner.execute = args => control.arms() > 0 && args[0] === field ? Promise.resolve('99\n') : execute(args);
    await assert.rejects(waitForOwnedBrowserInputReadiness(control.owner), /changed/);
    assert.equal(control.arms(), 1);
  }
});

test('revoked original child held query drains its SAME promise without another command or late READY', async () => {
  const control = controlled(), entered = held<void>(), result = held<string>();
  let commands = 0, settled = false;
  control.owner.execute = () => {
    commands++;
    entered.release();
    return result.promise;
  };
  const waiting = waitForOwnedBrowserInputReadiness(control.owner);
  void waiting.then(() => { settled = true; }, () => { settled = true; });
  await entered.promise;
  control.revoke();
  await Promise.resolve();
  assert.equal(settled, false);
  assert.equal(commands, 1);
  result.release('44\n');
  await assert.rejects(waiting, /original revoked/);
  assert.equal(commands, 1);
  assert.equal(control.arms(), 0);
});

test('revocation while original pending poll is held cannot reenter native dispatch', async () => {
  const control = controlled(), entered = held<void>(), result = held<void>();
  control.noPaint();
  control.owner.pause = () => {
    entered.release();
    return result.promise;
  };
  const waiting = waitForOwnedBrowserInputReadiness(control.owner);
  await entered.promise;
  const accepted = control.calls.length;
  control.revoke();
  result.release();
  await assert.rejects(waiting, /original revoked/);
  assert.equal(control.calls.length, accepted);
  assert.equal(control.retainedWindow(), '44', 'Cancellation retains only the verified original cleanup window');
});

test('held focus establishment cannot arm after original child loss', async () => {
  const control = controlled(), entered = held<void>(), result = held<string>(), execute = control.owner.execute;
  control.owner.execute = args => {
    if (args[0] !== 'windowfocus') return execute(args);
    entered.release();
    return result.promise;
  };
  const waiting = waitForOwnedBrowserInputReadiness(control.owner);
  await entered.promise;
  control.revoke();
  result.release('');
  await assert.rejects(waiting, /original revoked/);
  assert.equal(control.arms(), 0);
});

test('nonce-title prefix preserves the browser chrome title suffix without accepting a foreign nonce', async () => {
  const control = controlled(), execute = control.owner.execute;
  control.owner.execute = args => args[0] === 'getwindowname' ? Promise.resolve(title + ' — Mozilla Firefox') : execute(args);
  assert.equal(await waitForOwnedBrowserInputReadiness(control.owner), '44');
});
