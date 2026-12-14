import { afterEach, expect, it, vi } from 'vitest';
import { VoiceDirector } from './VoiceDirector';
import { companionActivity } from './companionActivity';

afterEach(() => { vi.useRealTimers(); });

it('distinguishes web tools, ordinary tools, approvals and actual terminal events', () => {
  const run = (type: string, status?: string, functionName = 'send') =>
    companionActivity('voice.task.event', { event: { type, payload: { toolInvocation: { status, functionName } } } });
  const update = 'message.tool_invocation.updated';
  expect(run(update, 'executing', 'web_search')).toBe('researching');
  expect(run(update, 'executing')).toBe('tool');
  expect(run(update, 'requires_approval')).toBe('approval');
  expect(run(update, 'completed')).toBeUndefined();
  expect(run('approval.required')).toBe('approval');
  expect(run('approval.granted')).toBeUndefined();
  expect(run('run.completed')).toBe('completed');
  expect(run('run.failed')).toBe('failed');
  expect(companionActivity('voice.task.result', { status: 'cancelled' })).toBe('cancelled');
  expect(companionActivity('voice.task.result', { status: 'unknown' })).toBeUndefined();
});

it('coalesces rapid task changes, deduplicates receipts, and sends neither transcript nor identifiers', async () => {
  vi.useFakeTimers();
  const show = vi.fn();
  const decide = vi.fn().mockResolvedValue({ gesture: 'rest', face: 'Soft', mood: 'warm' });
  const actor = new VoiceDirector(decide, show, 'calm', true);
  actor.caption('q', 'user', 'private', false, true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(decide.mock.calls[0][0].personalize).toBe(true);
  actor.activity('sensitive', 'working');
  actor.activity('sensitive', 'researching');
  actor.activity('sensitive', 'approval');
  await vi.advanceTimersByTimeAsync(1000);
  expect(decide.mock.calls[1][0]).toMatchObject({ activity: 'approval', lines: [] });
  expect(JSON.stringify(decide.mock.calls[1][0])).not.toMatch(/sensitive|private|personalize/);
  actor.activity('sensitive', 'completed');
  await vi.advanceTimersByTimeAsync(2200);
  actor.activity('sensitive', 'completed');
  actor.activity('sensitive', 'working');
  await vi.advanceTimersByTimeAsync(2200);
  expect(decide).toHaveBeenCalledTimes(3);
  expect(decide.mock.calls[2][0].activity).toBe('completed');
  actor.activity('second', 'working');
  actor.reset();
  await vi.advanceTimersByTimeAsync(2200);
  expect(decide).toHaveBeenCalledTimes(3);
});

it('cancels an activity response immediately when a new caller turn starts', async () => {
  vi.useFakeTimers();
  const decide = vi.fn().mockReturnValue(new Promise(() => {}));
  const actor = new VoiceDirector(decide, vi.fn());
  actor.activity('a', 'tool');
  await vi.advanceTimersByTimeAsync(300);
  actor.caption('q', 'user', 'Stop');
  expect(decide.mock.calls[0][1].aborted).toBe(true);
  actor.reset();
});
