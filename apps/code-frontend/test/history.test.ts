import { emptyChanges, taskStateLabel, taskLabels } from '../src/state/taskStatus.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { repositorySelection, selectionId } from '../src/state/selection.ts';
import { groupRecentTasks, navigationRows } from '../src/components/navigation/navigationRows.ts';
import { refreshTaskIndex, updateTaskIndex } from '../src/components/navigation/taskIndex.ts';
import {
  endOf,
  extendWindow,
  refreshWindow,
  tailOf,
} from '../../../packages/code-preview-client/src/history/turnWindow.ts';

test('only session identifiers accepted by Code routes can be restored', () => {
  assert.equal(selectionId('a-B_01'), 'a-B_01');
  assert.equal(selectionId('a'.repeat(128)), 'a'.repeat(128));
  for (const invalid of [null, '', 'a/b', 'a?x', 'a#anchor', 'a'.repeat(129)]) {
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

  const index = refreshTaskIndex([], rows);
  const full = navigationRows(index, organization, '', true);
  assert.equal(full.matches.length, 9999);
  assert.deepEqual(full.previous, [rows[75]]);
  assert.deepEqual(full.pinned, [rows[9000], rows[0]]);
  assert.deepEqual(full.folders.get('docs'), full.pinned);
  assert.equal(full.references.get(rows[0].id), 'gaia/0');
  assert.equal(rows[0].id, '0');

  const project = navigationRows(index, organization, 'publishing', false);
  assert.deepEqual(project.matches, [rows[9000], rows[75], rows[0]]);
  assert.deepEqual(project.previous, []);
  const single = navigationRows(index, organization, 'gaia/0', true);
  assert.deepEqual(single.matches, [rows[0]]);
  assert.equal(single.references.size, 0);
});

test('delegated tasks only group under a visible parent in unfiltered Recents', () => {
  const root = {
    id: 'parent', title: 'Release notes', repository: 'App', branch: 'main', host: 'Managed',
    state: 'review' as const, model: 'test', version: 2, updatedAt: '2026-01-01T00:00:00Z',
  };
  const child = { ...root, id: 'child', parentTaskId: root.id, repository: 'Widget', state: 'running' as const };
  const blocked = { ...child, id: 'blocked', state: 'blocked' as const };
  const failed = { ...child, id: 'failed', state: 'failed' as const };
  const rows = [child, root, blocked, failed];
  const organization = {
    version: 1, projects: [{ id: 'docs', name: 'Publishing', pinned: false }],
    items: [{ sessionId: child.id, projectId: 'docs', pinned: true }],
  };
  const full = navigationRows(rows, organization, '', true);
  assert.deepEqual(groupRecentTasks(full.matches, root.id), [root, blocked, failed]);
  assert.deepEqual(groupRecentTasks(full.matches, child.id), rows);
  assert.deepEqual(full.active, [child]);
  assert.deepEqual(full.pinned, [child]);
  assert.deepEqual(full.folders.get('docs'), [child]);
  assert.deepEqual(navigationRows(rows, organization, '#child', true).matches, [child]);
  const archived = { ...organization, items: [{ sessionId: root.id, pinned: false, archivedVersion: 2 }] };
  assert.deepEqual(groupRecentTasks(navigationRows(rows, archived, '', true).matches, ''), [child, blocked, failed]);
});

test('active and attention filters respect search, pinning and the current archive version', () => {
  const states = ['running', 'queued', 'stopping', 'review', 'blocked', 'failed', 'stopped', 'running'] as const;
  const rows = states.map(
    (state, i) => ({
      id: String(i),
      title: i === 1 ? 'Release notes' : 'Calendar',
      repository: 'App',
      branch: 'gaia/' + i,
      host: 'Managed',
      model: 'test',
      version: 2,
      updatedAt: new Date(i * 1000).toISOString(),
      state,
      question: i === 3 ? { id: 'q', text: 'Which date?', options: [] } : undefined,
      approval: i === 0 ? { id: 'a', summary: 'Run checks?', tools: [], createdAt: '' } : undefined,
    }),
  );
  const organization = {
    projects: [],
    version: 1,
    items: [
      { sessionId: '0', pinned: true, archivedVersion: 1 },
      { sessionId: '7', pinned: false, archivedVersion: 2 },
    ],
  };
  const index = refreshTaskIndex([], rows);
  const full = navigationRows(index, organization, '', true);
  assert.deepEqual(full.active, [rows[7], rows[2], rows[1], rows[0]]);
  assert.deepEqual(full.attention, [rows[5], rows[4], rows[3], rows[0]]);
  const release = navigationRows(index, organization, 'release', true);
  assert.deepEqual(release.active, [rows[1]]);
  assert.deepEqual(release.attention, []);
});

test('passive updates preserve task positions until a manual refresh restores recency', () => {
  const tasks = Array.from({ length: 16 }, (_, i) => ({
    id: String(i),
    title: 'Create a new workspace file for trial ' + i,
    repository: 'Calendar',
    branch: 'trial-' + i,
    host: 'Managed',
    state: 'running' as const,
    model: 'test',
    version: 1,
    updatedAt: new Date(i * 1000).toISOString(),
  }));
  const initial = refreshTaskIndex([], tasks);
  assert.equal(initial[0].id, '15');
  const streamed = updateTaskIndex(initial, {
    ...tasks[3],
    version: 3,
    updatedAt: new Date(40000).toISOString(),
  });
  const incoming = tasks.map((row, i) => ({
    ...row,
    version: 2,
    updatedAt: new Date((30 - i) * 1000).toISOString(),
  }));
  const live = refreshTaskIndex(streamed, incoming);
  const navigation = navigationRows(live, undefined, 'workspace', true);
  assert.deepEqual(navigation.active.map((task) => task.id), initial.map((task) => task.id));
  assert.equal(navigation.references.get(tasks[0].id), 'trial-0');
  assert.equal(navigation.active[12].version, 3);
  assert.equal(refreshTaskIndex(live, incoming), live);

  const refreshed = refreshTaskIndex(live, incoming, true);
  assert.equal(refreshed[0].id, '3');
  assert.equal(refreshed[1].id, '0');
  const replacement = { ...tasks[0], id: 'new' };
  const changed = refreshTaskIndex(refreshed, [replacement, ...incoming.slice(1)]);
  assert.equal(changed[0].id, '3');
  assert.equal(changed.at(-1)?.id, 'new');
  assert.ok(!changed.some((row) => row.id === '0'));
});

test('same-title checkouts can be told apart before their individual branches are ready', () => {
  const rows = ['12345678-00000001', '12345678-00000002', 'abcdefgh-00000001', 'task', 'other'].map((id, i) => ({
    id,
    title: 'Test workspace',
    repository: i === 4 ? 'Other' : 'Calendar',
    branch: ['main', 'main', '', 'trial', 'main'][i],
    host: 'Managed',
    model: 'test',
    state: 'queued' as const,
    version: 1,
    updatedAt: new Date().toISOString(),
  }));
  const navigation = navigationRows(rows, undefined, '', false);
  assert.deepEqual([...navigation.references.values()], ['#00000001', '#00000002', '#abcdefgh', 'trial']);
  assert.deepEqual(navigationRows(rows, undefined, '#00000002', false).matches, [rows[1]]);
  assert.deepEqual(navigationRows(rows, undefined, '#', false).matches, []);
  assert.deepEqual(navigationRows(rows, undefined, 'abcd', false).matches, []);
});

test('sidebar retains newer task status across switches without retaining session content', () => {
  const task = {
    id: 'calendar',
    title: 'Check dates',
    repository: 'App',
    branch: 'gaia/task',
    host: 'Managed',
    model: 'test',
    version: 1,
    updatedAt: '2026-01-02',
    state: 'running' as const,
    question: { id: 'q', text: 'Which date?', options: [] },
  };
  const rows = [task];
  const session = {
    ...task,
    question: undefined,
    state: 'review' as const,
    version: 2,
    history: [{ prompt: 'Long conversation' }],
    debugEvidence: [{ jpeg: 'image', revision: 'abc', label: 'Preview' }],
    review: { diff: 'patch' },
  };
  const updated = updateTaskIndex(rows, session);
  assert.equal(rows[0].state, 'running');
  assert.equal(updated[0].state, 'review');
  assert.equal(updated[0].question, undefined);
  for (const key of ['history', 'debugEvidence', 'review']) assert.equal(key in updated[0], false);
  assert.equal(updateTaskIndex(updated, task), updated);
  assert.equal(updateTaskIndex(rows, { ...session, id: 'another' }), rows);
  assert.equal(refreshTaskIndex(updated, [{ ...updated[0] }]), updated);
  assert.deepEqual(refreshTaskIndex(updated, rows), updated);
  const latest = { ...task, version: 3 };
  assert.deepEqual(refreshTaskIndex(updated, [latest]), [latest]);
  assert.deepEqual(refreshTaskIndex(updated, []), []);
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

test('finished tasks are completed independently of the review evidence', () => {
  assert.equal(taskLabels.review, 'Completed');
  assert.equal(taskStateLabel('review'), 'Completed');
  assert.equal(taskStateLabel('running'), 'running');
  assert.equal(taskStateLabel('stopped'), 'stopped');
  assert.equal(taskStateLabel('failed'), 'failed');
});

test('the Changes pane stops promising a snapshot when the task ends', () => {
  for (const state of ['failed', 'stopped', 'blocked'] as const) {
    assert.doesNotMatch(emptyChanges(state, false), /waiting/i);
    assert.equal(emptyChanges(state, true), 'No changes in this view.');
  }
  assert.match(emptyChanges('running', false), /waiting/i);
  assert.match(emptyChanges('stopped', false), /stopped/i);
});

test('attention, archive and search count only current, visible task occurrences', () => {
  const failure = { id: 'failure', phase: 'verification', outcome: 'failed', retryCheck: false } as const;
  const base = {
    id: 'review', title: 'Calendar', repository: 'App', branch: 'main', host: 'Managed',
    state: 'review' as const, model: 'test', version: 2, updatedAt: '',
  };
  const running = { ...base, id: 'running', state: 'running' as const };
  const blocked = { ...base, id: 'blocked', state: 'blocked' as const };
  const rows = [{ ...blocked, version: 1 }, running, blocked, base, running];
  const item = { sessionId: 'blocked', archivedVersion: 2, pinned: true };
  const org = { version: 12, projects: [], items: [item, { ...item, sessionId: running.id }] };
  const initial = navigationRows(rows, undefined, '', true);
  assert.deepEqual(initial.matches, [blocked, running, base]);
  assert.deepEqual(initial.attention, [blocked]);
  const archived = navigationRows(rows, org, 'calendar', true);
  assert.deepEqual(archived.matches, [running, base]);
  assert.deepEqual(archived.active, [running]);
  assert.deepEqual(archived.attention, []);
  assert.deepEqual(archived.previous, [blocked]);
  assert.deepEqual(navigationRows(rows, org, 'other', true).previous, []);
  const incident = { ...base, version: 3, failure };
  const saved = { ...org, items: [{ ...item, sessionId: 'review', acknowledgedFailureId: failure.id }] };
  assert.deepEqual(navigationRows([incident], saved, '', true).attention, []);
  const again = { ...incident, failure: { ...failure, id: 'new' } };
  assert.deepEqual(navigationRows([again], saved, '', true).attention, [again]);
});
