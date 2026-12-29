import { afterEach, expect, it, vi } from 'vitest';
import { VoiceDirector } from './VoiceDirector';
import { VoicePresence } from './VoicePresence';

const choice = { gesture: 'bow', face: 'Curious', mood: 'warm' } as const;
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('chooses from changing live text, once per reply, with context and the last gesture', async () => {
  const play = vi.fn();
  const decide = vi.fn().mockResolvedValue(choice);
  const actor = new VoiceDirector(decide, play);
  actor.caption('u','user','The envelope');
  actor.caption('u','user','The envelope arrived.');
  expect(decide).not.toHaveBeenCalled();
  actor.caption('a','assistant','Wow');
  actor.caption('a','assistant','Wow indeed');
  actor.reply();
  await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
  expect(play).toHaveBeenCalledWith(choice);
  expect(decide).toHaveBeenCalledOnce();
  expect(decide.mock.calls[0][0].lines.map((item: { text: string }) => item.text)).toEqual(['The envelope arrived.', 'Wow indeed']);
  actor.caption('two', 'user', 'x'.repeat(700));
  actor.reply();
  await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(2));
  const { previous, lines } = decide.mock.calls[1][0];
  expect(previous).toEqual(choice);
  expect(lines[1]).toEqual({speaker:'assistant', text:'Wow indeed'});
  expect(lines[2].text).toHaveLength(480);
});

it.each(['clear','detach','new turn'])('ignores a late result after %s', async mode => {
  const play = vi.fn();
  const result = Promise.withResolvers<typeof choice>();
  const decide = vi.fn(() => result.promise);
  const presence = new VoicePresence();
  const detach = presence.attach(new VoiceDirector(decide, play));
  presence.caption('user','I finally did it',false,false,'u');
  presence.caption('assistant','Fantastic!',true,false,'a');
  await Promise.resolve();
  expect(decide).toHaveBeenCalledOnce();
  expect(presence.read().tone).toBe('explain');
  if (mode === 'clear') presence.clear();
  else if (mode === 'new turn') presence.caption('user','Wait',true,false,'next');
  else detach();
  result.resolve(choice);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(play).not.toHaveBeenCalled();
});

it('ignores pre-opt-in revisions and applies a late word to future context only', async () => {
  const decide = vi.fn().mockResolvedValue(choice);
  const actor = new VoiceDirector(decide, vi.fn());
  actor.caption('old', 'user', 'before activation', true);
  actor.reply();
  actor.caption('u', 'user', 'We did');
  actor.caption('a', 'assistant', 'Wonderful');
  actor.caption('u', 'user', 'We did it', true);
  actor.caption('a', 'assistant', 'Wonderful!', true);
  await vi.waitFor(() => expect(decide).toHaveBeenCalledOnce());
  actor.caption('next', 'user', 'Yes');
  actor.reply();
  await vi.waitFor(() => expect(decide).toHaveBeenCalledTimes(2));
  expect(decide.mock.calls[1][0].lines.map((item: { text: string }) => item.text)).toEqual(['We did it', 'Wonderful!', 'Yes']);
});

it('times out silently and never replays a stale choice', async () => {
  vi.useFakeTimers();
  const play = vi.fn();
  const result = Promise.withResolvers<typeof choice>();
  const actor = new VoiceDirector(() => result.promise, play);
  actor.caption('u','user','hello',false,true);
  actor.reply();
  await vi.advanceTimersByTimeAsync(3000);
  expect(play).toHaveBeenCalledWith();
  result.resolve(choice);
  await vi.advanceTimersByTimeAsync(10);
  expect(play).toHaveBeenCalledOnce();
});

it('refuses unknown commands, malicious keys and model failures', async () => {
  const play = vi.fn();
  const decide = vi.fn().mockResolvedValueOnce({gesture:'__proto__',face:'Happy',mood:'warm'})
    .mockResolvedValueOnce({gesture:'jump',face:'unlisted',mood:'bright'})
    .mockResolvedValueOnce({gesture:'nod',face:'Soft',mood:'unknown'}).mockRejectedValueOnce(new Error('unavailable'));
  const actor = new VoiceDirector(decide,play);
  for (let i=0; i<4; i++) {
    actor.caption(String(i),'user','Turn '+i);
    actor.reply();
    await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(i+1));
  }
  expect(play.mock.calls).toEqual([[],[],[],[]]);
});

it('carries the most recent valid mood through follow-ups and barge-in, never across calls', async () => {
  vi.useFakeTimers();
  const play = vi.fn();
  const tender = {gesture:'reassure', face:'Pensive', mood:'tender'};
  const decide = vi.fn().mockResolvedValueOnce(choice).mockResolvedValueOnce(tender)
    .mockResolvedValueOnce(undefined).mockResolvedValue(tender);
  const presence = new VoicePresence();
  const detach = presence.attach(new VoiceDirector(decide, play));
  const turn = async (i: number) => {
    presence.caption('user', 'turn ' + i, false, false, 'u' + i);
    presence.caption('assistant', 'reply ' + i, false, false, 'a' + i);
    await vi.advanceTimersByTimeAsync(1);
  };
  await turn(1);
  await turn(2);
  await turn(3);
  expect(decide.mock.calls[1][0].previous).toEqual(choice);
  expect(decide.mock.calls[2][0].lines.map((l: {text: string}) => l.text))
    .toEqual(['turn 2','reply 2','turn 3','reply 3']);
  expect(play.mock.calls).toEqual([[choice], [tender], []]);
  presence.clear(true);
  expect(presence.moodReset).toBe(0);
  await turn(4);
  expect(decide.mock.calls[3][0]).toEqual({
    previous: tender, recent: [], style: 'balanced',
    lines: [{ speaker:'user', text:'turn 4' }, { speaker:'assistant', text:'reply 4' }],
  });
  presence.clear();
  expect(presence.moodReset).toBe(1);
  await turn(5);
  expect(decide.mock.calls[4][0].previous).toBeUndefined();
  expect(decide).toHaveBeenCalledTimes(5);
  detach();
});

it('remembers only four recent performances and clears them when interrupted', async () => {
  vi.useFakeTimers();
  const dir = vi.fn().mockResolvedValue(choice);
  const actor = new VoiceDirector(dir, vi.fn());
  for (let turn = 0; turn < 6; turn++) {
    actor.caption('u' + turn, 'user', 'unrelated test ' + turn, false, true);
    actor.reply();
    await vi.advanceTimersByTimeAsync(1);
  }
  expect(dir.mock.calls[0][0].recent).toEqual([]);
  expect(dir.mock.calls[5][0].recent).toEqual(Array(4).fill({ gesture: 'bow', face: 'Curious' }));
  actor.reset(true);
  actor.caption('interrupt', 'user', 'new thought', false, true);
  actor.reply();
  await vi.advanceTimersByTimeAsync(1);
  expect(dir.mock.calls[6][0]).toMatchObject({ previous: choice, recent: [] });
});

it('suppresses an old decision when input overlaps and keeps the next turn available', async () => {
  vi.useFakeTimers();
  const old = Promise.withResolvers<typeof choice>();
  const decide = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue(choice);
  const play = vi.fn();
  const actor = new VoiceDirector(decide, play);
  actor.caption('one', 'user', 'First', false, true);
  actor.reply();
  await vi.advanceTimersByTimeAsync(1);
  actor.yieldFloor();
  old.resolve(choice);
  await vi.advanceTimersByTimeAsync(1);
  expect(play).not.toHaveBeenCalled();
  actor.caption('two', 'user', 'Actually', false, true);
  actor.yieldFloor();
  actor.reply();
  await vi.advanceTimersByTimeAsync(1);
  expect(play).toHaveBeenCalledOnce();
});
it('uses one decision when playout precedes the final word and the reply caption', async () => {
  vi.useFakeTimers();
  const decide = vi.fn().mockResolvedValue(choice);
  const actor = new VoiceDirector(decide, vi.fn());
  actor.caption('u', 'user', 'The build');
  actor.reply();
  await vi.advanceTimersByTimeAsync(160);
  expect(decide).not.toHaveBeenCalled();
  actor.caption('u', 'user', 'The build finished', true, true);
  actor.caption('a', 'assistant', 'Great');
  await vi.advanceTimersByTimeAsync(1);
  expect(decide).toHaveBeenCalledOnce();
  expect(decide.mock.calls[0][0].lines[0].text).toBe('The build finished');
  actor.caption('followup', 'user', 'Exactly', false, true);
  actor.reply();
  await vi.advanceTimersByTimeAsync(1);
  expect(decide.mock.calls[1][0].lines[0].text).toBe('The build finished');
});


it('starts on a settled caption, keeps the selected style and cancels on an interruption', async () => {
  vi.useFakeTimers();
  const decide = vi.fn().mockReturnValue(new Promise(() => {}));
  const actor = new VoiceDirector(decide, vi.fn(), 'lively');
  actor.caption('a','user','Por fin lo conseguí',false,true);
  await vi.advanceTimersByTimeAsync(120);
  expect(decide).not.toHaveBeenCalled();
  actor.caption('b','user','¡Mi primer juego!',false,true);
  await vi.advanceTimersByTimeAsync(360);
  actor.reply();
  expect(decide).toHaveBeenCalledOnce();
  const [request, signal] = decide.mock.calls[0];
  expect(request.style).toBe('lively');
  expect(request.lines).toHaveLength(2);
  expect(signal.aborted).toBe(false);
  actor.yieldFloor();
  expect(signal.aborted).toBe(true);
});

it('uses only the returned mood for speech tone and carries a spoken style change until reset', async () => {
  vi.useFakeTimers();
  const decide = vi.fn().mockResolvedValue({ ...choice, style: 'calm', mood: 'compassionate' });
  const actor = new VoiceDirector(decide, vi.fn(), 'lively');
  for (const key of ['a', 'b', 'c']) {
    if (key === 'c') actor.reset();
    actor.caption(key, 'user', 'test', false, true);
    actor.reply();
    await vi.advanceTimersByTimeAsync(1);
    expect(actor.tone).toBe('gentle');
  }
  expect(decide.mock.calls.map(call => call[0].style)).toEqual(['lively', 'calm', 'lively']);
});

it('bounds the partial caption wait and drops a superseded or detached turn', async () => {
  vi.useFakeTimers();
  const decide = vi.fn().mockResolvedValue(choice);
  const actor = new VoiceDirector(decide, vi.fn());
  actor.caption('one', 'user', 'old');
  actor.reply();
  await vi.advanceTimersByTimeAsync(150);
  actor.caption('two', 'user', 'current');
  actor.caption('reply', 'assistant', 'yes');
  await vi.advanceTimersByTimeAsync(170);
  expect(decide).not.toHaveBeenCalled();
  actor.caption('two', 'user', 'current update', true);
  await vi.advanceTimersByTimeAsync(80);
  expect(decide).toHaveBeenCalledOnce();
  expect(decide.mock.calls[0][0].lines[1].text).toBe('current update');
  actor.caption('three', 'user', 'stop');
  actor.reply();
  actor.reset();
  await vi.advanceTimersByTimeAsync(500);
  expect(decide).toHaveBeenCalledOnce();
});

it.each(['expired','cleared','aborted','old revision'])('drops %s startup captions before the director attaches', async mode => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const presence = new VoicePresence();
  const decide = vi.fn();
  presence.prepare(controller.signal);
  presence.caption('user', 'do not replay', false, false, 'old', mode === 'old revision');
  if (mode === 'expired') await vi.advanceTimersByTimeAsync(2500);
  if (mode === 'cleared') presence.clear();
  if (mode === 'aborted') controller.abort();
  const detach = presence.attach(new VoiceDirector(decide, vi.fn()));
  await vi.advanceTimersByTimeAsync(1000);
  expect(decide).not.toHaveBeenCalled();
  detach();
});

it('keeps the caller in the four-line window when reply segments race the final revision', async () => {
  vi.useFakeTimers();
  const decide = vi.fn().mockResolvedValue(choice);
  const actor = new VoiceDirector(decide, vi.fn());
  actor.caption('turn', 'user', 'almost');
  for (let i = 0; i < 5; i++) actor.caption('part' + i, 'assistant', 'reply ' + i);
  actor.caption('turn', 'user', 'finished', true, true);
  await vi.advanceTimersByTimeAsync(300);
  expect(decide).toHaveBeenCalledOnce();
  expect(decide.mock.calls[0][0].lines.map((line: { text: string }) => line.text))
    .toEqual(['finished', 'reply 2', 'reply 3', 'reply 4']);
});
