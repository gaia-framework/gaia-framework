import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Scene, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { expect, it } from 'vitest';
import { compareGaze, cueTime, gazeAt, glanceGaze, makeGestures, sampler, type Acting } from './gesture';
import { holograms } from './holograms';
import { gestures } from './library';

async function rig() {
  const bytes = readFileSync(resolve(process.cwd(), 'public/voice-companion/companion.glb'));
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const { scene, animations } = await loader.parseAsync(new Uint8Array(bytes).buffer, '');
  const play = makeGestures(scene, animations);
  // Apply even the constant tracks on each frame like the worker. A mixer
  // can skip unchanged values and leave an old procedural rotation behind.
  const bindings = animations.find(clip => clip.name === 'Welcome')!.tracks.map(track => {
    const [name, field] = track.name.split('.');
    if (field !== 'position' && field !== 'quaternion') return () => {};
    const target = scene.getObjectByName(name)![field];
    const read = sampler(track);
    return (time: number) => target.fromArray(read.evaluate(time));
  });
  function sample(move: string, s: number, variant = 1, options: Partial<Acting> = {}) {
    const listening = options.stage === 'attend';
    const phase = s * Math.PI * 2 / (listening ? 3.4 : 6);
    for (const apply of bindings) apply(.18 * (1 - Math.cos(phase)));
    play(listening ? 'Listen' : 'Idle', s, phase,
      { s, age: s, move, stage: 'speaking', variant, beats: [], clauses: [], ...options });
    scene.updateMatrixWorld(true);
  }
  const point = (name: string, z = 0) => scene.getObjectByName(name)!.localToWorld(new Vector3(0, 0, z));
  const visor = () => scene.getObjectByName('Head')!.localToWorld(new Vector3(0, .9, -.8));
  return { scene, animations, sample, point, visor };
}

it('settles into a small breath even after several clip loops, keeping hands low and feet planted', async () => {
  const { sample, point, visor } = await rig();
  const quiet = { stage: 'idle', stillness: 1, mood: 'inspired' } as const;
  sample('rest', 0, 1, quiet);
  const start = visor();
  const palms = ['Palm_R', 'Palm_L'], soles = ['Sole_R', 'Sole_L'];
  const marks = [...palms, ...soles].map(name => point(name));
  let motion = 0;
  for (let i = 1; i <= 144; i++) {
    sample('rest', i * .125, 1, quiet);
    motion = Math.max(motion, visor().distanceTo(start));
    palms.forEach((name, j) => expect(point(name).distanceTo(marks[j])).toBeLessThan(.025));
    soles.forEach((name, j) => expect(point(name).distanceTo(marks[j + 2])).toBeCloseTo(0, 4));
  }
  expect(motion).toBeGreaterThan(.012);
  expect(motion).toBeLessThan(.042);
});

it('orients the helmet while listening, then acknowledges a pause without lifting a hand', async () => {
  const { sample, point, visor } = await rig();
  const listen = { stage: 'attend', stillness: 1 };
  sample('rest', 0, 1, listen);
  const start = visor();
  sample('rest', .87, 1, listen);
  expect(Math.abs(visor().x - start.x)).toBeGreaterThan(.045);
  sample('rest', 3.4, 1, listen);
  const raised = visor(), palm = point('Palm_R');
  sample('rest', 3.4, 1, { ...listen, attention: 1 });
  expect(raised.y - visor().y).toBeGreaterThan(.09);
  expect(point('Palm_R').distanceTo(palm)).toBeLessThan(.025);
  sample('rest', 3.4, 1, { ...listen, attention: 0 });
  expect(raised.distanceTo(visor())).toBeCloseTo(0, 5);
});

it('starts a speech beat at zero, reserves the arms for emphasis and lets the face lead', async () => {
  const { sample, point, visor } = await rig();
  const compare = (s: number, stillness: number, energy: number) => {
    const options = { stillness, energy };
    sample('explain', s, 1, options);
    const start = visor(), palm = point('Palm_R');
    sample('explain', s, 1, { ...options, beats: [{ at: 1, weight: 1 }], clauses: [{ offset: 1, end: 3 }] });
    return { face: visor().distanceTo(start), hand: point('Palm_R').distanceTo(palm) };
  };
  expect(compare(1, 0, 1)).toEqual({ face: 0, hand: 0 });
  expect(compare(1.13, 1, 1).face).toBeGreaterThan(.025);
  expect(compare(1.13, 1, 1).hand).toBeLessThan(.01);
  expect(compare(1.8, 1, 1).hand).toBeLessThan(.001);
  expect(compare(1.8, 0, 0)).toEqual({ face: 0, hand: 0 });
  expect(compare(1.8, 0, 1).hand).toBeGreaterThan(.12);
  expect(compare(3.45, 0, 1)).toEqual({ face: 0, hand: 0 });
});

it('extends one, two, then three fingers on the actual counting hand', async () => {
  const { sample, point } = await rig();
  const fingers = ['Index', 'Middle', 'Little'];
  for (const [i, s] of [.94, 1.59, 2.24].entries()) {
    sample('count', s);
    const raised = fingers.filter(name => {
      const base = point(name + '_01_R');
      const tip = point(name + '_02_R', -.16);
      return tip.y - base.y > .22;
    });
    expect(raised).toEqual(fingers.slice(0, i + 1));
  }
});

it('alternates the higher palm while weighing two choices, in either order', async () => {
  const { sample, point } = await rig();
  for (const variant of [1, 2]) {
    const heights = [1, 2.14].map(s => {
      sample('compare', s, variant);
      const height = point('Palm_R').y - point('Palm_L').y;
      expect(height * compareGaze(s, variant === 1 ? 1 : -1)).toBeGreaterThan(0);
      return height;
    });
    expect(heights[0] * heights[1]).toBeLessThan(-.04);
  }
});

it('closes the pinch to a small gap and opens both arms out to full span', async () => {
  const { sample, point } = await rig();
  const gap = () => point('Index_02_R', -.16).y - point('Thumb_02_R', -.16).y;
  sample('tiny', .78);
  const initial = gap();
  sample('tiny', 1.45);
  expect(gap()).toBeGreaterThan(.28);
  expect(initial - gap()).toBeGreaterThan(.1);
  const span = () => point('Middle_02_L', -.16).x - point('Middle_02_R', -.16).x;
  sample('wide', .72);
  expect(span()).toBeLessThan(1);
  sample('wide', 1.87);
  expect(span()).toBeGreaterThan(3.85);
  expect(span()).toBeLessThan(4.25);
});

it('taps twice near the opposite wrist and traces a line through two rising steps', async () => {
  const { sample, point } = await rig();
  const tip = () => point('Index_02_R', -.16);
  const gaps = [1.15, 1.33, 1.56, 1.78, 2.02].map(t => {
    sample('time', t);
    return tip().distanceTo(point('Palm_L'));
  });
  for (const i of [1, 3]) {
    expect(gaps[i]).toBeGreaterThan(.30);
    expect(gaps[i]).toBeLessThan(.34);
    expect(gaps[i]).toBeLessThan(Math.min(gaps[i - 1], gaps[i + 1]) - .03);
  }
  const path = [.81, 1.58, 2.33].map(t => {
    sample('trace', t);
    return tip();
  });
  for (const i of [1, 2]) {
    expect(path[i].y - path[i - 1].y).toBeGreaterThan(.45);
    expect(path[i - 1].x - path[i].x).toBeGreaterThan(.25);
  }
});

it('keeps a low pause palm steady and reaches forward above the shoulder for a high five', async () => {
  const { sample, point } = await rig();
  sample('pause', .96);
  const held = point('Palm_R');
  sample('pause', 1.67);
  expect(point('Palm_R').distanceTo(held)).toBeLessThan(.07);
  sample('highFive', .75);
  const drawn = point('Palm_R');
  sample('highFive', 1.36);
  const meet = point('Palm_R');
  expect(meet.y - held.y).toBeGreaterThan(.5);
  expect(meet.z - drawn.z).toBeGreaterThan(.5);
  expect(point('Index_02_R', -.16).y - meet.y).toBeGreaterThan(.5);
});

it('gives a thumbs up with folded fingers and beckons twice with a distinct open palm', async () => {
  const { sample, point } = await rig();
  sample('approve', 1.24);
  for (const name of ['Index', 'Middle', 'Little']) {
    const folded = point(name + '_02_R', -.16);
    expect(folded.distanceTo(point('Palm_R'))).toBeLessThan(.5);
    // The little finger sits highest when the fist turns sideways. Leave at
    // least one full pad of thumb protruding above even that finger.
    expect(point('Thumb_02_R', -.16).y - folded.y).toBeGreaterThan(.21);
  }
  for (const [open, bent] of [[.67, 1.17], [1.64, 2.02]]) {
    sample('invite', open);
    const start = point('Index_02_R', -.16);
    sample('invite', bent);
    const end = point('Index_02_R', -.16);
    expect(end.y - start.y).toBeGreaterThan(.5);
    expect(start.z - end.z).toBeGreaterThan(.3);
  }
});

it('shows a single hologram with the authored clip and hides it upon interruption', async () => {
  const { scene, animations } = await rig();
  const stage = new Scene();
  const panels = holograms(stage, scene);
  const visible = () => stage.children.filter(group => group.visible && group.children.some(mesh => mesh.visible));
  const unique = new Set();
  for (const clip of ['Memory', 'Devices', 'Workflow']) {
    expect(animations.some(c => c.name === clip)).toBe(true);
    panels.update(clip, 2.5);
    expect(visible()).toHaveLength(1);
    unique.add(visible()[0]);
    panels.update('Listen', 0);
    expect(visible()).toHaveLength(0);
    panels.update('Idle', 1.4);
    expect(visible()).toHaveLength(0);
  }
  expect(unique.size).toBe(3);
  panels.dispose();
});

it('looks in only one direction on a glance and returns before the body settles', () => {
  for (const dir of [-1, 1]) {
    expect(glanceGaze(0, dir)).toBeCloseTo(0);
    expect(glanceGaze(.4, dir)).toBe(dir);
    expect(glanceGaze(1.8, dir)).toBeCloseTo(0);
    for (let i = 0; i <= 25; i++) expect(glanceGaze(i / 10, dir) * dir).toBeGreaterThanOrEqual(0);
  }
});

it('brings the hands inward without overlapping and returns them to rest', async () => {
  const { sample, point } = await rig();
  const span = (s: number) => {
    sample('gather', s, 1, { stage: 'reaction' });
    return point('Middle_02_L', -.16).distanceTo(point('Middle_02_R', -.16));
  };
  const open = span(.7), closed = span(1.6);
  // The two shoulders sit at different depths in the original three-quarter
  // stance. Even when the gloves are clear in 3D they can hide each other.
  expect(point('Middle_02_L', -.16).x - point('Middle_02_R', -.16).x).toBeGreaterThan(.28);
  expect(open - closed).toBeGreaterThan(.25);
  expect(closed).toBeGreaterThan(.12);
  expect(span(3.2)).toBeGreaterThan(closed);
});

it('moves the encouraging palm forward and clear of the chest in the call camera', async () => {
  const { sample, point } = await rig();
  sample('encouragingPush', .76);
  const start = point('Middle_02_L', -.16);
  sample('encouragingPush', 1.54);
  const end = point('Middle_02_L', -.16);
  expect(end.x - start.x).toBeGreaterThan(.6);
  expect(end.z - start.z).toBeGreaterThan(.14);
  expect(end.y - start.y).toBeGreaterThan(0);
  expect(end.x - point('Palm_L').x).toBeGreaterThan(.2);
});

it('leads turns with the eyes and varies the tempo without sliding the endpoints', () => {
  for (let i = 0; i < 12; i++) {
    const dir = i % 2 ? 1 : -1;
    for (const move of ['doubleTake', 'returnAttention']) {
      expect(gazeAt(move, .31, i)).toBe(dir);
      expect(gazeAt(move, 1.3, i)).toBeCloseTo(0);
    }
    for (const intro of [false, true]) {
      let previous = cueTime(0, 2.85, i, intro);
      expect(previous).toBe(0);
      for (let n = 1; n <= 57; n++) {
        const at = cueTime(n * .05, 2.85, i, intro);
        expect(at).toBeGreaterThan(previous);
        previous = at;
      }
      expect(previous).toBeCloseTo(2.85);
    }
  }
  expect(cueTime(.42, 2.85, 1, true)).toBeGreaterThan(cueTime(.42, 2.85, 1, false));
  expect(cueTime(.85, 2.85, 1, false)).not.toEqual(cueTime(.85, 2.85, 2, false));
});

it('takes a measured step and returns with one foot planted and both boots level', async () => {
  const { sample, point } = await rig();
  sample('rest', 0);
  const left = point('Sole_L'), right = point('Sole_R'), axis = point('Sole_R', 1).sub(right);
  for (let i = 0; i <= 90; i++) {
    const s = i / 25;
    sample('thoughtfulPacing', s, 1, { stage: 'reaction' });
    const shoe = point('Sole_R');
    expect(point('Sole_L').distanceTo(left)).toBeLessThan(.001);
    expect(point('Sole_R', 1).sub(shoe).distanceTo(axis)).toBeLessThan(.001);
    expect(shoe.y - right.y).toBeGreaterThan(-.001);
    if (i === 22 || i === 67) expect(shoe.y - right.y).toBeGreaterThan(.09);
    if (s > 1.4 && s < 2.2) {
      expect(shoe.y).toBeCloseTo(right.y, 3);
      expect(shoe.z - right.z).toBeGreaterThan(.09);
    }
    if (s > 3.2 || s < .4) expect(shoe.distanceTo(right)).toBeLessThan(.001);
  }
});

it('gives each subtle gesture a distinct path while both feet remain planted', async () => {
  const { sample, point, visor } = await rig();
  const subtle = ['leanIn', 'acknowledge', 'lookUp', 'glance', 'shift', 'shoulderLift', 'bounce', 'gather',
    'straighten', 'softShake', 'release', 'underline',
    'realization', 'reconsider', 'apologeticDip', 'hesitantReach', 'quietCelebration', 'doubleTake', 'listeningAdjustment', 'friendlyBob', 'returnAttention', 'suppressedLaugh', 'encouragingPush'];
  const soles = () => [point('Sole_L'), point('Sole_R')];
  const paths = new Map<string, Vector3[]>();
  sample('rest', 0);
  const planted = soles();
  for (const [name, [action, move, duration]] of Object.entries(gestures)) {
    if (action !== 'Idle') continue;
    // Compare the body alone at the same fraction of each performance. A
    // different pair of eyes or playback speed cannot turn a repeat into a new gesture.
    const path: Vector3[] = [];
    for (let i = 0; i <= 12; i++) {
      sample(move, duration * i / 12, 1, { stage: 'reaction' });
      path.push(visor(), point('Palm_R'), point('Palm_L'), point('Chest'));
      if (subtle.includes(name)) {
        soles().forEach((sole, j) => expect(sole.distanceTo(planted[j]), name).toBeLessThan(.001));
      }
    }
    paths.set(name, path);
  }
  for (const name of subtle) {
    const path = paths.get(name)!;
    for (const [other, candidate] of paths) {
      if (other === name) continue;
      const separation = Math.max(...path.map((point, i) => point.distanceTo(candidate[i])));
      expect(separation, name + ' / ' + other).toBeGreaterThan(.04);
    }
  }
});
