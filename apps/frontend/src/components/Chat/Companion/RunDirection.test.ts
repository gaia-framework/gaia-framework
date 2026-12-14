import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CompanionPreferences } from '../../../types';
import { RunDirection } from './RunDirection';
import type { Work } from './activity';

const prefs: CompanionPreferences = { text: 'expressive', background: 'all', auto: false,
  style: 'balanced', personalize: true, still: false };
const cue = { gesture: 'rest', mood: 'warm', face: 'Soft', delivery: 'still', style: 'balanced' };
const run: Work = { conversationId: 'a', runId: 'one', phase: 'working', started: 0, expressive: true };
const play = vi.fn();
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(800); play.mockClear(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('skips interpretation for a quick reply even though the status appears immediately', async () => {
  const director = new RunDirection();
  const decide = vi.fn().mockResolvedValue(cue);
  const work = { ...run, started: Date.now() };
  director.update(work, prefs, decide, play);
  await vi.advanceTimersByTimeAsync(300);
  director.update({ ...work, phase: 'completed', ended: Date.now() }, prefs, decide, play);
  await vi.advanceTimersByTimeAsync(4000);
  expect(decide).not.toHaveBeenCalled();
});

it('aborts a pending decision on master off and ignores late results', async () => {
  const director = new RunDirection();
  const result = Promise.withResolvers<unknown>();
  const decide = vi.fn().mockReturnValue(result.promise);
  director.update(run, prefs, decide, play);
  await vi.advanceTimersByTimeAsync(10);
  director.update(run, { ...prefs, enabled: false }, decide, play);
  expect(decide.mock.calls[0][2].aborted).toBe(true);
  result.resolve(cue);
  await vi.advanceTimersByTimeAsync(10);
  expect(play).not.toHaveBeenCalled();
});

it('uses one decision for a whole text turn, without putting content in the client request', async () => {
  const director = new RunDirection();
  const decide = vi.fn().mockResolvedValue({ ...cue, reason: 'discard any extra provider fields' });
  director.update(run, prefs, decide, play);
  director.update(run, prefs, decide, play);
  await vi.advanceTimersByTimeAsync(10);
  director.stop();
  director.update({ ...run, phase: 'responding' }, prefs, decide, play);
  director.update({ ...run, phase: 'completed', ended: 1400 }, prefs, decide, play);
  await vi.advanceTimersByTimeAsync(5000);
  expect(decide).toHaveBeenCalledExactlyOnceWith('one', {
    dialogue: true, personalize: true, style: 'balanced',
  }, expect.any(AbortSignal));
  expect(play).toHaveBeenCalledExactlyOnceWith(cue);
});

it('only sends pose labels in the same chat and resets continuity on conversation changes', async () => {
  const director = new RunDirection();
  const decide = vi.fn().mockResolvedValue(cue);
  for (const [runId, conversationId] of [['one', 'a'], ['two', 'a'], ['three', 'b']]) {
    director.update({ ...run, runId, conversationId, started: Date.now() }, prefs, decide, play);
    await vi.advanceTimersByTimeAsync(2500);
  }
  expect(decide.mock.calls[1][1]).toMatchObject({ previous: cue, recent: [{ gesture: 'rest', face: 'Soft' }] });
  expect(decide.mock.calls[2][1]).not.toHaveProperty('previous');
});

it('coalesces tool loops, uses only status for extra decisions and never includes personalization there', async () => {
  const director = new RunDirection();
  const decide = vi.fn().mockResolvedValue(cue);
  for (const phase of ['working', 'researching', 'tool', 'researching', 'approval', 'approval'] as const) {
    director.update({ ...run, phase }, prefs, decide, play);
    await vi.advanceTimersByTimeAsync(2500);
  }
  expect(decide.mock.calls.map(c => c[1].activity)).toEqual([undefined, 'researching', 'approval']);
  for (const [, request] of decide.mock.calls.slice(1)) {
    expect(request).not.toHaveProperty('dialogue');
    expect(request).not.toHaveProperty('personalize');
  }
});

it.each([true, false])('keeps just the current tool during a dialogue decision, sustained=%s', async sustained => {
  const director = new RunDirection();
  const first = Promise.withResolvers<unknown>();
  const decide = vi.fn().mockResolvedValue(cue).mockReturnValueOnce(first.promise);
  director.update(run, prefs, decide, play);
  await vi.advanceTimersByTimeAsync(100);
  director.update({ ...run, phase: 'researching' }, prefs, decide, play);
  first.resolve(cue);
  await vi.advanceTimersByTimeAsync(150);
  if (!sustained) director.update({ ...run, phase: 'responding' }, prefs, decide, play);
  await vi.advanceTimersByTimeAsync(3100);
  expect(decide.mock.calls.map(c => c[1].activity)).toEqual(sustained ? [undefined, 'researching'] : [undefined]);
});

it('never infers on a restored or old turn, activity mode, reduced motion, hidden tab or failed run', async () => {
  const director = new RunDirection();
  const decide = vi.fn();
  for (const patch of [{ expressive: false }, { started: -30000 }, { phase: 'failed' as const }]) {
    director.update({ ...run, ...patch }, prefs, decide, play);
    await vi.advanceTimersByTimeAsync(5);
  }
  for (const patch of [{ text: 'activity' as const }, { still: true }]) {
    director.update(run, { ...prefs, ...patch }, decide, play);
    await vi.advanceTimersByTimeAsync(5);
  }
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  director.update(run, prefs, decide, play);
  await vi.advanceTimersByTimeAsync(5);
  expect(decide).not.toHaveBeenCalled();
});

it.each(['timeout', 'cancelled', 'completed', 'unmount', 'malformed'])('rejects late and untrusted cues on %s', async reason => {
  const director = new RunDirection();
  const result = Promise.withResolvers<unknown>();
  const decide = vi.fn().mockReturnValue(result.promise);
  director.update(run, prefs, decide, play);
  await vi.advanceTimersByTimeAsync(10);
  if (reason === 'timeout') await vi.advanceTimersByTimeAsync(3300);
  if (reason === 'unmount') director.stop();
  if (reason === 'cancelled') director.update({ ...run, phase: 'cancelled' }, prefs, decide, play);
  if (reason === 'completed') director.update({ ...run, phase: 'completed', ended: Date.now() }, prefs, decide, play);
  if (reason !== 'malformed') expect(decide.mock.calls[0][2].aborted).toBe(true);
  result.resolve(reason === 'malformed' ? { ...cue, gesture: 'arbitrary string' } : cue);
  await vi.advanceTimersByTimeAsync(5);
  expect(play).not.toHaveBeenCalled();
});
