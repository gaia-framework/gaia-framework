import assert from 'node:assert/strict';
import test from 'node:test';
import { readBrowserFrame } from './BrowserFrame.js';
import { AdapterDeclined } from '../adapters/DapChannel.js';
import { remoteBrowserFailure } from '../Guard.js';

const click = { command: 'click' as const, args: { x: 159, y: 180 } };
const portrait = { jpeg: '/9j/', page: 'Items: 1', width: 360, height: 465 };
const active = () => true;

test('local browser faults carry only a recognized reason across the agent boundary', () => {
  const reason = 'browser_input_unconfirmed';
  assert.equal(remoteBrowserFailure(reason)?.reason, reason);
  assert.equal(remoteBrowserFailure(reason)?.status, 503);
  for (const other of [null, 'toString', 'screen content', '__proto__', { reason }]) {
    assert.equal(remoteBrowserFailure(other), undefined);
  }
});

test('retries only the declined picture after a single click', async () => {
  const calls: string[] = [];
  const channel = {
    async request(command: string) {
      calls.push(command);
      if (calls.length === 2) throw new AdapterDeclined();
      return portrait;
    },
  };
  const frame = await readBrowserFrame(channel, active, true, click);
  assert.deepEqual(calls, ['click', 'capture', 'capture']);
  assert.deepEqual(frame.viewport, { width: 360, height: 465 });
  assert.equal(frame.page, 'Items: 1');
});

test('never repeats a gesture if the adapter does not confirm it', async () => {
  for (const gesture of [
    click,
    { command: 'browserInput' as const, args: { operation: 'key', key: 'Enter' } },
  ]) {
    const calls: string[] = [];
    const channel = {
      async request(command: string) {
        calls.push(command);
        throw new AdapterDeclined('Private information');
      },
    };
    await assert.rejects(readBrowserFrame(channel, active, true, gesture), {
      status: 503,
      reason: 'browser_input_unconfirmed',
      message: /^Could not confirm the browser action\./,
    });
    assert.deepEqual(calls, [gesture.command]);
  }
});

const resize = {
  command: 'browserInput' as const,
  args: { operation: 'resize', width: 360, height: 465 },
};

test('a delayed resize reply can be confirmed by its new viewport, without a second input', async () => {
  const calls: string[] = [];
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const channel = {
    async request(command: string) {
      calls.push(command);
      if (command === 'browserInput') await pending;
      return portrait;
    },
  };
  try {
    const frame = await readBrowserFrame(channel, active, true, resize);
    assert.deepEqual(frame.viewport, { width: 360, height: 465 });
    assert.deepEqual(calls, ['browserInput', 'capture']);
  } finally {
    finish();
  }
});

test('a resize never releases a stale coordinate system, even if the guest replies with success', async () => {
  for (const accepted of [true, false]) {
    const calls: string[] = [];
    const channel = {
      async request(command: string) {
        calls.push(command);
        if (!accepted && command === 'browserInput') throw Error('No response');
        return { ...portrait, width: 1280, height: 720 };
      },
    };
    await assert.rejects(readBrowserFrame(channel, active, true, resize), {
      status: 503,
      reason: 'browser_input_unconfirmed',
    });
    assert.deepEqual(calls, ['browserInput', 'capture']);
  }
});

test('a slow layout gets a new frame after the original resize completes', async () => {
  const calls: string[] = [];
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const channel = {
    async request(command: string) {
      calls.push(command);
      if (command === 'browserInput') await pending;
      if (calls.length === 2) {
        finish();
        return { ...portrait, width: 1280, height: 720 };
      }
      return portrait;
    },
  };
  const frame = await readBrowserFrame(channel, active, true, resize);
  assert.deepEqual(frame.viewport, { width: 360, height: 465 });
  assert.deepEqual(calls, ['browserInput', 'capture', 'capture']);
});

test('capture retries are bounded and do not repeat timeouts or malformed frames', async () => {
  for (const failure of ['decline', 'timeout', 'invalid', 'viewport']) {
    let calls = 0;
    const channel = {
      async request() {
        calls++;
        if (failure === 'decline') throw new AdapterDeclined();
        if (failure === 'timeout') throw Error('Response lost');
        if (failure === 'viewport') return { ...portrait, width: 0 };
        return { ...portrait, jpeg: '' };
      },
    };
    await assert.rejects(readBrowserFrame(channel, active, true), {
      status: 503,
      reason: 'browser_capture_unavailable',
    });
    assert.equal(calls, failure === 'decline' ? 2 : 1);
  }
});

test('the browser closing during a capture cannot revive it or start a retry', async () => {
  for (const decline of [true, false]) {
    let open = true;
    let calls = 0;
    const channel = {
      async request() {
        calls++;
        open = false;
        if (decline) throw new AdapterDeclined();
        return portrait;
      },
    };
    await assert.rejects(
      readBrowserFrame(channel, () => open, true),
      {
        status: 503,
        reason: 'browser_disconnected',
      },
    );
    assert.equal(calls, 1);
  }
});

test('older image replies can still omit the viewport and long page text is bounded', async () => {
  const request = async () => ({ jpeg: '/9j/', page: 'a'.repeat(900) });
  const frame = await readBrowserFrame({ request }, active, false);
  assert.equal(frame.viewport, undefined);
  assert.equal(frame.page.length, 512);
});
