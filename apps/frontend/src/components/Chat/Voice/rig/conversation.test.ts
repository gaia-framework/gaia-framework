import { expect, it } from 'vitest';
import { Conversation } from './conversation';
import { restingPose } from './expression';
import type { Frame } from './mountRig';
import type { Acting } from './gesture';
import type { Direction, Mood } from '../../../../utils/voice/companionDirection';

const win: Direction = { gesture: 'jump', face: 'Excited', mood: 'bright', delivery: 'emphatic' };
const pause: Direction = { gesture: 'rest', face: 'Soft', mood: 'patient', style: 'calm', delivery: 'still' };

function fixture(dt = .04) {
  const clock = new Conversation();
  const body: Acting = { age: 0, s: 0, move: 'explain', stage: 'idle', beats: [], clauses: [], variant: 0 };
  let mood: Mood = 'steady';
  function frame(phase: Frame['sound']['phase'], level = 0, reaction?: Direction) {
    const sound: Frame['sound'] = { phase, tone: 'explain', level };
    const cue = clock.advance({ edge: 200, sound, dt, generation: 0, moodReset: 0, reaction });
    body.age += dt;
    body.s += dt;
    body.stage = clock.phase;
    if (cue) mood = cue.mood;
    clock.shape(body, dt, sound, mood);
    return cue;
  }
  function speak(seconds: number, peak: number) {
    for (let i = 0; i < seconds / dt; i++) frame('speaking', i % 6 === 0 ? peak : .04);
  }
  return { clock, body, frame, speak };
}

it('lets the eyes lead the gesture, shortens pictograms and clears a pending action on barge-in', () => {
  const { clock, frame } = fixture();
  expect(frame('speaking', .7, win)).toBeUndefined();
  expect(clock.expression(undefined, 'Neutral')).toBe('Excited');
  expect(frame('speaking')).toBeUndefined();
  expect(frame('speaking')).toBe(win);
  for (let i = 0; i < 32; i++) frame('speaking');
  expect(clock.expression('Excited', 'Happy')).toBe('Happy');
  frame('speaking', 0, win);
  frame('attend');
  for (let i = 0; i < 10; i++) expect(frame('attend')).toBeUndefined();
  expect(clock.expression(undefined, 'Soft')).toBe('Soft');
  expect(clock.behavior).toBe('listening');
});

it.each([.025, .04, .08, .1])('hands off a sequence with a short eye lead and no stale cue at %ss per frame', dt => {
  const clock = new Conversation();
  const frame = (reaction?: Direction, cueId?: number, stepPhase?: Frame['stepPhase']) =>
    clock.advance({ dt, edge: 200, generation: 0, moodReset: 0, cueId, stepPhase, reaction,
      sound: { phase: 'speaking', tone: 'explain', level: .7 } });
  const lead: Direction = { gesture: 'listeningAdjustment', face: 'CompassionateConcern', mood: 'protective' };
  const bridge: Direction = { gesture: 'realization', face: 'Realization', mood: 'motivated' };
  let current: Direction = pause;
  for (const [id, beat, pose, span] of [
    [1, 'lead', lead, .49], [2, 'bridge', bridge, .54], [3, 'main', win, 3.2], [4, 'settle', pause, .6],
  ] as const) {
    let cue = frame(pose, id, beat);
    expect(clock.expression(cue?.face ?? current.face, 'Neutral')).toBe(pose.face);
    const intro = beat === 'lead' || beat === 'bridge';
    let t = 0;
    while (!cue && t < .32) { cue = frame(); t += dt; }
    expect(cue).toBe(pose);
    expect(t).toBeLessThan((intro ? .08 : .21) + dt);
    expect(clock.cueId).toBe(id);
    expect(clock.intro).toBe(intro);
    current = pose;
    for (; t < span; t += dt) expect(frame()).toBeUndefined();
  }
  frame(lead, 5, 'lead');
  clock.interrupt(false);
  expect(clock.cueId).toBeUndefined();
  expect(clock.expression(undefined, 'Soft')).toBe('Soft');
  for (let i = 0; i < 12; i++) expect(frame()).toBeUndefined();
});

it('lets a quiet, face-only cue follow speech with the head while leaving the arms down', () => {
  const clock = new Conversation();
  const { body } = fixture();
  const sound: Frame['sound'] = { phase: 'speaking', tone: 'gentle', level: .89 };
  let peak = 0;
  for (let i = 0; i < 50; i++) {
    clock.advance({ dt: .04, edge: 256, generation: 0, moodReset: 0, reaction: !i ? pause : undefined, sound });
    clock.shape(body, .04, sound, pause.mood, 'rest');
    peak = Math.max(peak, body.inflection!);
  }
  expect(peak).toBeGreaterThan(.01);
  expect(peak).toBeLessThan(.12);
  expect(body.beats).toEqual([]);
  expect(body.clauses).toEqual([]);
});

it.each([
  ['content', 'Soft', 'Pensive'],
  ['optimistic', 'Soft', 'Intrigued'],
  ['encouraging', 'Engaged', 'Soft'],
] as const)('keeps the last attentive eyes through a short pause in a %s turn', (mood, attentive, thinking) => {
  const { frame, clock } = fixture();
  const eyes = (elapsed: number) => clock.expression(undefined,
    restingPose(mood, clock.phase, elapsed, true, false, clock.attentiveFace).face);
  frame('attend');
  expect(eyes(1.8)).toBe(attentive);
  for (let i = 0; i < 9; i++) frame('busy');
  expect(clock.phase).toBe('busy');
  expect(eyes(0)).toBe(attentive);
  expect(eyes(.42)).toBe(attentive);
  expect(eyes(.46)).toBe(thinking);
  frame('speaking');
  expect(clock.attentiveFace).toBeUndefined();
});

it.each(['cue', 'interrupt', 'reset', 'resume'] as const)('drops the held gaze on %s', action => {
  const { frame, clock } = fixture();
  frame('attend');
  clock.expression(undefined, 'Soft');
  for (let i = 0; i < 9; i++) frame('busy');
  expect(clock.attentiveFace).toBe('Soft');
  if (action === 'cue') {
    frame('busy', 0, win);
    expect(clock.expression(undefined, 'Neutral')).toBe('Excited');
  } else if (action === 'resume') {
    frame('attend');
  } else {
    clock.interrupt(action === 'reset');
  }
  expect(clock.attentiveFace).toBeUndefined();
  if (action !== 'cue') expect(clock.expression(undefined, 'Attentive')).toBe('Attentive');
});

it('holds listening across a breath and waits for a full thought before acknowledging', () => {
  const { clock, frame, body } = fixture();
  for (let i = 0; i < 26; i++) {
    frame('attend');
    expect(body.attention).toBe(0);
  }
  for (let i = 0; i < 6; i++) frame('busy');
  expect(clock.phase).toBe('attend');
  let nods = 0, active = false;
  for (let i = 0; i < 270; i++) {
    frame('attend');
    if (!active && body.attention! > .2) nods++;
    active = body.attention! > .2;
  }
  expect(nods).toBeGreaterThanOrEqual(2);
  expect(nods).toBeLessThanOrEqual(4);
  for (let i = 0; i < 12; i++) frame('busy');
  expect(clock.behavior).toBe('considering');
  expect(body.attention).toBe(0);
});

it.each([.025, .04, .0625, .1])('waits for real stresses, with a cooling-off period at %ss per frame', dt => {
  const { frame, speak, body } = fixture(dt);
  speak(12, .08);
  expect(body.beats).toEqual([]);
  expect(body.clauses).toEqual([]);
  for (let i = 0; i < 3 / dt; i++) frame('speaking', .87);
  expect(body.clauses.length).toBeLessThanOrEqual(1);
  speak(12, .9);
  expect(body.clauses.length).toBeGreaterThan(1);
  expect(body.clauses.length).toBeLessThanOrEqual(3);
  for (let i = 1; i < body.clauses.length; i++) {
    expect(body.clauses[i].offset - body.clauses[i-1].offset).toBeGreaterThan(4.6);
  }
});

it('leaves room for quiet support through loud speech, keeps style on an interruption, and resets between sessions', () => {
  const { frame, speak, body, clock } = fixture();
  frame('speaking', .9, pause);
  speak(12, .92);
  expect(clock.behavior).toBe('quiet');
  expect(body.beats).toEqual([]);
  expect(body.clauses).toEqual([]);
  clock.interrupt(true);
  expect(clock.style).toBe('balanced');
  frame('speaking', 0, pause);
  clock.interrupt(false);
  expect(clock.style).toBe('calm');
  expect(clock.expression(undefined, 'Neutral')).toBe('Neutral');
  clock.interrupt(true);
  frame('speaking', .2, win);
  clock.interrupt(false);
  for (let i = 0; i < 20; i++) expect(frame('speaking')).toBeUndefined();
});

it('keeps a single blink clock for both eyes without replaying a fixed 18.9 second cycle', () => {
  const { frame, clock } = fixture();
  const peaks: number[] = [];
  let inside = false;
  for (let i = 0; i < 1100; i++) {
    frame('idle');
    const closed = clock.blink() > .6;
    if (closed && !inside) peaks.push(i);
    inside = closed;
  }
  expect(peaks.length).toBeGreaterThan(7);
  expect(new Set(peaks.slice(1).map((v, i) => v - peaks[i])).size).toBeGreaterThan(5);
});

it('alternates attentive dips and side tilts without scheduling an arm gesture', () => {
  const { body, frame } = fixture();
  let dip = 0, left = 0, right = 0;
  for (let i = 0; i < 460; i++) {
    frame('attend');
    dip = Math.max(dip, body.attention!);
    left = Math.min(left, body.ear!);
    right = Math.max(right, body.ear!);
  }
  expect(dip).toBeGreaterThan(.8);
  expect(left).toBeLessThan(-.8);
  expect(right).toBeGreaterThan(.8);
  expect(body.clauses).toEqual([]);
});

it.each([.025, .04, .08])('lets the head lead speech and eases into a pause at %ss per frame', dt => {
  function measure(style: Direction['style']) {
    const { body, frame, clock } = fixture(dt);
    frame('speaking', 0, { gesture: 'rest', face: 'Neutral', mood: 'steady', style });
    let peak = 0;
    for (let i = 0; i < .6 / dt; i++) {
      frame('speaking', .6);
      peak = Math.max(peak, body.inflection!);
    }
    expect(body.support).toBeGreaterThan(.3);
    for (let i = 0; i < .32 / dt; i++) frame('speaking', 0);
    expect(body.inflection).toBeLessThan(0);
    clock.interrupt(false);
    frame('attend');
    expect(body.support).toBe(0);
    expect(body.inflection).toBe(0);
    return peak;
  }
  const gentle = measure('calm'), normal = measure('balanced'), lively = measure('lively');
  expect(normal).toBeGreaterThan(gentle);
  expect(lively).toBeGreaterThan(normal);
});
