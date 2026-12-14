import { expect, it } from 'vitest';
import { ReactionSequence } from './ReactionSequence';
import { validDirection, type Direction } from '../../../../utils/voice/companionDirection';

const cue: Direction = {
  gesture: 'quietCelebration', face: 'Proud', mood: 'proud', delivery: 'natural', style: 'balanced',
  sequence: [
    { phase: 'lead', gesture: 'leanIn', face: 'Concerned', mood: 'engaged', delivery: 'light', style: 'balanced' },
    { phase: 'bridge', gesture: 'realization', face: 'Realization', mood: 'optimistic', delivery: 'light', style: 'balanced' },
    { phase: 'settle', gesture: 'rest', face: 'Proud', mood: 'content', delivery: 'still', style: 'balanced' },
  ],
};

it('plays concern and insight before a win, waiting for playback to finish before settling', () => {
  const queue = new ReactionSequence();
  queue.begin(cue, 0, 1);
  const steps = [];
  for (let t = 0; t < 6000; t += 50) {
    const step = queue.advance(t, 1, t < 600 ? 'busy' : t < 5100 ? 'speaking' : 'idle');
    if (step) steps.push([step.phase, step.pose.gesture, t]);
  }
  expect(steps).toEqual([
    ['lead', 'leanIn', 0], ['bridge', 'realization', 650], ['main', 'quietCelebration', 1200],
    ['settle', 'rest', 5450],
  ]);
});

it('drops unseen steps on barge-in, device interruption, a hidden tab or supersession', () => {
  const queue = new ReactionSequence();
  for (const [time, generation, phase] of [[150, 0, 'attend'], [400, 1, 'speaking'], [1700, 0, 'speaking']] as const) {
    queue.begin(cue, 0, 0);
    expect(queue.advance(0, 0, 'speaking')?.phase).toBe('lead');
    expect(queue.advance(time, generation, phase)).toBeUndefined();
    expect(queue.advance(time + 950, 0, 'idle')).toBeUndefined();
  }
  queue.begin(cue, 0, 1);
  queue.begin({ ...cue, sequence: undefined, gesture: 'rest' }, 100, 1);
  expect(queue.advance(120, 1, 'idle')?.pose.gesture).toBe('rest');
  expect(queue.advance(1200, 1, 'idle')).toBeUndefined();
});

it('rejects unknown, repeated, out-of-order or cross-style directions', () => {
  expect(validDirection(cue)).toBe(true);
  const [first, second] = cue.sequence!;
  for (const sequence of [[second, first], [first, first], [{ ...first, style: 'lively' }],
    [{ ...first, face: 'Invented' }], [null], 'unknown']) {
    expect(validDirection({ ...cue, sequence })).toBe(false);
  }
});
