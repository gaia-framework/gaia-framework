import { expect, it } from 'vitest';
import type { PendingConversationRun } from '../../../contexts/RunActivityContext';
import { collapseMs, recordProgress, reconcileWork, visibleWork, type Work } from './activity';

const pending = (id: string): PendingConversationRun => ({ conversationId: id, runId: 'run-' + id,
  createdAt: new Date(100).toISOString(), recoveryState: 'attached' });
const start = (id: string, now = 100, previous = new Map<string, Work>()) => recordProgress(previous,
  { runId: 'run-' + id, conversationId: id, state: 'started', hasText: true }, now, true);
const options = { text: 'expressive', background: 'all' } as const;
const active = new Map([['a', pending('a')]]);

it('shows the inline status immediately and delays only a new background window', () => {
  const records = start('a');
  expect(visibleWork(records, active, options, 'a', 100).chat?.runId).toBe('run-a');
  expect(visibleWork(records, active, options, 'a', 760).chat?.runId).toBe('run-a');
  expect(visibleWork(records, active, options, 'b', 2400).items).toHaveLength(0);
  records.get('run-a')!.shown = true;
  expect(visibleWork(records, active, options, 'b', 150).items[0].runId).toBe('run-a');
  expect(visibleWork(records, active, options, 'b', 2400).items[0].runId).toBe('run-a');
  expect(visibleWork(records, active, options, undefined, 3200).items[0].runId).toBe('run-a');
  expect(visibleWork(records, active, options, 'a', 3500).items).toHaveLength(0);
  expect(visibleWork(records, active, { ...options, text: 'off' }, 'a', 3600).chat).toBeUndefined();
});

it('does not flash a short turn or treat a missing stream, cancellation or tool completion as a win', () => {
  const records = start('a');
  const short = recordProgress(records, { runId: 'run-a', state: 'completed' }, 300, false);
  expect(visibleWork(short, new Map(), options, 'a', 320).chat).toBeUndefined();
  expect(reconcileWork(records, new Map(), 6200).size).toBe(0);
  const stopped = recordProgress(records, { runId: 'run-a', state: 'cancelled' }, 5100, false);
  expect(recordProgress(stopped, { runId: 'run-a', state: 'completed' }, 5300, false)).toBe(stopped);
  expect(visibleWork(stopped, new Map(), options, 'b', 5200).items[0].phase).toBe('cancelled');
  stopped.get('run-a')!.notifiedAt = 5200;
  expect(visibleWork(stopped, new Map(), options, 'b', 11900).items).toHaveLength(0);
});

it('retains unseen outcomes for a bounded time while the call window takes priority', () => {
  const records = recordProgress(start('a'), { runId: 'run-a', state: 'failed' }, 5000, false);
  const waiting = reconcileWork(records, new Map(), 18000);
  expect(visibleWork(waiting, new Map(), options, 'b', 18000).items[0].phase).toBe('failed');
  expect(visibleWork(waiting, new Map(), options, 'b', 70000).items).toHaveLength(0);
});

it('keeps a visible turn when pending registration precedes the stream event', () => {
  const records = reconcileWork(new Map(), active, 100);
  records.get('run-a')!.shown = true;
  const live = start('a', 101, records);
  expect(visibleWork(live, active, options, undefined, 120).items[0]).toMatchObject({
    runId: 'run-a', shown: true, expressive: true,
  });
});

it('folds into history after the eyes soften and leaves the background notice independent', () => {
  const records = recordProgress(start('a'), { runId: 'run-a', state: 'completed' }, 2000, false);
  const done = records.get('run-a')!;
  done.shown = true;
  const at = (now: number) => visibleWork(records, new Map(), options, 'a', now);
  const fallback = at(2000).nextAt;
  expect(at(3900).chat?.closing).toBe(false);
  expect(at(fallback + collapseMs).chat).toBeUndefined();
  done.relaxedAt = 2070;
  const close = at(2070).nextAt;
  expect(close).toBeLessThan(fallback);
  expect(at(close - 1).chat?.closing).toBe(false);
  expect(at(close).chat?.closing).toBe(true);
  expect(at(close).nextAt).toBe(close + collapseMs);
  expect(at(close + collapseMs).chat).toBeUndefined();
  expect(visibleWork(records, new Map(), options, undefined, close + collapseMs).items[0])
    .toMatchObject({ phase: 'completed', closing: false });
});

it('prioritizes approvals and limits key updates to approvals and confirmed results', () => {
  const records = start('b', 200, start('a'));
  const other = pending('a');
  other.pendingApproval = { approvalRequestId: 'approve' } as PendingConversationRun['pendingApproval'];
  const all = new Map([['a', other], ['b', pending('b')]]);
  expect(visibleWork(records, all, options, undefined, 5000).items.map(t => t.phase)).toEqual(['approval', 'working']);
  const important = { ...options, background: 'important' as const };
  expect(visibleWork(records, all, important, undefined, 5000).items.map(t => t.phase)).toEqual(['approval']);
  const done = recordProgress(records, { runId: 'run-b', state: 'completed' }, 6200, false);
  expect(visibleWork(done, all, important, undefined, 6300).items.map(t => t.phase)).toEqual(['approval', 'completed']);
});

it('restores only an attached run, without reenabling dialogue or losing dismissals', () => {
  const records = reconcileWork(new Map(), active, 3100);
  expect(records.get('run-a')?.expressive).toBe(false);
  records.get('run-a')!.dismissed = true;
  const done = recordProgress(records, { runId: 'run-a', state: 'failed' }, 4000, true);
  expect(visibleWork(done, active, options, undefined, 4300).items).toEqual([]);
  const recovered = new Map([['a', { ...pending('a'), recoveryState: 'restoring' as const }]]);
  expect(reconcileWork(new Map(), recovered, 4300).size).toBe(0);
});
