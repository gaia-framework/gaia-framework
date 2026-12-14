import { afterEach, expect, it, vi } from 'vitest';
import { VoicePresence } from './VoicePresence';

afterEach(() => vi.restoreAllMocks());

it('does no analysis until attached and clears on detach', () => {
  const signals = new VoicePresence();
  const report = vi.fn();
  signals.output('no decode', 1, report);
  expect(report).not.toHaveBeenCalled();
  const detach = signals.attach();
  signals.input(new Uint8Array([0, 32, 0, 32]));
  expect(signals.read().phase).toBe('attend');
  detach();
  expect(signals.read().phase).toBe('idle');
});

it('matches audio playout rather than packet delivery, clears pending beats and never infers tone from English words', () => {
  const s = new VoicePresence();
  s.attach();
  const cursor = {playedSamples: 0, queuedSamples: 960, receivedSequence: 10};
  s.caption('assistant', 'Congratulations!', true, false);
  s.output(btoa('\0\x20'.repeat(960)), 10, () => cursor);
  expect(s.read().phase).toBe('idle');
  cursor.playedSamples = 420;
  expect(s.read()).toEqual({phase: 'speaking', tone: 'explain', level: 1});
  s.clear();
  cursor.playedSamples = 740;
  expect(s.read()).toEqual({phase: 'idle', tone: 'explain', level: 0});
});

it('settles after input, RTC captions or task activity', () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(10);
  const s = new VoicePresence();
  s.attach();
  s.input(new Uint8Array(512));
  expect(s.read().phase).toBe('idle');
  s.caption('user', 'I am', true, true);
  expect(s.read().phase).toBe('attend');
  clock.mockReturnValue(590);
  expect(s.read().phase).toBe('busy');
  s.caption('assistant', 'I am sorry', true, true);
  expect(s.read()).toMatchObject({phase:'speaking', tone:'explain'});
  clock.mockReturnValue(3400);
  expect(s.read().phase).toBe('idle');
  s.task(true);
  expect(s.read().phase).toBe('busy');
  s.task(false);
  expect(s.read().phase).toBe('idle');
});

it('visually yields to sustained speech over output, ignoring a single input spike', () => {
  const clock = vi.spyOn(performance, 'now');
  const s = new VoicePresence();
  const detach = s.attach();
  const cursor = { playedSamples: 0, queuedSamples: 48000, receivedSequence: 1 };
  s.output(btoa('\0\x20'.repeat(48000)), 1, () => cursor);
  const loud = new Uint8Array([0, 32, 0, 32]);
  function tick(ms: number, input = true) {
    clock.mockReturnValue(ms);
    cursor.playedSamples = ms * 24;
    if (input) s.input(loud);
    return s.read();
  }
  expect(tick(10, false).phase).toBe('speaking');
  expect(tick(40).phase).toBe('speaking');
  expect(tick(245, false).phase).toBe('speaking');
  expect(tick(400).phase).toBe('speaking');
  expect(tick(490).phase).toBe('speaking');
  expect(s.interrupt).toBe(0);
  expect(tick(550)).toMatchObject({ phase: 'attend', level: 0 });
  expect(tick(670).phase).toBe('attend');
  expect(s.interrupt).toBe(1);
  expect(s.moodReset).toBe(0);
  expect(tick(1100, false)).toMatchObject({ phase: 'speaking', level: 1 });
  clock.mockReturnValue(1210);
  expect(s.read()).toMatchObject({ phase: 'speaking', level: 0 });
  detach();
  expect(s.read().phase).toBe('idle');
});

it('accepts a live RTC partial as a turn change without waiting for energy samples', () => {
  const s = new VoicePresence();
  s.attach();
  s.caption('assistant', 'Let me explain', true, true);
  expect(s.read().phase).toBe('speaking');
  s.caption('user', 'Actually', true, true);
  expect(s.read().phase).toBe('attend');
  expect(s.interrupt).toBe(1);
  s.clear(true);
  expect(s.read().phase).toBe('idle');
});

it('ignores a brief noise at the tail of speech without inventing a new turn', () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(30);
  const s = new VoicePresence();
  s.attach();
  s.output(btoa('\0\x20'.repeat(960)), 1, () => ({ playedSamples: 720, queuedSamples: 240, receivedSequence: 1 }));
  expect(s.read().phase).toBe('speaking');
  clock.mockReturnValue(246);
  s.input(new Uint8Array([0, 32, 0, 32]));
  clock.mockReturnValue(310);
  expect(s.read().phase).toBe('idle');
  for (const gap of [406, 566, 646, 806]) {
    clock.mockReturnValue(gap);
    s.input(new Uint8Array([0, 32, 0, 32]));
    expect(s.read().phase).toBe('idle');
  }
  expect(s.interrupt).toBe(0);
  clock.mockReturnValue(980);
  s.input(new Uint8Array([0, 32, 0, 32]));
  expect(s.read().phase).toBe('attend');
});

it('still yields to speech that starts in a short pause between words', () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(30);
  const s = new VoicePresence();
  s.attach();
  s.output(btoa('\0\x20'.repeat(960)), 1, () => ({ playedSamples: 720, queuedSamples: 240, receivedSequence: 1 }));
  expect(s.read().phase).toBe('speaking');
  for (const t of [330, 370, 450, 490]) {
    clock.mockReturnValue(t);
    s.input(new Uint8Array([0, 32, 0, 32]));
  }
  expect(s.read().phase).toBe('attend');
  expect(s.interrupt).toBe(1);
});
