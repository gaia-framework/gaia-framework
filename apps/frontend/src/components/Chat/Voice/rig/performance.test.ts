import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Bone, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { expect, it } from 'vitest';
import { gestures, type Direction } from '../../../../utils/voice/companionDirection';
import { makeGestures, sampler } from './gesture';
import { makeKeyboard } from './keyboard';
import { gestures as cues, moves, resolveCue } from './library';

type Gesture = Direction['gesture'];
const names = Object.keys(gestures) as Gesture[];
const samples = 32;
// The smallest chat stage is 5rem at the default 16px font. Use the widest
// camera span (typing) so the visibility check is conservative for all poses.
const pixel = 5.57 / 80;

async function loadRig(stage: 'reaction' | 'speaking' = 'reaction') {
  const bytes = readFileSync(resolve(process.cwd(), 'public/voice-companion/companion.glb'));
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const { scene, animations } = await loader.parseAsync(new Uint8Array(bytes).buffer, '');
  const play = makeGestures(scene, animations);
  const typeKeys = makeKeyboard(scene);
  const bones: Bone[] = [];
  scene.traverse(node => { if (node instanceof Bone) bones.push(node); });
  const restore = bones.map(bone => {
    const position = bone.position.clone(), quaternion = bone.quaternion.clone();
    return () => {
      bone.position.copy(position);
      bone.quaternion.copy(quaternion);
    };
  });
  const clips = new Map(animations.map(clip => [clip.name, clip.tracks.flatMap(track => {
    const [name, channel] = track.name.split('.');
    if (channel !== 'quaternion' && channel !== 'position') return [];
    const value = scene.getObjectByName(name)![channel];
    const sample = sampler(track);
    return [(t: number) => value.fromArray(sample.evaluate(t))];
  })]));
  // Track the visor, both elbows, wrists, digits and boots in the call camera's
  // projection. Face morphs and mood biases must not make two gestures pass.
  const points = bones.filter(b => /^(Head$|Radius_|Palm_|.+_02_|Sole_)/.test(b.name));
  const feet = ['Sole_R', 'Sole_L'].map(name => scene.getObjectByName(name)!);
  const point = new Vector3();
  return (gesture: Gesture, s: number, variant: number) => {
    const { action, move } = resolveCue({ gesture, mood: 'steady', face: 'Neutral' });
    const [clip, offset, duration] = moves[action];
    const phase = s * 2 * Math.PI / duration;
    const time = action === 'Idle' ? .18 * (1 - Math.cos(phase)) : offset + s;
    for (const reset of restore) reset();
    for (const apply of clips.get(clip)!) apply(time);
    const speaking = stage === 'speaking';
    const beats = speaking ? [.3, .9, 1.5].filter(at => at <= s).map(at => ({ at, weight: .75 })) : [];
    const clauses = speaking ? [{ offset: 0, end: 1.94 }] : [];
    play(action, s, phase, { move, age: s, s, stage, variant, beats, clauses });
    if (action === 'Typing') typeKeys(s);
    scene.updateMatrixWorld(true);
    const positions = points.flatMap(bone => {
      if (bone.name === 'Head') point.set(0, .9, -.8);
      else point.set(0, 0, bone.name.includes('_02_') ? -.16 : 0);
      point.applyMatrix4(bone.matrixWorld);
      return [point.x, (point.y - .1 * point.z) / Math.hypot(1, .1)];
    });
    return { positions, feet: feet.map(bone => new Vector3().setFromMatrixPosition(bone.matrixWorld)) };
  };
}

type Path = { name: Gesture; variant: number; frames: number[][] };

function distinct(a: Path, b: Path) {
  // Compare corresponding beats, including opposite start-side variants.
  // A single bad frame should not count as a distinct performance.
  let previous = false;
  for (const [i, frame] of a.frames.entries()) {
    const different = frame.some((value, j) => Math.abs(value - b.frames[i][j]) >= pixel);
    if (previous && different) return true;
    previous = different;
  }
  return false;
}

it.each(['reaction', 'speaking'] as const)('gives every cue distinct motion during %s', async stage => {
  expect(Object.keys(cues).sort()).toEqual([...names].sort());
  const pose = await loadRig(stage);
  const paths: Path[] = [];
  for (const name of names) {
    const { duration, action } = resolveCue({ gesture: name, mood: 'steady', face: 'Neutral' });
    for (const variant of [1, 2]) {
      // Remove the matched idle breath. An unknown cue falling through to
      // Idle must fail even if the duration and facial expression differ.
      const frames = Array.from({ length: samples + 1 }, (_, i) => {
        const s = duration * i / samples;
        const rest = pose('rest', s, variant);
        const frame = pose(name, s, variant);
        return frame.positions.map((value, k) => value - rest.positions[k]);
      });
      expect(frames.every(frame => frame.every(Number.isFinite)), name).toBe(true);
      if (action === 'Idle' && stage === 'reaction') {
        // Procedural overlays ease into and out of the unaccented pose.
        for (const edge of [frames[0], frames[samples]]) {
          expect(Math.max(...edge.map(Math.abs)), name).toBeLessThan(pixel);
        }
      }
      paths.push({ name, variant, frames });
    }
  }
  const duplicates: string[] = [];
  for (const [i, a] of paths.entries()) for (const b of paths.slice(0, i)) {
    if (a.name !== b.name && !distinct(a, b)) {
      duplicates.push(`${a.name} (${a.variant}) and ${b.name} (${b.variant})`);
    }
  }
  expect(duplicates).toEqual([]);
});

it('keeps each boot planted through upper-body gestures and lands the jump on both marks', async () => {
  const pose = await loadRig();
  const marks = pose('rest', 0, 1).feet;
  for (const name of names) {
    const { duration } = resolveCue({ gesture: name, mood: 'steady', face: 'Neutral' });
    let airborne = false;
    let drift = 0;
    for (let i = 0; i <= samples; i++) {
      const { feet } = pose(name, duration * i / samples, 1);
      if (feet.every((foot, k) => foot.y > marks[k].y + pixel)) airborne = true;
      const contact = i === 0 || i === samples;
      if (name === 'thoughtfulPacing' && !contact) {
        // The right foot steps forward once and comes back. Left supports it.
        expect(feet[0].y).toBeGreaterThanOrEqual(marks[0].y - .00005);
        drift = Math.max(drift, feet[1].distanceTo(marks[1]));
      } else if (name !== 'jump' || contact) {
        drift = Math.max(drift, ...feet.map((foot, k) => foot.distanceTo(marks[k])));
      }
    }
    expect(drift, name).toBeCloseTo(0, 4);
    expect(airborne, name).toBe(name === 'jump');
  }
});
