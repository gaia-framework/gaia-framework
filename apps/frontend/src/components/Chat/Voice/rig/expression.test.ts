import { expect, it } from 'vitest';
import { faces, moods, type Mood, type Expression } from '../../../../utils/voice/companionDirection';
import { outlines } from './visor';
import { makeEye, restingPose, shapes as targets } from './expression';
import { compareGaze } from './gesture';

const shapes = Object.fromEntries(targets.map((key, i) => [key, i]));
const expressions = Object.keys(faces) as Expression[];

it('keeps both eyes within the authored morph range through every transition', () => {
  for (const right of [false, true]) {
    const render = makeEye(shapes, right);
    const weights: number[] = [];
    let age = 0;
    for (const from of expressions) for (const to of expressions) {
      render(weights, from, age);
      render(weights, from, age += .5);
      for (const dt of [0, .05, .04, .015, .075, .16, .3]) {
        render(weights, to, age += dt);
        expect(weights).toHaveLength(targets.length);
        expect(weights.every(n => n >= 0 && n <= 1)).toBe(true);
        expect(weights.reduce((sum, n) => sum + n)).toBeLessThanOrEqual(1.000001);
      }
    }
  }
});

it('settles each new expression onto its own morph on both sides of the visor', () => {
  const order = [...Object.keys(shapes)];
  for (const right of [false, true]) for (const face of outlines) {
    const render = makeEye(shapes, right);
    const weights: number[] = [];
    render(weights, face, 0);
    render(weights, face, .65);
    expect(weights[order.indexOf(face)]).toBe(1);
    expect(weights.reduce((total, weight) => total + weight, 0)).toBe(1);
    render(weights, 'Happy', .7);
    render(weights, 'Happy', 1.3);
    expect(weights.every(value => value === 0)).toBe(true);
  }
});

it('gives each mood a distinct resting posture and a valid face in every call state', () => {
  const postures = new Set<string>();
  const idleFaces = new Set<string>();
  for (const mood of Object.keys(moods) as Mood[]) {
    const pose = restingPose(mood, 'idle', 2);
    // Compare the actual resting shapes, including the subtle idle blends.
    const render = makeEye(shapes, false);
    const weights: number[] = [];
    render(weights, pose.face, 0, 0, 0, mood);
    render(weights, pose.face, 1, 0, 0, mood);
    idleFaces.add(weights.join(','));
    postures.add([pose.pitch, pose.tilt, pose.lean].join(','));
    for (const phase of ['idle', 'attend', 'busy', 'speaking']) {
      expect(Object.hasOwn(faces, restingPose(mood, phase, 2).face)).toBe(true);
    }
  }
  expect(idleFaces.size).toBe(Object.keys(moods).length);
  expect(postures.size).toBe(Object.keys(moods).length);
});

it('settles without joking eyes and releases the idle blend when directed', () => {
  for (const mood of ['reassuring', 'content'] as const) {
    const render = makeEye(shapes, false);
    const weights: number[] = [];
    const { face } = restingPose(mood, 'idle', 8);
    render(weights, face, 0, 0, 0, mood);
    render(weights, face, 1, 0, 0, mood);
    expect(weights[shapes.KnowingSmile] + weights[shapes.SuppressedAmusement]).toBe(0);
    expect(weights[shapes.Reassured]).toBeGreaterThan(0);
    expect(weights[shapes.Neutral] + weights[shapes.Reassured]).toBeCloseTo(1);
    render(weights, 'KnowingSmile', 2, 0, 0);
    render(weights, 'KnowingSmile', 3, 0, 0);
    expect(weights[shapes.KnowingSmile]).toBe(1);
  }
});

it('keeps the scan together, reverses with the hands and settles on the caller', () => {
  for (const variant of [1, -1]) {
    const eyes = [makeEye(shapes, false), makeEye(shapes, true)];
    for (const [s, direction] of [[0, 0], [.72, variant], [1.94, -variant], [3.18, 0]]) {
      const gaze = compareGaze(s, variant);
      expect(gaze).toBeCloseTo(direction);
      for (const render of eyes) {
        const weights: number[] = [];
        render(weights, 'Scanning', s, gaze);
        if (s > 0) expect(weights[direction ? direction > 0 ? shapes.ScanLeft : shapes.ScanRight : shapes.Scanning]).toBe(1);
        expect(weights.reduce((sum, x) => sum + x)).toBeCloseTo(1);
      }
    }
  }
});

it('winks once on the right, reopens, and finishes a blink interrupted by a new face', () => {
  for (const right of [false, true]) {
    const render = makeEye(shapes, right);
    const weights: number[] = [];
    render(weights, 'Wink', 0);
    render(weights, 'Wink', .6);
    expect(weights[shapes.Blink]).toBe(right ? .96 : 0);
    render(weights, 'Wink', 1.3);
    expect(weights.every(weight => weight === 0)).toBe(true);
    render(weights, 'Neutral', 1.5);
    render(weights, 'Neutral', 2.46);
    expect(weights[shapes.Blink]).toBe(1);
    render(weights, 'Curious', 2.47);
    render(weights, 'Curious', 2.9);
    expect(weights[shapes.Blink]).toBe(0);
    expect(weights[shapes.Curious]).toBe(1);
  }
});

it('holds a softer gaze across pauses and avoids pointing through a tender reply', () => {
  for (const phase of ['attend', 'speaking', 'idle']) {
    expect(restingPose('tender', phase, 3)).toMatchObject({ face: 'Soft', speech: 'rest' });
  }
  expect(restingPose('tender', 'speaking', 2, false, true).face).toBe('Soft');
  expect(restingPose('solemn', 'speaking', 2, false, true).face).toBe('Soft');
  expect(restingPose('steady', 'speaking', 2, false, true).face).toBe('Happy');
  expect(restingPose('tender', 'busy', .1).face).toBe('Soft');
  expect(restingPose('tender', 'busy', .8).face).toBe('Pensive');
  expect(restingPose('bright', 'idle', 3).face).toBe('Delighted');
  expect(restingPose('bright', 'attend', .3).face).toBe('Happy');
  expect(restingPose('bright', 'attend', 1.5).face).toBe('Soft');
  expect(restingPose('bright', 'busy', .6).face).toBe('Soft');
  expect(restingPose('bright', 'speaking', .3, true)).toMatchObject({ face:'Soft', speech:'rest' });
  expect(restingPose('bright', 'speaking', 2, true).face).toBe('Happy');
  expect(restingPose('steady', 'idle', 3).face).toBe('Neutral');
});
