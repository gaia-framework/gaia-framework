import assert from 'node:assert/strict';
import test from 'node:test';
import {
  endOf,
  extendWindow,
  refreshWindow,
  tailOf,
} from '../../../packages/code-preview-client/src/history/turnWindow.ts';

test('reads every turn in a long legacy conversation without accumulating rendered rows', () => {
  const history = Array.from({ length: 100003 }, (_, i) => ({ prompt: String(i) }));
  let page = tailOf({ history });
  assert.equal(page.historyStart, 99963);
  while (page.historyStart > 0) {
    const start = Math.max(0, page.historyStart - 40);
    page = extendWindow(
      page,
      { historyStart: start, history: history.slice(start, page.historyStart) },
      'earlier',
    );
    assert.equal(page.historyStart, start);
    assert.ok(page.history.length <= 80);
    assert.equal(page.history.at(-1)?.prompt, String(endOf(page) - 1));
  }

  while (endOf(page) < history.length) {
    const start = endOf(page);
    page = extendWindow(page, { historyStart: start, history: history.slice(start, start + 40) }, 'later');
    assert.equal(page.history[0].prompt, String(page.historyStart));
    assert.ok(page.history.length <= 80);
  }
  assert.equal(page.history.at(-1)?.prompt, '100002');
});

test('live updates replace overlapping turns without moving an older range', () => {
  const tail = { historyStart: 91, history: [{ prompt: 'final' }, { prompt: 'new' }] };
  const old = { historyStart: 2, history: [{ prompt: 'older' }] };
  assert.equal(refreshWindow(old, tail), old);
  const active = { historyStart: 90, history: [{ prompt: 'earlier' }, { prompt: 'streaming' }] };
  assert.deepEqual(refreshWindow(active, tail).history, [{ prompt: 'earlier' }, { prompt: 'final' }]);
  assert.throws(() => extendWindow(active, old, 'earlier'));
  assert.throws(() => extendWindow(active, tail, 'later'));
});
