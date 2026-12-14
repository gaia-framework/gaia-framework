import assert from 'node:assert/strict';
import type { Watcher, WatcherCheck } from '../../watchers/domain/Watcher.js';
import { defaults, iso, type Candidate } from './Insight.js';
import { allowsNotification } from './Interruption.js';
import { checkWatcherHistory, watcherFailure } from './WatcherFailures.js';

describe('Watcher failure history', () => {
  const start = Date.parse('2026-12-14T08:00:00Z');
  const slot = (minute: number) => iso(start + minute * 60_000);
  const generic = 'Watcher check could not complete';
  const watcher = {
    id: 'resource',
    revision: 4,
    schedule: { intervalSeconds: 600 },
    lastGoodCheckId: 'baseline',
    lastError: generic,
    status: 'active',
    updatedAt: slot(31),
    conversationId: 'origin',
  } as Watcher;
  const item = { kind: 'failure', classification: 'verified', actions: ['draft', 'investigate'] } as Candidate;
  const checks = [10, 20, 30].map((minute) => ({
    id: String(minute),
    watcherId: watcher.id,
    revision: watcher.revision,
    scheduledAt: slot(minute),
    completedAt: slot(minute + 1),
    status: 'failed',
    priorCheckId: watcher.lastGoodCheckId,
    summary: generic,
  } as WatcherCheck));
  const changed = (patch: Partial<WatcherCheck>) => [checks[0], { ...checks[1], ...patch }, checks[2]];

  it('shows independent failures in the inbox without diagnosing or interrupting', () => {
    assert.ok(checkWatcherHistory(watcher, start, Date.parse(slot(32))));
    const result = watcherFailure(item, watcher, checks, start)!;
    assert.equal(result.kind, 'failure');
    assert.equal(result.evidence.length, 3);
    assert.equal(result.evidence[0].observedAt, slot(31));
    assert.match(result.evidence[0].excerpt, /08:30/);
    assert.match(result.why, /not been confirmed/);
    assert.equal(allowsNotification(result, defaults(), true), false);
    assert.deepEqual(result.actions, ['draft', 'investigate']);
  });

  it('rejects another resource, version, checkpoint, retry or overlapping interval', () => {
    for (const patch of [
      { watcherId: 'other' }, { revision: 3 }, { priorCheckId: 'other' },
      { id: '10' }, { scheduledAt: slot(10) }, { scheduledAt: slot(19) },
      { completedAt: slot(30) }, { completedAt: null }, { status: 'processing' as const },
      { scheduledAt: 'invalid' }, { status: 'cancelled' as const },
    ]) assert.equal(watcherFailure(item, watcher, changed(patch), start), undefined);
    assert.equal(watcherFailure(item, { ...watcher, schedule: undefined }, checks, start), undefined);
  });

  it('honors grant start, paused state, and newer successes including late completions', () => {
    assert.equal(checkWatcherHistory({ ...watcher, status: 'paused' }, start, Date.parse(slot(32))), false);
    assert.equal(watcherFailure(item, watcher, checks, Date.parse(slot(11))), undefined);
    for (const minute of [0, 40]) {
      const success: WatcherCheck = {
        ...checks[0], id: 'good', scheduledAt: slot(minute), completedAt: slot(41), status: 'completed',
      };
      assert.equal(watcherFailure(item, watcher, [...checks, success], start), undefined);
    }
  });

  it('rejects an edited Watcher and does not query history across grant boundaries', () => {
    const updated = Date.parse(watcher.updatedAt);
    assert.equal(checkWatcherHistory(watcher, updated + 1, updated + 2), false);
    assert.equal(checkWatcherHistory(watcher, start, updated - 1), false);
    const revised = { ...checks[0], revision: watcher.revision + 1 };
    assert.equal(watcherFailure(item, watcher, [...checks, revised], start), undefined);
  });

  it('uses only known matching reasons and never discloses arbitrary error details', () => {
    const reason = 'The watcher model is unavailable.';
    const attention: Watcher = { ...watcher, status: 'needs_attention', lastError: reason };
    const matching = checks.map((x) => ({ ...x, summary: ' THE watcher  model is unavailable ' }));
    assert.equal(watcherFailure(item, attention, matching, start)?.kind, 'trend');
    assert.equal(watcherFailure(item, attention, checks.slice(1), start), item);
    for (const summary of ['The bound resource changed.', 'private provider message']) {
      const mixed = watcherFailure(item, attention, [...matching.slice(1), { ...matching[0], summary }], start)!;
      assert.equal(mixed.kind, 'failure');
      assert.equal(JSON.stringify(mixed).includes(summary), false);
    }
  });
});
