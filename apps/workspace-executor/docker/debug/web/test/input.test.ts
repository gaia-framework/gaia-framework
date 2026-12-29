import assert from 'node:assert/strict';
import { test } from 'node:test';
import { capture, interact } from '../browser/input.js';
import type { Gesture } from '../browser/protocol.js';
import { remoteFixture } from './fixture.js';

const origin = 'http://127.0.0.1:9701';

test('editing and wheel gestures use the current guest viewport', async () => {
  const calls: object[] = [];
  const remote = remoteFixture((method, args) => {
    calls.push({ method, ...args });
  });
  await interact(remote, origin, { operation: 'key', key: 'Shift+Tab' });
  await interact(remote, origin, { operation: 'text', text: 'Café' });
  const wheel = { x: 92, y: 374, deltaX: 0, deltaY: -400 };
  await interact(remote, origin, { operation: 'scroll', ...wheel });
  const tab = {
    method: 'Input.dispatchKeyEvent',
    code: 'Tab',
    key: 'Tab',
    modifiers: 8,
    windowsVirtualKeyCode: 9,
  };
  assert.deepEqual(calls, [
    { ...tab, type: 'rawKeyDown', text: undefined },
    { ...tab, type: 'keyUp' },
    { method: 'Input.insertText', text: 'Café' },
    { method: 'Input.dispatchMouseEvent', type: 'mouseWheel', ...wheel },
  ]);
  await assert.rejects(interact(remote, origin, { operation: 'key', key: 'unknown' }));
  const malformed: Gesture = JSON.parse('{"operation":"unknown"}');
  await assert.rejects(interact(remote, origin, malformed));
});

test('history is limited to adjacent entries from the running app', async () => {
  const entries = ['about:blank', origin, origin + '/details', 'http://127.0.0.1:9702'].map((url, id) => ({
    url,
    id,
  }));
  let currentIndex = 1;
  const remote = remoteFixture((method, args) => {
    if (method === 'Page.getNavigationHistory') return { entries, currentIndex };
    assert.equal(method, 'Page.navigateToHistoryEntry');
    assert.equal(typeof args.entryId, 'number');
    currentIndex = Number(args.entryId);
  });
  for (const [operation, expected] of [
    ['back', 1],
    ['forward', 2],
    ['forward', 2],
    ['back', 1],
  ] as const) {
    await interact(remote, origin, { operation });
    assert.equal(currentIndex, expected);
  }
});

test('capture retries dense frames with lower quality and keeps the viewport fixed', async () => {
  const qualities: number[] = [];
  const remote = remoteFixture((method, params) => {
    assert.equal(method, 'Page.captureScreenshot');
    assert.deepEqual(Object.keys(params).sort(), ['format', 'quality']);
    assert.ok(typeof params.quality === 'number');
    qualities.push(params.quality);
    return { data: params.quality > 20 ? 'x'.repeat(500000) : 'frame' };
  });
  assert.equal(await capture(remote), 'frame');
  assert.deepEqual(qualities, [75, 45, 20]);
  await assert.rejects(
    capture(remoteFixture(() => ({ data: 'x'.repeat(500000) }))),
    /too detailed/,
  );
});

test('dense fallback samples the scrolled visible region without changing CSS dimensions', async () => {
  const viewport = { width: 2560, height: 1440 };
  const remote = remoteFixture((method, params) => {
    if (method === 'Page.getLayoutMetrics') {
      return { cssVisualViewport: { pageX: 47, pageY: 1560 } };
    }
    assert.equal(method, 'Page.captureScreenshot');
    if (!params.clip) return { data: 'x'.repeat(500000) };
    assert.deepEqual(params.clip, { ...viewport, x: 47, y: 1560, scale: 0.5 });
    return { data: 'scaled' };
  });
  assert.equal(await capture(remote, viewport), 'scaled');
});
