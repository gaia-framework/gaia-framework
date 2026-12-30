import { emptyChanges } from '../src/state/taskStatus.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { repositorySelection, selectionId } from '../src/state/selection.ts';
import { navigationRows } from '../src/components/navigation/navigationRows.ts';
import {
  endOf,
  extendWindow,
  refreshWindow,
  tailOf,
} from '../../../packages/code-preview-client/src/history/turnWindow.ts';

test('only session identifiers accepted by Code routes can be restored', () => {
  assert.equal(selectionId('a-B_01'), 'a-B_01');
  for (const invalid of [null, '', 'a/b', 'a?x', 'a#anchor', 'a'.repeat(101)]) {
    assert.equal(selectionId(invalid), '');
  }
});

test('a revoked repository needs an explicit replacement even after later refreshes', () => {
  const targets = [{ id: 'first' }, { id: 'second' }];
  assert.equal(repositorySelection(undefined, []), undefined);
  assert.equal(repositorySelection(undefined, targets), 'first');
  assert.equal(repositorySelection('second', targets), 'second');
  const revoked = repositorySelection('second', [targets[0]]);
  assert.equal(revoked, '');
  assert.equal(repositorySelection(revoked, targets), '');
});

test('project search and pinning include deep matches while keeping archives version-aware', () => {
  const rows = Array.from({ length: 10000 }, (_, index) => ({
    id: String(index),
    title: 'Release notes',
    branch: 'gaia/' + index,
    repository: 'App',
    host: 'Managed',
    state: 'review' as const,
    model: 'test',
    version: 2,
    updatedAt: new Date(index * 1000).toISOString(),
  }));
  const organization = {
    version: 1,
    projects: [{ id: 'docs', name: 'Publishing', pinned: true }],
    items: ['0', '75', '9000'].map((sessionId) => ({
      sessionId,
      projectId: 'docs',
      pinned: true,
      archivedVersion: sessionId === '75' ? 2 : 1,
    })),
  };

  const full = navigationRows(rows, organization, '', true);
  assert.equal(full.matches.length, 9999);
  assert.deepEqual(full.previous, [rows[75]]);
  assert.deepEqual(full.pinned, [rows[9000], rows[0]]);
  assert.deepEqual(full.folders.get('docs'), full.pinned);
  assert.equal(full.repeated(rows[0]), true);
  assert.equal(rows[0].id, '0');

  const project = navigationRows(rows, organization, 'publishing', false);
  assert.deepEqual(project.matches, [rows[9000], rows[75], rows[0]]);
  assert.deepEqual(project.previous, []);
  const single = navigationRows(rows, organization, 'gaia/0', true);
  assert.deepEqual(single.matches, [rows[0]]);
  assert.equal(single.repeated(rows[0]), false);
});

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

test('the Changes pane stops promising a snapshot when the task ends', () => {
  for (const state of ['failed', 'stopped', 'blocked'] as const) {
    assert.doesNotMatch(emptyChanges(state, false), /waiting/i);
    assert.equal(emptyChanges(state, true), 'No changes in this view.');
  }
  assert.match(emptyChanges('running', false), /waiting/i);
  assert.match(emptyChanges('stopped', false), /stopped/i);
});
