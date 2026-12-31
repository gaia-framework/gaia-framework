import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CheckMonitor } from '../../../../src/infrastructure/code/workspace/CheckMonitor.js';
import type { Task } from '../../../../src/modules/code/domain/Session.js';

describe('GitHub check monitoring', () => {
  const now = 1_800_000_000_000;
  const due = now + 30_000;
  const row: Task = {
    id: 'calendar', owner: 'alice', version: 1, state: 'review', updatedAt: '', branch: 'feature/day',
    targetId: 'calendar', title: 'Update calendar', repository: 'Calendar', host: 'managed', model: 'test',
    policy: 'v1', message: '', history: [], comments: [], checkpoints: [], pushed: 'a'.repeat(40),
  };
  const reports: string[] = [];
  let db: DatabaseSync;
  let monitor: CheckMonitor;

  beforeEach(() => {
    reports.length = 0;
    db = new DatabaseSync(':memory:');
    monitor = new CheckMonitor(db);
  });

  afterEach(() => {
    if (db.isOpen) db.close();
  });

  const report = async ({ status }: { status: string }) => { reports.push(status); };

  it('does not schedule terminal checks or disclose another owner’s watch', async () => {
    for (const state of ['passed', 'failed']) {
      assert.deepEqual(monitor.watch(row, 'a', state, now), { sha: row.pushed, status: state, state });
      assert.equal(monitor.status(row)?.status, state);
      assert.equal(monitor.status({ ...row, pushed: undefined }), undefined);
      assert.equal(monitor.status({ ...row, pushed: 'b'.repeat(40) }), undefined);
      assert.equal(monitor.status({ ...row, owner: 'other' }), undefined);
    }
    let reads = 0;
    await monitor.tick(async () => { reads++; return 'pending'; }, report, due);
    assert.equal(reads, 0);
    assert.deepEqual(reports, []);
  });

  it('resumes a pending watch from SQLite and reports completion only once', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'gaia-code-monitor-'));
    const file = join(folder, 'monitor.db');
    db.close();
    try {
      db = new DatabaseSync(file);
      new CheckMonitor(db).watch(row, 'account', 'unknown', now);
      db.close();
      db = new DatabaseSync(file);
      monitor = new CheckMonitor(db);
      const observed: string[] = [];
      const read = async (watch: { authority: string; sha: string }) => {
        observed.push(watch.authority, watch.sha);
        return 'passed';
      };
      await monitor.tick(read, report, due - 1);
      assert.deepEqual(observed, []);
      await monitor.tick(read, report, due);
      await monitor.tick(read, report, due + 120_000);
      assert.deepEqual(observed, ['account', row.pushed]);
      assert.deepEqual(reports, ['passed']);
      assert.equal(monitor.status(row)?.status, 'passed');
    } finally {
      if (db.isOpen) db.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('backs off on temporary read failures and resumes normal polling', async () => {
    monitor.watch(row, 'account', 'pending', now);
    let attempts = 0;
    const read = async () => {
      attempts++;
      if (attempts === 1) throw new Error('Network unavailable');
      return attempts === 2 ? 'pending' : 'failed';
    };
    await monitor.tick(read, report, due);
    await monitor.tick(read, report, due + 119_999);
    assert.equal(attempts, 1);
    await monitor.tick(read, report, due + 120_000);
    await monitor.tick(read, report, due + 179_999);
    assert.equal(attempts, 2);
    await monitor.tick(read, report, due + 180_000);
    assert.equal(attempts, 3);
    assert.deepEqual(reports, ['failed']);
  });

  it('stops silently when authority has been revoked and expires without another read', async () => {
    monitor.watch(row, 'account', 'pending', now);
    let reads = 0;
    const read = async () => { reads++; return 'revoked'; };
    await monitor.tick(read, report, due);
    await monitor.tick(read, report, due + 120_000);
    assert.equal(monitor.status(row)?.status, 'revoked');
    assert.deepEqual(reports, []);
    monitor.watch(row, 'new-account', 'pending', now);
    await monitor.tick(read, report, now + 86_400_000);
    assert.equal(reads, 1);
    assert.deepEqual(reports, ['expired']);
  });

  it('ignores an in-flight response after a replacement with another authority at the same timestamp', async () => {
    monitor.watch(row, 'old', 'pending', now);
    await monitor.tick(async () => {
      monitor.watch(row, 'new', 'pending', now);
      return 'passed';
    }, report, due);
    assert.equal(monitor.status(row)?.status, 'watching');
    assert.deepEqual(reports, []);
    await monitor.tick(async watch => watch.authority === 'new' ? 'failed' : 'passed', report, due);
    assert.deepEqual(reports, ['failed']);
  });

  it('never applies an old result to a replacement owner, SHA or later subscription', async () => {
    const next = { ...row, owner: 'bob' };
    monitor.watch(row, 'account', 'pending', now);
    await monitor.tick(async () => {
      monitor.watch(next, 'account', 'pending', now);
      return 'passed';
    }, report, due);
    assert.equal(monitor.status(next)?.status, 'watching');
    const moved = { ...next, pushed: 'b'.repeat(40) };
    await monitor.tick(async () => {
      monitor.watch(moved, 'account', 'pending', now);
      return 'passed';
    }, report, due);
    await monitor.tick(async () => {
      monitor.watch(moved, 'account', 'pending', now + 1);
      return 'failed';
    }, report, due);
    assert.equal(monitor.status(moved)?.status, 'watching');
    assert.deepEqual(reports, []);
  });

  it('serializes overlapping ticks, bounds each batch and survives a notification error', async () => {
    for (let i = 0; i < 17; i++) monitor.watch({ ...row, id: String(i) }, 'account', 'pending', now);
    const ids = new Set<string>();
    const read = async ({ task }: { task: string }) => { ids.add(task); return 'passed'; };
    const notify = async () => { throw new Error('No delivery'); };
    await Promise.all([monitor.tick(read, notify, due), monitor.tick(read, report, due)]);
    assert.equal(ids.size, 16);
    await monitor.tick(read, report, due);
    assert.equal(ids.size, 17);
    assert.deepEqual(reports, ['passed']);
  });

  it('allows shutdown during a poll without touching a closed database', async () => {
    monitor.watch(row, 'account', 'pending', now);
    await monitor.tick(async () => { db.close(); return 'failed'; }, report, due);
    await monitor.tick(async () => 'failed', report, due);
    assert.deepEqual(reports, []);
  });
});
