import assert from 'node:assert/strict';
import test from 'node:test';
import { browserInput, browserPoint, browserViewport } from './BrowserInput.js';
import { CodeError } from '../Guard.js';

test('browser input projects only the requested gesture', () => {
  for (const gesture of [
    { operation: 'text', text: ' ' },
    { operation: 'text', text: '世界 🌏' },
    { operation: 'text', text: 'x'.repeat(1024) },
    { operation: 'key', key: 'Shift+Tab' },
    { operation: 'scroll', x: 0, y: 719, deltaX: -1200, deltaY: 1200 },
    { operation: 'back' },
    { operation: 'forward' },
    { operation: 'reload' },
    { operation: 'resize', width: 375, height: 804 },
  ]) {
    assert.deepEqual(browserInput({ ...gesture, method: 'other', url: '/test', id: 7 }), gesture);
  }
  assert.deepEqual(browserPoint({ x: 1279, y: 0, clickCount: 4 }), { x: 1279, y: 0 });
});

test('browser gestures use CSS coordinates in the last acknowledged viewport', () => {
  const portrait = browserViewport({ width: 390, height: 844 });
  const point = { x: 389, y: 843 };
  assert.deepEqual(browserPoint(point, portrait), point);
  assert.throws(() => browserPoint({ ...point, x: 390 }, portrait), CodeError);
  const scroll = { operation: 'scroll', ...point, deltaX: 0, deltaY: 40 };
  assert.deepEqual(browserInput(scroll, portrait), scroll);
  assert.throws(() => browserInput({ ...scroll, y: 844 }, portrait), CodeError);
  const wide = browserViewport({ width: 4096, height: 3072 });
  assert.ok(wide.width * wide.height <= 8388608);
  assert.ok(Math.abs(wide.width / wide.height - 4 / 3) < 0.001);
  assert.equal(browserPoint({ x: 1900, y: 1800 }, wide).x, 1900);
  for (const width of [undefined, 0, 159, 4097, 400.1, '411', NaN, Infinity]) {
    assert.throws(() => browserInput({ operation: 'resize', width, height: 400 }), CodeError);
    assert.throws(() => browserViewport({ width: 400, height: width }), CodeError);
  }
});

test('browser input rejects invalid keys, control characters and unbounded motion', () => {
  const wheel = { operation: 'scroll', x: 15, y: 0, deltaX: 0, deltaY: -1 };
  for (const input of [
    {},
    { operation: 'navigate' },
    { operation: 'key', key: 'F12' },
    { operation: 'key', key: ['Enter'] },
    ...['', 'x'.repeat(1025), 'line\nbreak', '\ud800', 123].map((text) => ({ operation: 'text', text })),
    { ...wheel, x: 1280 },
    { ...wheel, y: 720 },
    { ...wheel, deltaX: 1201 },
    { ...wheel, deltaY: -1201 },
    { ...wheel, deltaY: 0 },
    { ...wheel, x: 1.1 },
    { ...wheel, y: '3' },
    { ...wheel, x: -1 },
  ]) {
    assert.throws(
      () => browserInput(input),
      (error) => error instanceof CodeError && error.status === 400,
    );
  }
});
