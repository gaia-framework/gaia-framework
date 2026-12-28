import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startActivity } from '../../../../src/modules/code/domain/Activity.js';
import { project, type Task } from '../../../../src/modules/code/domain/Session.js';
import { Journal } from '../../../../src/modules/code/infrastructure/persistence/Journal.js';

function taskWithTurns(count: number): Task {
  return {
    id: 'session',
    owner: 'owner',
    version: 1,
    state: 'review',
    updatedAt: new Date().toISOString(),
    branch: 'main',
    targetId: 'project',
    title: 'Long session',
    repository: 'demo',
    host: 'managed',
    model: 'test',
    policy: 'v1',
    message: 'ready',
    comments: [],
    checkpoints: [],
    history: Array.from({ length: count }, (_, i) => ({ prompt: 'Question ' + i, summary: 'Reply ' + i })),
  };
}

describe('Code conversation history', function () {
  this.timeout(30000);
  let dir: string;
  let journal: Journal;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'code-history-'));
    journal = new Journal(dir);
  });

  afterEach(() => {
    journal.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('opens a legacy 100,000-turn session and keeps all pages addressable after restart', () => {
    const task = taskWithTurns(100000);
    const db = journal.db;
    db.prepare('INSERT INTO jobs VALUES(?,?,?,?)').run(
      task.id,
      task.owner,
      task.updatedAt,
      JSON.stringify(task),
    );
    journal.close();
    journal = new Journal(dir);
    const live = journal.get('owner', 'session');
    assert.equal(live.updatedAt, task.updatedAt);
    assert.equal(live.version, task.version);
    const snapshot = project(live, true);
    assert.ok('history' in snapshot);
    assert.equal(snapshot.historyStart, 99960);
    assert.equal(snapshot.historyTotal, 100000);
    assert.equal(snapshot.history.length, 40);
    assert.ok(JSON.stringify(snapshot).length < 5000);
    assert.throws(() => journal.get('other', 'session'), { status: 404 });

    const { turns } = journal;
    for (let start = 0; start < 100000; start += 40) {
      const page = turns.page(live, { start: String(start) });
      assert.equal(page.history.length, 40);
      assert.equal(page.historyStart, start);
      page.history.forEach((turn, i) => assert.equal(turn.summary, 'Reply ' + (start + i)));
    }

    live.history.push({ prompt: 'Another question' });
    journal.save(live);
    assert.equal(turns.at(live, 0)?.model, 'test');
    assert.equal(turns.at(live, 99960)?.summary, 'Reply 99960');
    assert.equal(turns.at(live, 100000)?.prompt, 'Another question');
    assert.equal(turns.page(live, { before: '1' }).history.length, 1);
    assert.equal(turns.page(live, { start: '99960' }).history.at(-1)?.summary, 'Reply 99999');
    assert.equal(turns.page(live, { before: '99961' }).historyStart, 99921);
    assert.deepEqual(turns.page(live, { before: '0' }).history, []);
    for (const query of [
      { before: '1', start: '0' },
      { before: '-1' },
      { start: '100002' },
      { start: ['0'] },
    ]) {
      assert.throws(() => turns.page(live, query), { status: 400 });
    }
    journal.close();
    journal = new Journal(dir);
    assert.equal(journal.get('owner', 'session').historyStart, 99961);
    assert.equal(journal.turns.at(live, 0)?.summary, 'Reply 0');
  });

  it('preserves old tool details through pruning, rollback and deletion', () => {
    const task = taskWithTurns(40);
    const activity = startActivity('a');
    activity.entries.push({ id: 'read', kind: 'tool', at: task.updatedAt, text: 'Inspect', hasDetail: true });
    task.history[0].activity = activity;
    const body = { output: 'Hello', truncated: false };
    journal.save(task, [], false, { entry: 'read', body });
    task.history.push({ prompt: 'next', activity: { ...startActivity('b'), omitted: 1 } });
    journal.db.exec(
      "CREATE TRIGGER fail_save BEFORE UPDATE ON jobs BEGIN SELECT RAISE(ABORT, 'interrupted'); END",
    );
    const { version, updatedAt } = task;
    assert.throws(() => journal.save(task), /interrupted/);
    assert.equal(task.version, version);
    assert.equal(task.updatedAt, updatedAt);
    assert.equal(task.history.length, 41);
    assert.equal(task.historyStart, undefined);
    assert.equal(journal.db.prepare('SELECT count(*) AS n FROM code_turns').get()?.n, 0);
    journal.db.exec('DROP TRIGGER fail_save');
    journal.save(task);
    assert.equal(task.version, version + 1);
    assert.equal(task.history.length, 40);
    assert.deepEqual(journal.activityDetail(task, 'read'), body);
    journal.db.prepare('DELETE FROM jobs WHERE id=?').run(task.id);
    assert.equal(journal.turns.at(task, 0), undefined);
    assert.throws(() => journal.activityDetail(task, 'read'), { status: 404 });
  });
});
