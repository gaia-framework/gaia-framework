import {
  type KeyframeTrack,
  type Interpolant,
  type Object3D,
  type AnimationClip,
  Bone,
  Euler,
  Quaternion,
  MathUtils,
  Vector3,
} from 'three';

import type { Mood } from '../../../../utils/voice/companionDirection';

// Three assigns this factory at runtime according to the track interpolation.
export const sampler = (track: KeyframeTrack) =>
  (track as KeyframeTrack & { createInterpolant(): Interpolant }).createInterpolant();

type Pose = [Object3D, Quaternion][];
export interface Acting {
  s: number;
  age: number;
  stage: string;
  mood?: Mood;
  move: string;
  stillness?: number;
  energy?: number;
  attention?: number;
  ear?: number;
  inflection?: number;
  support?: number;
  variant: number;
  beats: { at: number; weight: number }[];
  clauses: { offset: number; end: number }[];
}
const ease = (x: number) => MathUtils.smootherstep(x, 0, 1);
const smooth = (t: number, start: number, stop: number) => ease((t - start) / (stop - start));
const sweep = (s: number, a: number, b: number, c: number, d: number) =>
  smooth(s, a, b) * (1 - smooth(s, c, d));

function conversational(action: string, { move }: Acting) {
  return action === 'Listen' || action === 'Think'
    || (action === 'Idle' && (move === 'rest' || move === 'explain' || move === 'gentle'));
}

// Positive is toward the robot's right hand (screen left).
export function glanceGaze(s: number, dir: number) {
  return dir * sweep(s, 0, .32, 1.03, 1.71);
}

export function compareGaze(s: number, dir: number) {
  return dir * (sweep(s, 0, .56, 1.08, 1.78) - sweep(s, 1.08, 1.78, 2.23, 2.84));
}

// Preserve both endpoints and vary only the speed of the movement between
// them. A short lead-in has time to show its intention before the main beat.
export function cueTime(s: number, duration: number, variant: number, intro: boolean) {
  const t = MathUtils.clamp(s / duration, 0, 1);
  const bias = intro ? .38 : .105 * Math.sin(variant * 2.41);
  return duration * (t + bias * t * (1 - t));
}

// Let the eyes find the target before the head turns. These offsets move
// both eyes in the same direction and leave the caller in focus at rest.
export function gazeAt(move: string, s: number, variant: number) {
  const dir = variant % 2 ? 1 : -1;
  switch (move) {
    case 'glance': return glanceGaze(s, dir);
    case 'compare':
    case 'look': return compareGaze(s, dir);
    case 'doubleTake': return dir * (sweep(s, 0, .27, .54, .87) - .32 * sweep(s, .75, .93, 1, 1.24));
    case 'returnAttention': return dir * sweep(s, 0, .28, .38, .93);
    case 'thoughtfulPacing': return sweep(s, .03, .56, 1.63, 2.37);
    case 'reconsider': return .82 * sweep(s, .56, 1.05, 1.53, 2.11);
    case 'listeningAdjustment': return -.42 * dir * sweep(s, .04, .49, 1.16, 1.94);
    case 'lookUp': return .88 * dir * sweep(s, .03, .52, 1.53, 2.42);
    default: return 0;
  }
}

const deg = Math.PI / 180;
const unit = new Quaternion();
const euler = new Euler();
const q = new Quaternion();

// Extract parent-local rotations from actual Blender clips. Only the selected
// joints are overridden. Do not change limb lengths or the boot / piston rig.
export function makeGestures(root: Object3D, animations: AnimationClip[]) {
  const byName = (name: string) => root.getObjectByName(name)!;
  const chest = byName('Chest'),
    head = byName('Head');
  const upper = byName('Humerus_R'),
    lower = byName('Radius_R');
  const right = new Set<Object3D>(),
    left = new Set<Object3D>();
  for (const [arm, group] of [
    [upper, right],
    [byName('Humerus_L'), left],
  ] as const)
    arm.traverse((o) => {
      if (o instanceof Bone) group.add(o);
    });

  function sample(clip: string, seconds: number, group: Set<Object3D>) {
    const poses: Pose = [];
    for (const track of animations.find((a) => a.name === clip)!.tracks) {
      const [name, channel] = track.name.split('.');
      if (channel !== 'quaternion') continue;
      const o = byName(name);
      if (!group.has(o)) continue;
      poses.push([o, new Quaternion().fromArray(sampler(track).evaluate(seconds)).normalize()]);
    }
    return poses;
  }
  const relaxed = sample('Welcome', 1.48, right);
  // Bring the three fingers into a loose curl and turn the wrist inward.
  // The reference palm is open, so this rotation must include the digits.
  for (const [bone, q] of relaxed) {
    if (/^(Thumb|Index|Middle|Little)/.test(bone.name))
      q.copy(bone.quaternion.clone().slerp(q, bone.name.startsWith('Thumb') ? 1.32 : 1.61));
  }
  const palm = byName('Palm_R'),
    farUpper = byName('Humerus_L');
  const down = sample('Welcome', 1.46, new Set([chest]));
  const atEase = sample('Welcome', .18, new Set([chest, head, ...left]));
  const indicate = sample('Workflow', 0.91, left);
  const pondering = sample('Workflow', 1.56, right);
  // Each easing curve is evaluated from clip time. Pausing or moving the
  // timeline always reproduces the same pose regardless of the frame rate.
  function mix(pose: Pose, w = 1) {
    if (w <= 0) return;
    for (const [bone, target] of pose) bone.quaternion.slerp(target, Math.min(1, w));
  }
  function tilt(b: Object3D, x: number, y: number, z: number) {
    b.quaternion.multiply(q.setFromEuler(euler.set(x * deg, y * deg, z * deg, 'YXZ')));
  }
  // Rotate the entire arm about the shoulder in the chest's coordinate system.
  // Chest -Z is up and +Y points out of the breastplate.
  function shoulder(b: Object3D, x: number, y: number, z: number) {
    b.quaternion.premultiply(unit.setFromEuler(euler.set(x * deg, y * deg, z * deg, 'ZXY')));
  }
  function lowerHand(weight = 1, breath = 0) {
    mix(relaxed, weight);
    shoulder(upper, (-6 + breath * 1.45) * weight, -16 * weight, (-3 + breath * 0.99) * weight);
    tilt(lower, 0, 0, -3 * weight);
    tilt(palm, 8 * weight, -12 * weight, -3 * weight);
    palm
      .rotateZ(0.28 * weight)
      .rotateY(0.35 * weight)
      .rotateX(-0.25 * weight);
  }
  // Voice choreography works in the rig's local coordinates. Keep the legs,
  // pistons and feet in the sampled stance, with no stretch or mesh scaling.
  const offer = sample('Welcome', 0.04, right);
  const liftRight = sample('Jump', 1.46, right);
  const liftLeft = sample('Jump', 1.46, left);
  const farPalm = byName('Palm_L');
  const pulseAt = (t: number, c: number, w: number) => Math.exp(-(((t - c) / w) ** 2));

  // Curl each finger toward the inside of the offer palm. The thumb stays
  // outside the knuckles, with its own smaller arc.
  const fist: Pose = [];
  // Preserve each digit's original axial roll while bending its two segments.
  const fingertip = new Vector3(0, 0, -1);
  function bendFinger(bone: Object3D, direction: Vector3, pose = fist) {
    const seed = bone.name.endsWith('_L') ? indicate : relaxed;
    const initial = seed.find(([joint]) => joint === bone)![1];
    const swing = new Quaternion().setFromUnitVectors(fingertip.clone().applyQuaternion(initial), direction);
    const target = swing.multiply(initial);
    pose.push([bone, target]);
    return target;
  }
  for (const [finger, bend, tip, spread] of [
    ['Index', 68, 76, 3],
    ['Middle', 75, 79, 0],
    ['Little', 80, 81, -5],
    ['Thumb', 17, 37, 42],
  ] as const) {
    const towardPalm = (angle: number) =>
      fingertip.clone().applyEuler(new Euler(angle * deg, spread * deg, 0, 'YXZ'));
    const knuckle = bendFinger(byName(finger + '_01_R'), towardPalm(bend));
    bendFinger(byName(finger + '_02_R'), towardPalm(bend + tip).applyQuaternion(knuckle.clone().invert()));
  }

  function reassure(s: number) {
    const lean = sweep(s, 0, 0.77, 1.98, 2.99);
    const reach = sweep(s, 0.21, 1.13, 1.9, 3.12);
    const nod = sweep(s, 0.54, 1.19, 1.34, 2.06);
    tilt(chest, 4.2 * lean, 0, -2.6 * lean);
    tilt(head, 7.8 * nod - 1.3 * lean, 5.4 * lean, -1.7 * nod);
    mix(offer, 0.74 * reach);
    shoulder(upper, -4 * reach, 0, -7 * reach);
    tilt(palm, 15 * sweep(s, 0.47, 1.28, 2, 2.92), -5 * reach, 8 * reach);
  }

  function welcome(s: number) {
    const near = sweep(s, 0.14, 0.93, 1.67, 2.71);
    const far = sweep(s, 0.05, 0.81, 1.56, 2.52);
    const open = sweep(s, 0.29, 1.08, 1.46, 2.38);
    tilt(chest, 2.7 * pulseAt(s, 0.26, 0.17) - 3.1 * open, 0, 2.1 * (far - near));
    tilt(head, 4.3 * pulseAt(s, 1.18, 0.22), -3.9 * open, -1.3 * near);
    mix(offer, 0.86 * near);
    mix(indicate, 0.92 * far);
    shoulder(upper, 2 * near, 4 * open, 15 * open);
    shoulder(farUpper, 8 * far, open, -8 * open);
    tilt(palm, 15 * near, 3 * open, 9 * open);
    tilt(farPalm, 10 * far, 4 * open, -21 * open);
  }

  function listen(s: number, dir: number) {
    const ear = sweep(s, 0, 0.6, 1.72, 2.44);
    const lean = sweep(s, 0.16, 0.89, 1.59, 2.54);
    const nod = pulseAt(s, 1.39, 0.22);
    tilt(head, -3.5 * ear + 5.2 * nod, 10.5 * dir * ear, 8.6 * dir * ear);
    tilt(chest, 6.3 * lean, 1.8 * dir * lean, 3.1 * dir * lean);
    shoulder(upper, -7 * lean, -2 * lean, 0);
    shoulder(farUpper, -5 * lean, 2 * lean, 0);
  }

  function present(s: number) {
    // Eyes lead the open hand, then return to the caller while the arm
    // remains extended toward the point of interest.
    const gaze = sweep(s, 0.04, 0.67, 1.15, 1.93);
    const turn = sweep(s, 0.17, 0.89, 1.8, 2.72);
    const reach = sweep(s, 0.26, 1.03, 1.94, 2.91);
    const wrist = sweep(s, 0.49, 1.14, 1.78, 2.56);
    tilt(head, 3.7 * gaze + 3.1 * pulseAt(s, 1.94, 0.23), -3.7 * gaze, -19 * gaze + 6 * turn);
    tilt(chest, -1.8 * turn, 1.6 * turn, -8 * turn);
    mix(indicate, reach);
    shoulder(farUpper, 13 * reach, 2 * wrist, -9 * reach);
    tilt(farPalm, 12 * wrist, 2 * wrist, -28 * wrist);
    shoulder(upper, 0, -3 * turn, -5 * turn);
  }

  function cheer(s: number) {
    const reach = sweep(s, 0.03, 0.68, 1.56, 2.52);
    const pump = sweep(s, 0.54, 0.89, 1.06, 1.69);
    const draw = pulseAt(s, 0.51, 0.16) + 0.56 * pulseAt(s, 1.62, 0.18);
    tilt(chest, 3 * draw - 4 * pump, 3 * pump, -5 * reach);
    tilt(head, 4.3 * draw - 3 * pump, -4.9 * reach, 6.2 * reach);
    mix(offer, reach);
    shoulder(upper, 12 * draw - 14 * pump, -4 * pump, 9 * reach);
    tilt(palm, 19 * reach + 5 * pump, 0, -18 * reach);
    mix(fist, sweep(s, 0.06, 0.71, 1.65, 2.39));
    shoulder(farUpper, 5 * pump, 6 * pump, 0);
  }

  function breathe(s: number) {
    const inhale = sweep(s, 0.09, 1.53, 1.86, 3.92);
    const rise = sweep(s, 0.29, 1.61, 1.99, 3.71);
    const release = pulseAt(s, 3.42, 0.32);
    tilt(chest, -4.6 * inhale + 1.5 * release, 0, 0);
    tilt(head, -3.8 * rise + 4.1 * release, 2.2 * inhale, 0);
    shoulder(upper, -10 * rise, -11 * rise, 1.5 * rise);
    shoulder(farUpper, -7 * rise, 13 * rise, -2 * rise);
    tilt(palm, 4 * rise, 0, 8 * rise);
    tilt(farPalm, 5 * rise, 0, -8 * rise);
  }

  // The original arms have different proportions and wrist axes. Aim each
  // segment separately in chest space (+Y forward, -Z up) and bake the result
  // into local rotations once. Keep the native twist and lengths of the rig.
  type Direction = [number, number, number];
  const restingWrist = {
    R: relaxed.find(([bone]) => bone === palm)![1],
    L: sample('Welcome', 0.04, new Set([farPalm]))[0][1],
  };
  function arm(
    side: 'R' | 'L',
    elbow: Direction,
    wrist: Direction,
    fingers: Direction,
    facing: Direction,
  ): Pose {
    const seed = side === 'R' ? offer : indicate;
    const parent = new Quaternion();
    const pose: Pose = [];
    function aim(name: string, direction: Direction) {
      const bone = byName(name + '_' + side);
      const local = seed.find(([joint]) => joint === bone)![1];
      const start = parent.clone().multiply(local);
      const goal = new Vector3(...direction).normalize();
      const swing = new Quaternion().setFromUnitVectors(fingertip.clone().applyQuaternion(start), goal);
      const target = swing.multiply(start);
      if (name === 'Palm') {
        const normal = side === 'R' ? new Vector3(0, 1, 0) : new Vector3(-0.75, -0.66, 0);
        normal.applyQuaternion(target).normalize();
        const to = new Vector3(...facing).projectOnPlane(goal).normalize();
        const turn = Math.atan2(goal.dot(normal.clone().cross(to)), normal.dot(to));
        target.premultiply(new Quaternion().setFromAxisAngle(goal, turn));
      }
      const rotation = parent.clone().invert().multiply(target);
      pose.push([bone, rotation]);
      parent.copy(target);
      return rotation;
    }
    aim('Humerus', elbow);
    const forearm = aim('Radius', wrist);
    const hand = aim('Palm', fingers);
    // Share axial roll with the forearm so the wrist never spins through a
    // half turn by itself. Opposite twists preserve the final palm direction.
    const delta = hand.clone().multiply(restingWrist[side].clone().invert());
    const twist = Math.atan2(delta.w < 0 ? -delta.z : delta.z, Math.abs(delta.w));
    const roll = new Quaternion().setFromAxisAngle(fingertip, -twist);
    forearm.multiply(roll);
    hand.premultiply(roll.invert());
    return pose;
  }
  const openHand = offer.filter(([bone]) => /^(Thumb|Index|Middle|Little)/.test(bone.name));
  const pointCurl = fist.filter(([bone]) => !bone.name.startsWith('Index'));
  const saluteArm = arm('R', [-7, 7, 2], [-5, 8, -5], [1, 3, -9], [1, 9, 1]);
  const heart = arm('R', [-7, 8, 6], [6, 8, -1], [10, -1, -2], [0, -1, 0]);
  const chin = arm('R', [-6, 6, 7], [3, 9, -5], [6, 4, -7], [4, -7, 1]);
  const giveRight = arm('R', [-4, 7, 6], [6, 9, -2], [2, 9, -2], [2, 1, -8]);
  const giveLeft = arm('L', [9, 3, 4], [3, 10, 2], [-6, 9, -1], [-3, 1, -8]);
  const pointArm = arm('R', [-8, 6, 2], [-9, 4, -2], [-9, 2, -2], [0, 2, 8]);
  const stopRight = arm('R', [-8, 4, 5], [-4, 9, -3], [-4, 3, -8], [0, 1, 0]);
  const stopLeft = arm('L', [9, 3, 4], [8, 5, -3], [6, 4, -8], [0, 1, 0]);
  const calmRight = arm('R', [-5, 5, 7], [0, 9, 1], [1, 9, 1], [0, 1, 9]);
  const calmLeft = arm('L', [9, 3, 4], [5, 8, 1], [1, 9, 1], [0, 1, 9]);
  const goodbye = arm('L', [10, 1, 4], [10, 2, -4], [5, 2, -9], [0, 1, 0]);
  const tally = arm('R', [-9, 4, 4], [-9, 5, -4], [-2, 2, -9], [1, 9, 1]);
  const scaleRight = arm('R', [-8, 4, 6], [-6, 8, -1], [-5, 9, 0], [0, 1, -8]);
  const scaleLeft = arm('L', [10, 3, 4], [7, 7, -1], [4, 9, 0], [0, 1, -8]);

  // Straighten one curled finger at a time, preserving the axial roll of
  // each digit. Spread the fingertips so they read even on a small canvas.
  const digits = ['Index', 'Middle', 'Little'].map((name, index): Pose =>
    fist.filter(([bone]) => bone.name.startsWith(name)).map(([bone, curled]) => {
      const spread = bone.name.includes('_01_') ? (index - 1) * 15 : 0;
      const goal = fingertip.clone().applyAxisAngle(new Vector3(0, 1, 0), deg * spread);
      const swing = new Quaternion().setFromUnitVectors(fingertip.clone().applyQuaternion(curled), goal);
      return [bone, swing.multiply(curled)];
    }),
  );

  function count(s: number) {
    const raise = sweep(s, .04, .72, 2.55, 3.47);
    const gaze = sweep(s, 0, .54, 1.64, 2.28);
    mix(tally, raise);
    mix(fist, raise);
    let beat = 0;
    for (let i = 0; i < digits.length; i++) {
      const at = .73 + i * .65;
      mix(digits[i], sweep(s, at - .13, at + .12, 2.6, 3.29));
      beat += pulseAt(s, at + .03, .13);
    }
    shoulder(upper, -5 * beat, 0, 0);
    tilt(chest, -2 * raise, 0, 4 * gaze);
    tilt(head, 5 * gaze + 3 * beat, -4 * gaze, 16 * gaze);
  }

  function compare(s: number, dir: number) {
    // Gaze travels ahead of the palms. Balance both sides briefly before
    // turning back to the caller, alternating the starting side across turns.
    const raise = sweep(s, .06, .84, 2.82, 3.7);
    const gaze = compareGaze(s, dir);
    const scale = dir * (sweep(s, .31, .92, 1.2, 1.99) - sweep(s, 1.2, 1.99, 2.36, 2.98));
    mix(scaleRight, raise);
    mix(scaleLeft, raise);
    mix(openHand, .88 * raise);
    shoulder(upper, -5 * raise - 12 * scale, -8 * scale, 0);
    shoulder(farUpper, -5 * raise + 12 * scale, -8 * scale, 0);
    tilt(head, 6 * Math.abs(gaze), -3 * gaze, 15 * gaze);
    tilt(chest, 2 * raise, -2 * scale, 3 * scale - 8 * raise);
  }

  function salute(s: number) {
    const lift = sweep(s, 0.05, 0.78, 1.23, 2.39);
    const flick = pulseAt(s, 1.43, 0.19);
    tilt(chest, -3 * lift, 0, -4 * lift);
    tilt(head, 6 * pulseAt(s, 0.96, 0.23) - 2 * flick, 3 * lift, 4 * lift);
    mix(saluteArm, lift);
    mix(openHand, sweep(s, 0.18, 0.72, 1.43, 2.31));
    shoulder(upper, 2 * flick, 0, 10 * flick);
    tilt(palm, 8 * flick, -12 * flick, 0);
  }

  function thanks(s: number) {
    const reach = sweep(s, 0.07, 1, 1.91, 3.02);
    const bow = sweep(s, 0.53, 1.35, 1.48, 2.43);
    tilt(chest, 10 * bow, -2 * reach, 3 * reach);
    tilt(head, 9 * bow - 3 * reach, -4 * reach, -3 * reach);
    mix(heart, reach);
    mix(openHand, 0.88 * reach);
    shoulder(farUpper, 9 * bow, 0, 0);
  }

  function handOver(s: number) {
    const right = sweep(s, 0.13, 1.13, 1.78, 2.86);
    const left = sweep(s, 0.04, 1.01, 1.72, 2.72);
    const extend = sweep(s, 0.71, 1.48, 1.65, 2.34);
    tilt(chest, 5 * extend, 0, -9 * left);
    tilt(head, 9 * pulseAt(s, 0.74, 0.35) - 3 * extend, -3 * right, 6 * right);
    mix(giveRight, right);
    mix(giveLeft, left);
    mix(openHand, 0.63 * right + 0.22 * extend);
    shoulder(upper, -7 * extend, 0, 2 * extend);
    shoulder(farUpper, -6 * extend, 0, 4 * extend);
  }

  function point(s: number) {
    const gaze = sweep(s, 0, 0.59, 1.28, 1.99);
    const reach = sweep(s, 0.17, 0.93, 1.61, 2.56);
    const tap = pulseAt(s, 1.15, 0.14);
    tilt(head, -4 * gaze + 3 * tap, 2 * gaze, 26 * gaze);
    tilt(chest, -1.5 * reach, -2 * reach, 5 * reach);
    mix(pointArm, reach);
    mix(openHand, reach);
    mix(pointCurl, sweep(s, 0.17, 0.81, 1.63, 2.49));
    shoulder(upper, 2 * tap, -4 * tap, 0);
  }

  function ponder(s: number) {
    const study = sweep(s, 0.05, 1.05, 2.34, 3.4);
    const raise = sweep(s, 0.25, 1.26, 2.27, 3.51);
    const idea = sweep(s, 1.53, 2.23, 2.35, 3.08);
    tilt(chest, 2 * raise, -3 * study, 4 * study);
    tilt(head, 4 * study - 12 * idea, 6 * study, -9 * study - 9 * idea);
    mix(chin, raise);
    mix(fist, 0.49 * raise);
    mix(pointCurl, 0.58 * raise);
    tilt(palm, -8 * idea, 0, 0);
  }

  function shy(s: number, dir: number) {
    const fold = sweep(s, 0.05, 0.95, 1.87, 2.91);
    const glance = sweep(s, 1.44, 2.11, 2.19, 2.81);
    tilt(chest, 6 * fold, 3 * dir * fold, -7 * fold);
    tilt(head, 11 * fold - 10 * glance, 8 * dir * fold, dir * (-15 * fold + 18 * glance));
    mix(giveRight, 0.85 * fold);
    mix(giveLeft, 0.88 * fold);
    shoulder(upper, 18 * fold, 4 * fold, -6 * fold);
    shoulder(farUpper, 21 * fold, -6 * fold, 3 * fold);
    mix(fist, 0.41 * fold);
  }

  function chuckle(s: number) {
    const smile = sweep(s, 0.04, 0.63, 1.48, 2.52);
    const ripple = pulseAt(s, 0.82, 0.13) + 0.76 * pulseAt(s, 1.21, 0.13) + 0.41 * pulseAt(s, 1.59, 0.16);
    tilt(chest, 2 * smile + 4 * ripple, -4 * smile, 2 * smile);
    tilt(head, -7 * smile + 5 * ripple, 7 * smile, 0);
    mix(heart, sweep(s, 0.19, 0.96, 1.59, 2.59));
    shoulder(upper, 10 * smile - 4 * ripple, 0, 4 * smile);
    shoulder(farUpper, -6 * ripple, 6 * ripple, 0);
  }

  function flinch(s: number) {
    const back = sweep(s, 0, 0.39, 0.56, 1.56);
    const brace = sweep(s, 0.05, 0.63, 0.86, 2.13);
    tilt(chest, -9 * back + 2 * pulseAt(s, 1.65, 0.22), 1.5 * brace, -5 * back);
    tilt(head, -7 * back + 5 * brace, -3 * back, 4 * brace);
    mix(stopRight, brace);
    mix(stopLeft, sweep(s, 0.11, 0.67, 0.82, 1.94));
    mix(openHand, brace);
  }

  function steady(s: number) {
    const raise = sweep(s, 0.05, 0.87, 2.16, 3.21);
    const press = sweep(s, 0.81, 1.44, 1.48, 2.13) + 0.68 * pulseAt(s, 2.27, 0.27);
    tilt(chest, 3 * press, 0, -9 * raise);
    tilt(head, 3 * press - 2 * raise, 0, 7 * raise);
    mix(calmRight, raise);
    mix(calmLeft, sweep(s, 0.13, 0.97, 2.18, 3.12));
    mix(openHand, 0.93 * raise);
    shoulder(upper, 11 * press - 8 * raise, 0, 0);
    shoulder(farUpper, 12 * press - 8 * raise, 0, 0);
  }

  function groove(s: number, dir: number) {
    const weight = sweep(s, 0.04, 0.65, 2.91, 3.62);
    const cycle = (s - 0.11) * 5.05;
    const sway = dir * weight * Math.sin(cycle);
    const swing = dir * weight * Math.sin(cycle - 0.51);
    tilt(chest, 2.6 * weight * Math.cos(2 * cycle), 6.2 * sway, -7 * swing);
    tilt(head, 4 * weight * Math.cos(2 * cycle - 0.56), -8 * swing, 10 * sway);
    mix(offer, 0.33 * weight + 0.23 * swing);
    mix(indicate, 0.36 * weight - 0.24 * swing);
    mix(fist, 0.64 * weight);
    shoulder(upper, -9 * sway, -5 * weight, 0);
    shoulder(farUpper, 7 * sway, 2 * weight, 0);
    tilt(palm, 0, 8 * swing, 0);
    tilt(farPalm, 0, -8 * swing, 0);
  }

  function peek(s: number, dir: number) {
    const body = sweep(s, 0.13, 0.97, 1.64, 2.83);
    const look = sweep(s, 0.03, 0.74, 1.79, 2.68);
    const rock = body - 0.19 * pulseAt(s, 2.77, 0.21);
    tilt(chest, 3 * body, 15 * dir * rock, -7 * dir * body);
    tilt(head, -3 * look + 5 * pulseAt(s, 1.45, 0.23), 8 * dir * look, 16 * dir * look);
    shoulder(upper, 13 * body, -9 * body - 6 * dir * rock, 0);
    shoulder(farUpper, 12 * body, 10 * body - 6 * dir * rock, 0);
  }

  function farewell(s: number) {
    const reach = sweep(s, 0.08, 0.99, 2.19, 3.11);
    const wave = sweep(s, 0.76, 1.15, 1.97, 2.49) * Math.sin(5.1 * (s - 1));
    tilt(chest, 1.7 * reach, -4 * reach, -12 * reach);
    tilt(head, 5 * pulseAt(s, 2.15, 0.27), -9 * reach, 11 * reach);
    mix(goodbye, reach);
    shoulder(farUpper, 0, 3 * wave, 0);
    tilt(farPalm, 0, 14 * wave, -6 * wave);
  }

  // The two segment directions are specified in palm space. Keep rotations
  // independent of display size, frame rate and the previous gesture.
  function finger(name: string, base: Direction, end: Direction, side: 'R' | 'L' = 'R'): Pose {
    const result: Pose = [];
    const knuckle = bendFinger(byName(name + '_01_' + side), new Vector3(...base).normalize(), result);
    bendFinger(byName(name + '_02_' + side), new Vector3(...end).normalize().applyQuaternion(knuckle.clone().invert()), result);
    return result;
  }
  const thumbUp = finger('Thumb', [-10, 1, -1], [-10, .5, 0]);
  const thumbNear = finger('Thumb', [3, 10, -6], [2, 1, -10]);
  const indexNear = finger('Index', [-1, -2, -10], [-3, 4, -9]);
  const pinchCurl = fist.filter(([bone]) => /^(Middle|Little)/.test(bone.name));
  const spreadLeft = [
    ...finger('Index', [1, -1, -10], [1, -1, -10], 'L'),
    ...finger('Middle', [0, 0, -10], [0, 0, -10], 'L'),
    ...finger('Little', [-1, 1, -10], [-1, 1, -10], 'L'),
  ];
  const watch = arm('L', [9, 4, 7], [-4, 10, -1], [-9, 4, 1], [0, 1, 7]);
  const check = arm('R', [-7, 7, 5], [10, 3, -4], [9, -5, -2], [0, 0, 1]);
  const pinch = arm('R', [-9, 5, 6], [-4, 7, -6], [-9, 2, -3], [0, 0, 1]);
  const spanRight = arm('R', [-10, 3, 2], [-10, 1, -1], [-9, 2, -1], [0, 9, -1]);
  const spanLeft = arm('L', [10, 2, 0], [10, 2, -1], [9, 3, -1], [0, 9, -1]);
  const hold = arm('R', [-6, 6, 7], [1, 10, -1], [-1, 1, -10], [0, 1, 0]);
  const raisedThumb = arm('R', [-9, 4, 6], [-4, 9, -4], [2, 9, 1], [-9, 4, 0]);
  const beckon = arm('R', [-7, 7, 5], [-3, 10, -2], [-7, 9, 0], [0, 1, -10]);
  const reachHigh = arm('R', [-9, 4, -2], [-5, 4, -9], [-4, 3.6, -10], [0, 1, 0]);
  const lineStart = arm('R', [-5, 6, 8], [5, 9, 4], [0, 9, 0], [1, 1, 9]);
  const lineEnd = arm('R', [-8, 7, 3], [-8, 5, -5], [-8, 4, -5], [0, 0, 1]);

  function checkTime(s: number) {
    const glance = sweep(s, 0, .86, 1.94, 2.64);
    const wrist = sweep(s, .08, .85, 2.23, 3.16);
    const reach = sweep(s, .31, 1.16, 2.03, 2.99);
    const tap = pulseAt(s, 1.33, .14) + .82 * pulseAt(s, 1.78, .14);
    tilt(chest, 4 * glance, 0, 17 * wrist);
    tilt(head, 14 * glance - 3 * tap, -3 * glance, -17 * glance);
    mix(watch, wrist);
    mix(check, reach);
    mix(openHand, reach);
    mix(pointCurl, reach);
    // Round the arc under the chin as the finger crosses the visor.
    shoulder(upper, 5 * (pulseAt(s, .9, .13) + pulseAt(s, 2.36, .14)), 0, 0);
    tilt(palm, 7 * tap, 0, 0);
  }

  const indexJoint = byName('Index_01_R');
  function tiny(s: number) {
    const lift = sweep(s, .03, .76, 2, 2.92);
    const narrow = sweep(s, .64, 1.29, 1.87, 2.44);
    const look = sweep(s, .05, .63, 1.32, 1.92);
    mix(pinch, lift);
    mix(pinchCurl, lift);
    mix(thumbNear, lift);
    mix(indexNear, lift);
    tilt(indexJoint, -25 * (lift - narrow), 0, 0);
    tilt(chest, 1.6 * lift, 0, 3 * lift);
    tilt(head, 4 * look + 3 * narrow, 6 * narrow, 12 * look);
  }

  function wide(s: number) {
    // Start with the hands close to the centre, then show the full span.
    const lift = sweep(s, .04, .72, 2.39, 3.29);
    const spread = sweep(s, .68, 1.71, 2.17, 3.18);
    mix(giveRight, lift);
    mix(giveLeft, lift);
    mix(openHand, lift);
    mix(spanRight, spread);
    mix(spanLeft, spread);
    mix(spreadLeft, spread);
    for (const digit of digits) mix(digit, .82 * spread);
    tilt(chest, 3 * lift - 7 * spread, 0, -6 * lift);
    tilt(head, 5 * lift - 9 * spread, -3 * spread, 8 * lift);
  }

  function pause(s: number) {
    const lift = sweep(s, .02, .67, 1.94, 2.82);
    const press = sweep(s, .49, .92, 1.74, 2.34);
    mix(hold, lift);
    mix(openHand, lift);
    shoulder(upper, -5 * press, 3 * press, -2 * press);
    tilt(chest, -3 * press, 0, 3 * lift);
    tilt(head, 5 * pulseAt(s, 1.34, .29), 1.4 * lift, -4 * lift);
  }

  function approve(s: number) {
    const lift = sweep(s, .05, .72, 1.76, 2.58);
    const yes = pulseAt(s, .96, .19);
    mix(raisedThumb, lift);
    mix(fist, lift);
    mix(thumbUp, sweep(s, .33, .73, 1.77, 2.29));
    shoulder(upper, -6 * yes, -3 * yes, 0);
    tilt(chest, -2 * lift, 0, 4 * lift);
    tilt(head, 8 * yes, -3 * lift, -4 * lift);
  }

  function invite(s: number) {
    const lift = sweep(s, 0, .76, 2.33, 3.2);
    const pull = sweep(s, .74, 1.17, 1.19, 1.63) + .88 * sweep(s, 1.61, 2.02, 2.1, 2.55);
    mix(beckon, lift);
    mix(openHand, lift);
    mix(fist, .82 * pull);
    tilt(palm, 17 * pull, 0, 0);
    shoulder(upper, -6 * pull, 0, 5 * pull);
    tilt(chest, 3 * lift - 4 * pull, 1.8 * lift, 5 * lift);
    tilt(head, 4 * pull, -5 * lift, -4 * lift);
  }

  function highFive(s: number) {
    const lift = sweep(s, .03, .81, 1.72, 2.82);
    const draw = pulseAt(s, .75, .24);
    const meet = sweep(s, .83, 1.26, 1.34, 1.99);
    const spring = pulseAt(s, 1.55, .16);
    mix(reachHigh, lift);
    mix(openHand, lift);
    for (const digit of digits) mix(digit, lift);
    shoulder(upper, 5 * draw - 5 * meet, 0, 10 * draw - 18 * meet + 2 * spring);
    tilt(palm, 7 * meet - 8 * spring, 0, 0);
    tilt(chest, -4 * draw + 5 * meet, 3 * lift, 4 * draw - 6 * meet);
    tilt(head, -6 * lift + 4 * spring, -4 * lift, 8 * lift);
  }

  function trace(s: number) {
    const lift = sweep(s, .05, .83, 2.74, 3.5);
    const rise = .53 * smooth(s, .77, 1.5) + .47 * smooth(s, 1.61, 2.31);
    const gaze = sweep(s, 0, .56, 2.22, 2.94);
    mix(lineStart, lift);
    mix(lineEnd, lift * rise);
    mix(openHand, lift);
    mix(pointCurl, lift);
    tilt(chest, 2 * lift - 4 * rise * lift, 0, 5 * gaze);
    tilt(head, (14 - 18 * rise) * gaze, 2 * lift, 19 * rise * gaze);
  }


  // Small conversational beats. The head leads the upper body, the wrists
  // follow, and the original pelvis and leg tracks always keep their contacts.
  function leanIn(s: number) {
    const reach = sweep(s, .08, .91, 1.68, 2.78);
    tilt(chest, 8.4 * reach, 0, 0);
    tilt(head, -6.1 * sweep(s, 0, .62, 1.57, 2.65), 0, 0);
    shoulder(upper, -11 * reach, -4 * reach, 0);
    shoulder(farUpper, -9 * reach, 4 * reach, 0);
  }

  function acknowledge(s: number) {
    const dip = sweep(s, .12, .55, .62, 1.23);
    tilt(head, 7.6 * dip - 1.1 * pulseAt(s, 1.23, .13), 1.7 * dip, 0);
    tilt(chest, 1.8 * sweep(s, .24, .72, .77, 1.44), 0, 0);
  }

  function lookUp(s: number, dir: number) {
    const gaze = sweep(s, 0, .78, 1.53, 2.7);
    const turn = dir * sweep(s, .17, .96, 1.91, 2.99);
    tilt(head, -13 * gaze, 4 * turn, 11 * turn);
    tilt(chest, -2.8 * gaze, 0, 3.5 * turn);
    mix(pondering, .22 * gaze);
  }

  function glance(s: number, dir: number) {
    const look = dir * sweep(s, .12, .68, 1.19, 2.12);
    tilt(head, 4.5 * Math.abs(look), -2 * look, 19 * look);
    tilt(chest, 0, 0, 4.4 * dir * sweep(s, .28, .91, 1.4, 2.39));
  }

  function shift(s: number, dir: number) {
    const settle = dir * sweep(s, .05, 1.16, 1.92, 3.32);
    const lag = dir * sweep(s, .32, 1.43, 2.23, 3.43);
    tilt(chest, -1.1 * Math.abs(settle), 7.2 * settle, 5 * settle);
    tilt(head, 0, -5 * lag, -4 * lag);
    shoulder(upper, -3 * lag, -6 * lag, 0);
    shoulder(farUpper, 4 * lag, -5 * lag, 0);
  }

  function shoulderLift(s: number, dir: number) {
    const lift = sweep(s, .05, .58, .95, 1.85);
    const side = dir * lift;
    tilt(head, 2.4 * lift, 7 * side, -4 * side);
    tilt(chest, 0, -4.8 * side, 2 * side);
    shoulder(dir > 0 ? farUpper : upper, -8 * lift, 14 * side, 0);
    tilt(dir > 0 ? farPalm : palm, 0, -13 * side, 8 * side);
  }

  function bounce(s: number) {
    // Two small, diminishing rises without scaling the legs or moving the soles.
    const up = pulseAt(s, .72, .21) + .56 * pulseAt(s, 1.4, .23);
    const dip = pulseAt(s, .39, .16) + .7 * pulseAt(s, 1.06, .18) + .35 * pulseAt(s, 1.76, .19);
    tilt(chest, 5 * dip - 4.6 * up, 0, 0);
    tilt(head, 4 * dip - 3.2 * up, -2.8 * up, 0);
    mix(offer, .29 * up);
    mix(indicate, .31 * up);
    shoulder(upper, 4 * dip, -6 * up, 0);
    shoulder(farUpper, 4 * dip, 6 * up, 0);
  }

  const gatherRight = arm('R', [-8, 2, 6], [7, 6, 0], [2.4, 8, -2], [9, -3, -2]);
  const gatherLeft = arm('L', [5, 8, 5], [-2, 9, 2], [-3.2, 9, 1], [-9, -3, -2]);
  function gather(s: number) {
    const open = sweep(s, .04, .73, 1.81, 3.11);
    const bring = sweep(s, .62, 1.48, 1.91, 2.96);
    mix(giveRight, open);
    mix(giveLeft, open);
    mix(spanRight, .3 * open * (1 - bring));
    mix(spanLeft, .3 * open * (1 - bring));
    mix(gatherRight, bring);
    mix(gatherLeft, bring);
    mix(openHand, .69 * open);
    mix(spreadLeft, .6 * open);
    tilt(head, 8 * sweep(s, .18, .71, 1.26, 2.05), 0, -3 * bring);
    tilt(chest, 3.8 * open, 0, -4 * bring);
  }

  function straighten(s: number) {
    const rise = sweep(s, .06, .91, 1.48, 2.6);
    const set = sweep(s, .33, 1.02, 1.54, 2.69);
    tilt(chest, -6.5 * rise, 0, 3 * rise);
    tilt(head, 3.5 * set, 0, -3 * set);
    shoulder(upper, 14 * set, -7 * rise, -5 * set);
    shoulder(farUpper, 14 * set, 7 * rise, 5 * set);
    mix(fist, .33 * set);
  }

  function softShake(s: number, dir: number) {
    const side = dir * (sweep(s, .04, .62, .77, 1.53) - .73 * sweep(s, .77, 1.53, 1.62, 2.57));
    const lower = sweep(s, .02, .5, 1.51, 2.62);
    tilt(head, 5.5 * lower, 4 * dir * lower, 9.5 * side);
    tilt(chest, 2.5 * lower, 0, .9 * side);
  }

  function release(s: number) {
    const lift = sweep(s, 0, .61, .83, 1.79);
    const relax = sweep(s, .71, 1.74, 2.13, 3.27);
    tilt(chest, 2.8 * lift - 3.6 * relax, 0, 0);
    tilt(head, 5 * relax, -4 * relax, 0);
    mix(calmRight, .46 * lift);
    mix(calmLeft, .37 * lift);
    mix(openHand, .74 * relax);
    mix(spreadLeft, .61 * relax);
    tilt(palm, 14 * relax, 0, -14 * relax);
    tilt(farPalm, 10 * relax, -5 * relax, 11 * relax);
    shoulder(upper, 6 * relax, -9 * relax, 0);
    shoulder(farUpper, 7 * relax, 8 * relax, 0);
  }

  const underlineEnd = arm('R', [-8, 7, 7], [-7, 9, 4], [-6, 8, 2.7], [0, 0, 1]);
  function underline(s: number) {
    const raise = sweep(s, .05, .75, 2.03, 2.88);
    const slide = smooth(s, .86, 1.77) * raise;
    const look = sweep(s, .06, .59, 1.62, 2.24);
    mix(lineStart, raise);
    mix(underlineEnd, slide);
    mix(openHand, raise);
    mix(pointCurl, raise);
    tilt(chest, 2.3 * raise, 0, 5 * slide);
    tilt(head, 11 * look, 0, (17 * slide - 3) * look);
  }

  // Carry the fingertip into view a beat after the eyes open.
  function realization(s: number, dir: number) {
    const lift = sweep(s, .08, .46, .65, 1.26);
    const point = sweep(s, .16, .73, 1.06, 1.99);
    tilt(head, -9.8 * lift + 3.8 * pulseAt(s, 1.22, .21), 3.7 * dir * lift, 0);
    tilt(chest, -3.2 * lift, 0, -4 * point);
    mix(tally, .81 * point);
    mix(fist, point);
    mix(digits[0], sweep(s, .31, .66, 1.14, 1.64));
  }

  function reconsider(s: number, dir: number) {
    const begin = sweep(s, .02, .62, .76, 1.52);
    const revise = sweep(s, .76, 1.54, 1.95, 2.85);
    mix(giveLeft, .61 * begin);
    mix(chin, .68 * revise);
    tilt(head, -3.5 * begin + 5.4 * revise, dir * (4 * begin - 8 * revise), 6 * revise);
    tilt(chest, 2 * begin - 3 * revise, 0, -3.5 * begin + 4 * revise);
  }

  function apologeticDip(s: number, dir: number) {
    const bow = sweep(s, .11, .9, 1.24, 2.6);
    const dip = sweep(s, .02, .68, 1.28, 2.24);
    tilt(head, 10.1 * dip, -4.5 * dir * dip, 2 * dir * bow);
    tilt(chest, 6.6 * bow, -1.2 * dir * bow, 0);
    shoulder(farUpper, 8 * bow, -4 * bow, 0);
    mix(heart, .43 * sweep(s, .32, 1.08, 1.56, 2.54));
  }

  function hesitantReach(s: number) {
    const start = sweep(s, .18, .88, .89, 1.45);
    const resume = sweep(s, 1.25, 1.94, 2.03, 2.98);
    const offer = .43 * sweep(s, .09, .75, 1.94, 2.98) + .19 * start + .33 * resume;
    mix(giveRight, offer);
    mix(openHand, resume);
    tilt(palm, 0, 11 * start, -5 * resume);
    tilt(chest, 1.8 * start + 3 * resume, 0, -2 * resume);
    tilt(head, 7 * start, 4 * offer, 8 * start - 4 * resume);
  }

  function quietCelebration(s: number) {
    const gather = sweep(s, .12, .76, 1.35, 2.43);
    const pump = sweep(s, .48, .82, .92, 1.38);
    mix(gatherRight, .69 * gather);
    mix(fist, .92 * gather);
    shoulder(upper, -14 * pump, 2 * gather, 5 * pump);
    shoulder(farUpper, 6 * gather, 7 * pump, 0);
    tilt(chest, -2.1 * gather + 5 * pump, 0, 6 * gather);
    tilt(head, -5 * gather + 10 * pulseAt(s, 1.07, .19), -4 * gather, -5 * pump);
  }

  function doubleTake(s: number, dir: number) {
    const away = sweep(s, .08, .59, .69, 1.04);
    const snap = pulseAt(s, 1.11, .17);
    const turn = dir * (23 * away - 4 * snap + 1.8 * pulseAt(s, 1.42, .2));
    tilt(head, 1.6 * away - 6.1 * snap, -4 * dir * away, turn);
    tilt(chest, -4 * sweep(s, .86, 1.33, 1.49, 2.2), 0, 4 * dir * sweep(s, .17, .64, .73, 1.24));
    mix(indicate, .21 * sweep(s, .97, 1.35, 1.53, 2.17));
  }

  function listeningAdjustment(s: number, dir: number) {
    const ear = dir * sweep(s, .08, .73, 1.32, 2.49);
    const follow = dir * sweep(s, .32, 1.04, 1.58, 2.52);
    tilt(head, -.8 * Math.abs(ear), 7.2 * ear, -8 * ear);
    tilt(chest, 3.6 * Math.abs(follow), 1.8 * follow, 2.6 * follow);
    shoulder(upper, -4 * Math.abs(follow), 3.4 * follow, 0);
    shoulder(farUpper, -4 * Math.abs(follow), 3.4 * follow, 0);
  }

  // One deliberate step and return. Solve the telescoping thigh in pelvis
  // space, counter-rotating the shin to keep the boot level. The other sole
  // stays planted. Recompute from the sampled pose even after a seek.
  const thigh = byName('Thigh_R'), piston = byName('Piston_R'), shin = byName('Shin_R');
  const leg = new Vector3(), aim = new Vector3(), step = new Quaternion();
  function thoughtfulPacing(s: number) {
    const out = sweep(s, .61, 1.21, 2.39, 3.03);
    const lift = sweep(s, .43, .86, .94, 1.39) + sweep(s, 2.22, 2.63, 2.78, 3.17);
    leg.copy(shin.position).add(piston.position).applyQuaternion(thigh.quaternion);
    aim.copy(leg);
    aim.x -= .078 * out;
    aim.y += .1 * out;
    aim.z -= .097 * lift;
    piston.position.z += leg.length() - aim.length();
    step.setFromUnitVectors(leg.normalize(), aim.normalize());
    shin.quaternion.premultiply(thigh.quaternion);
    thigh.quaternion.premultiply(step);
    shin.quaternion.premultiply(q.copy(thigh.quaternion).invert());
    const lean = sweep(s, .05, .56, .82, 1.42) + sweep(s, 1.98, 2.43, 2.88, 3.56);
    const think = sweep(s, .04, 1.02, 2.37, 3.58);
    tilt(chest, 3.8 * think, 7 * lean - 4 * out, 7 * out);
    tilt(head, 7 * think, -4 * lean, 12 * sweep(s, .08, .88, 1.78, 2.76));
    mix(chin, .82 * think);
    shoulder(farUpper, -7 * lift, 0, 0);
  }

  function friendlyBob(s: number, dir: number) {
    const lift = sweep(s, .04, .41, .48, .95);
    const nod = sweep(s, .51, .91, .95, 1.69);
    tilt(head, -6 * lift + 5 * nod, dir * (4.3 * lift + 2 * nod), -2 * dir * lift);
    tilt(chest, -1.6 * lift + 2.5 * nod, 1.2 * dir * lift, 0);
    shoulder(upper, 0, -5 * lift, 0);
    shoulder(farUpper, 0, 5 * lift, 0);
  }

  function returnAttention(s: number, dir: number) {
    const turn = sweep(s, .08, .52, .56, 1.35);
    const align = sweep(s, .23, .62, .72, 1.67);
    const meet = sweep(s, 1, 1.48, 1.55, 2.22);
    tilt(head, 8 * turn - 4 * meet, 2.5 * dir * meet, 12 * dir * turn - 3.5 * dir * meet);
    tilt(chest, 3 * meet, -2 * dir * align, 4 * dir * align);
    mix(calmLeft, .27 * align);
  }

  function suppressedLaugh(s: number, dir: number) {
    const hold = sweep(s, .06, .57, 1.14, 2.09);
    const ripple = pulseAt(s, .64, .15) + .65 * pulseAt(s, 1.06, .16);
    tilt(chest, 3.6 * hold + 2.8 * ripple, -1 * dir * hold, 2.5 * dir * hold);
    tilt(head, 5.4 * hold - 2.9 * ripple, -5 * dir * hold, -4 * dir * hold);
    shoulder(upper, -5 * ripple, -3 * ripple, 0);
    shoulder(farUpper, -6 * ripple, 4 * ripple, 0);
    mix(chin, .37 * hold);
  }

  const drawIn = arm('L', [9, 1, 7], [-5, 9, -5], [-4, 7, -3], [-1, 2, -9]);
  const sendOut = arm('L', [5, 8, 3], [4, 9, -1], [4, 9, -5], [-1, 2, -9]);
  function encouragingPush(s: number) {
    const collect = sweep(s, .03, .73, .81, 1.47);
    const send = sweep(s, .78, 1.47, 1.84, 2.81);
    mix(drawIn, .76 * collect);
    mix(sendOut, .99 * send);
    mix(spreadLeft, .82 * send);
    mix(heart, .39 * sweep(s, .28, 1.19, 1.63, 2.72));
    tilt(chest, -2 * collect + 4 * send, 0, -8 * send);
    tilt(head, -4 * collect + 5.4 * pulseAt(s, 1.54, .24), 0, 5 * send);
  }

  const accents = new Map<string, (s: number, dir: number) => void>([
    ['leanIn', leanIn],
    ['acknowledge', acknowledge],
    ['lookUp', lookUp],
    ['glance', glance],
    ['shift', shift],
    ['shoulderLift', shoulderLift],
    ['bounce', bounce],
    ['gather', gather],
    ['straighten', straighten],
    ['softShake', softShake],
    ['release', release],
    ['underline', underline],
    ['realization', realization],
    ['reconsider', reconsider],
    ['apologeticDip', apologeticDip],
    ['hesitantReach', hesitantReach],
    ['quietCelebration', quietCelebration],
    ['doubleTake', doubleTake],
    ['listeningAdjustment', listeningAdjustment],
    ['thoughtfulPacing', thoughtfulPacing],
    ['friendlyBob', friendlyBob],
    ['returnAttention', returnAttention],
    ['suppressedLaugh', suppressedLaugh],
    ['encouragingPush', encouragingPush],
    ['time', checkTime],
    ['tiny', tiny],
    ['wide', wide],
    ['pause', pause],
    ['approve', approve],
    ['invite', invite],
    ['highFive', highFive],
    ['trace', trace],
    ['salute', salute],
    ['thanks', thanks],
    ['offer', handOver],
    ['point', point],
    ['ponder', ponder],
    ['shy', shy],
    ['chuckle', chuckle],
    ['flinch', flinch],
    ['steady', steady],
    ['groove', groove],
    ['peek', peek],
    ['farewell', farewell],
    ['count', count],
    ['compare', compare],
    ['reassure', reassure],
    ['welcome', welcome],
    ['listen', listen],
    ['present', present],
    ['cheer', cheer],
    ['breathe', breathe],
  ]);
  // Preserve the current turn's posture between accents. The two hands
  // settle differently for each mood. The animation blend handles changes
  // of turn and keeps the arms free for the next authored movement.
  function settle(mood: Mood, age: number, weight: number, movement: number) {
    const breath = movement * Math.sin(age * 1.32 + .38 * Math.sin(age * .73));
    const beat = movement * Math.sin(2.85 * age + .4 * Math.cos(age * .82));
    const rest = (p: Pose, amount: number) => mix(p, weight * amount);
    switch (mood) {
      case 'bright':
        rest(offer, .23 + .045 * beat);
        rest(indicate, .32 + .045 * beat);
        tilt(chest, 0, 1.8 * beat * weight, -3 * weight);
        break;
      case 'warm': rest(heart, .38 + .035 * breath); break;
      case 'tender':
        rest(giveRight, .24);
        rest(giveLeft, .28);
        tilt(chest, 1.3 * breath * weight, 0, 4 * weight);
        break;
      case 'curious':
        rest(pondering, .38);
        tilt(head, 1.5 * breath * weight, 0, -5 * weight);
        break;
      case 'focused': rest(chin, .32); rest(indicate, .18); break;
      case 'playful':
        rest(indicate, .38 + .07 * beat);
        tilt(chest, 0, (3 + 2 * beat) * weight, -4 * weight);
        break;
      case 'reflective':
        rest(chin, .49 + .035 * breath);
        tilt(head, 0, 0, 7 * weight);
        break;
      case 'serene':
        tilt(chest, -1.9 * breath * weight, 0, 0);
        shoulder(upper, 0, -4 * weight, 0);
        shoulder(farUpper, 0, 4 * weight, 0);
        break;
      case 'proud':
        rest(heart, .53);
        shoulder(farUpper, 0, 8 * weight, 0);
        break;
      case 'earnest': rest(offer, .35); break;
      case 'cautious': rest(calmRight, .29); rest(calmLeft, .17); break;
      case 'patient':
        rest(calmLeft, .35);
        tilt(chest, .9 * breath * weight, 0, -2 * weight);
        break;
      case 'inspired':
        rest(giveRight, .46 + .05 * beat);
        rest(indicate, .56 + .04 * breath);
        tilt(chest, (2.2 + .7 * breath) * weight, 0, -3 * weight);
        break;
      case 'solemn':
        rest(heart, .24);
        tilt(chest, (2.4 + .55 * breath) * weight, 0, 4 * weight);
        shoulder(farUpper, 4 * weight, -4 * weight, 0);
        break;
      case 'relieved':
        rest(openHand, .48);
        shoulder(farUpper, 5 * weight, 5 * weight, 0);
        tilt(chest, -1.2 * breath * weight, 0, 2 * weight);
        break;
      case 'fascinated':
        rest(giveLeft, .36);
        rest(pondering, .28);
        tilt(head, -1.4 * breath * weight, 0, 5 * weight);
        break;
      case 'amused':
        rest(heart, .26 + .045 * beat);
        tilt(chest, -2 * weight, -3 * weight, -4 * weight);
        break;
      case 'compassionate':
        rest(heart, .44);
        rest(giveLeft, .15);
        tilt(chest, (1.7 + .5 * breath) * weight, 0, -4 * weight);
        break;
      case 'anticipatory':
        rest(gatherRight, .28 + .03 * beat);
        rest(gatherLeft, .32 + .03 * beat);
        break;
      case 'engaged':
        rest(indicate, .24);
        tilt(chest, 1.2 * weight, 0, 4 * weight);
        break;
      case 'optimistic':
        rest(giveLeft, .32 + .035 * beat);
        rest(openHand, .44);
        tilt(chest, -1.3 * weight, 0, 3 * weight);
        break;
      case 'protective':
        rest(calmLeft, .46);
        rest(calmRight, .31);
        tilt(chest, 1.1 * weight, 0, -3 * weight);
        break;
      case 'reassuring':
        rest(giveRight, .31);
        rest(calmLeft, .19);
        tilt(head, .9 * breath * weight, 0, -2.3 * weight);
        break;
      case 'nostalgic':
        rest(heart, .3 + .025 * breath);
        tilt(head, 0, 0, -7.3 * weight);
        break;
      case 'motivated':
        rest(fist, .57);
        rest(gatherRight, .33);
        shoulder(farUpper, 5 * weight, 6 * weight, 0);
        break;
      case 'contemplative':
        rest(chin, .41);
        rest(calmLeft, .16);
        tilt(head, 0, 0, -5 * weight);
        break;
      case 'affectionate':
        rest(heart, .48);
        rest(openHand, .37);
        tilt(chest, 1.4 * weight, -2 * weight, 3 * weight);
        break;
      case 'encouraging':
        rest(giveLeft, .39 + .03 * beat);
        rest(gatherRight, .28);
        tilt(chest, 0, 0, -3.6 * weight);
        break;
      case 'content':
        rest(openHand, .56);
        rest(spreadLeft, .34);
        tilt(chest, -.86 * breath * weight, 1.5 * weight, 0);
        break;
      case 'confident':
        rest(spanRight, .27);
        rest(spanLeft, .33);
        tilt(chest, -2.5 * weight, 0, 2 * weight);
        break;
    }
  }

  function listenQuietly(act: Acting, freedom: number) {
    const { s, variant, attention = 0, ear: accent = 0 } = act;
    // Turn the receiver toward the caller first, then bring the chest along.
    // Let the conversation clock signal an acknowledgment independently
    // of the looping clip. Keep both hands down and face the caller.
    const ear = smooth(s, 0, .53) * (1 - .36 * smooth(s, 1.7, 3));
    const lean = smooth(s, .14, .83) * (1 - .4 * smooth(s, 2, 4));
    const side = Math.sin(variant * 2.41) > .3 ? 1 : -1;
    // During a long turn, balance toward the other ear once, with the
    // shoulders following. No extra nod that could imply agreement.
    const wait = 5.9 + 1.35 * Math.sin(variant * 1.09);
    const adjust = sweep(s - wait, 0, 1.32, 2.91, 4.72) * side * (.52 + .48 * freedom);
    tilt(head, 0, -4.1 * adjust, -3.3 * adjust);
    tilt(chest, 0, -1.4 * adjust, -.74 * adjust);
    const turn = side * ear * (.7 + .3 * freedom);
    tilt(head, -.9 * ear + 5.7 * attention, 4.8 * turn + 4.8 * accent, 3.8 * turn - 2.9 * accent);
    tilt(chest, 2.8 * lean + .85 * attention, .86 * side * lean + .76 * accent, .68 * side * lean);
  }

  function conversationalPose(act: Acting) {
    const { age, s, stage, variant, stillness = 0 } = act;
    const freedom = 1 - stillness;
    // Breathe on a continuous clock through short silences. A slightly
    // longer exhale and delayed head lift keep the helmet off a fixed loop.
    const cycle = age * 1.36 + .35 * Math.sin(age * .68) + .27 * Math.sin(age * .39);
    const inhale = Math.sin(cycle) + .16 * Math.sin(2 * cycle);
    const breath = .47 + .53 * freedom;
    const shift = freedom * (.62 * Math.sin(age * .77) + .38 * Math.sin(age * 1.17));
    tilt(chest, -.84 * inhale * breath, .62 * shift, -.48 * Math.sin(age * .84) * freedom);
    tilt(head, -.54 * Math.sin(cycle - .38) * breath, .95 * shift, .65 * Math.sin(age * .57) * freedom);
    if (act.mood) {
      const weight = stage === 'speaking' ? .52 : stage === 'attend' ? .77 : 1;
      settle(act.mood, age, weight * (1 - .42 * stillness), freedom);
    }
    if (stage === 'attend' || stage === 'listening') listenQuietly(act, freedom);
    if (stage === 'busy') {
      // A brief gap between words is not a new train of thought.
      const consider = sweep(s, .36, .95, 1.45, 2.23) * (.4 + .6 * freedom);
      const turn = (variant % 2 ? 1 : -1) * consider;
      tilt(head, -4.4 * consider, 2.9 * turn, 6.2 * turn);
      tilt(chest, 0, 0, 1.8 * turn);
    }
    if (stage === 'idle') {
      const wait = 5.3 + 1.5 * Math.sin(variant * 1.71);
      const glance = sweep(s - wait, 0, .57, 1, 1.89) * freedom;
      tilt(head, 1.6 * glance, 0, (variant % 2 ? 5 : -5) * glance);
    }
  }

  function perform(action: string, act: Acting) {
    const { age, s, stage, move, variant } = act;
    const dir = variant % 2 ? 1 : -1;
    if (conversational(action, act)) {
      conversationalPose(act);
      if (stage !== 'speaking') return;
    } else if (action === 'Idle') {
      const alive = Math.sin(age * 1.63 + 0.33 * Math.sin(age * 0.71));
      const shift = Math.sin(age * 0.88) * 0.62 + Math.sin(age * 1.42) * 0.38;
      tilt(chest, 0.58 * alive, 0.78 * shift, -0.65 * Math.sin(age * 1.02));
      tilt(head, -0.48 * alive, 0.84 * Math.sin(age * 1.18 + 0.6), 1.14 * shift);
      const accent = accents.get(move);
      if (accent) return accent(s, dir);
    }
    if (action !== 'Idle') return;
    // Anticipation, contact and follow-through have different timing.
    if (move === 'comfort' || move === 'consider' || move === 'wonder') {
      // Reactions ease out into ordinary speech, leaving the feet in stance.
      const w = sweep(s, 0, 0.51, 1.16, 2.1);
      if (move === 'comfort') {
        const lean = sweep(s, 0, 0.69, 1.64, 2.62);
        tilt(chest, 5.4 * lean, -2 * lean, 2 * lean);
        tilt(head, 4 * lean + 4 * pulseAt(s, 0.89, 0.23), 7.8 * lean, 1.4 * lean);
        // A softer hand drawn in toward the heart outlasts the initial
        // head dip. Save the open-handed reach for encouragement.
        mix(heart, .64 * sweep(s, .18, 1.04, 1.83, 2.64));
        mix(giveLeft, .35 * lean);
      } else if (move === 'consider') {
        tilt(head, -4.6 * w, 8 * w * dir, 6 * w * dir);
        tilt(chest, 1.6 * w, 1.8 * w * dir, 2.7 * w * dir);
        mix(pondering, 0.8 * w);
      } else {
        tilt(chest, -4 * w, 2 * w, -3 * w);
        tilt(head, -7 * w, -7 * w, 4 * w);
        mix(offer, 0.53 * w);
        mix(indicate, 0.48 * w);
      }
      if (move === 'comfort') return;
    }
    if (move === 'bow') {
      const bend = sweep(s, 0.23, 1, 1.34, 2.2);
      const chin = sweep(s, 0.12, 0.87, 1.45, 2.3);
      tilt(chest, 23 * bend - 2.8 * pulseAt(s, 0.18, 0.13) - 1.4 * pulseAt(s, 2.22, 0.14), 0, 0);
      tilt(head, 11 * chin, 3 * chin, 0);
      shoulder(upper, 51 * bend, -6 * bend, 0);
      shoulder(farUpper, 28 * bend, 4 * bend, 0);
      return;
    }
    if (move === 'look') {
      const gaze = sweep(s, 0.15, 0.79, 1.02, 1.78) - 0.83 * sweep(s, 1.12, 1.87, 2.19, 2.97);
      const shoulderTurn = sweep(s, 0.32, 0.98, 1.13, 1.94) - 0.75 * sweep(s, 1.27, 2, 2.32, 3.08);
      tilt(head, -5 * Math.abs(gaze), -5.1 * gaze, 32 * gaze);
      tilt(chest, 0, -2.4 * shoulderTurn, 11 * shoulderTurn);
      return;
    }
    if (move === 'shake') {
      const side = sweep(s, 0.12, 0.43, 1.25, 1.81) * Math.sin((s - 0.14) * 8.9);
      tilt(head, -2.4 * Math.abs(side), -3 * side, 18 * side);
      tilt(chest, 0, 0.7 * side, 2.6 * side);
      return;
    }
    if (move === 'nod') {
      const nod = pulseAt(s, 0.56, 0.19) + 0.57 * pulseAt(s, 1.08, 0.18);
      tilt(head, 14 * nod - 3.4 * pulseAt(s, 0.28, 0.15), -1.6 * nod, 2 * nod);
      tilt(chest, 4.2 * pulseAt(s, 0.68, 0.26), 0, 0);
      return;
    }
    if (move === 'shrug') {
      const lift = sweep(s, 0.23, 0.81, 1.24, 1.97);
      const left = sweep(s, 0.13, 0.69, 1.12, 1.89);
      mix(offer, 0.94 * lift);
      mix(indicate, left);
      mix(liftLeft, 0.23 * left);
      tilt(head, -3 * lift, -11 * left, 6 * lift);
      tilt(chest, -3.3 * lift, 2 * left, -6 * lift);
      tilt(palm, 10 * lift, 0, 14 * lift);
      tilt(farPalm, 15 * left, 0, -23 * left);
      return;
    }
    if (move === 'dance') {
      const w = sweep(s, 0.06, 0.65, 3.98, 4.73);
      const phase = (s - 0.24) * Math.PI * 1.97;
      const sway = Math.sin(phase),
        bounce = Math.cos(2 * phase);
      tilt(chest, w * (1 + 4.1 * bounce), w * 8.4 * sway, w * 9.8 * Math.sin(phase - 0.49));
      tilt(
        head,
        w * (3.8 * Math.cos(2 * phase - 0.63) - 3),
        -w * 12.3 * Math.sin(phase - 0.7),
        -w * 10 * sway,
      );
      mix(liftRight, w * (0.6 + 0.39 * Math.sin(phase + 0.61)));
      mix(liftLeft, w * (0.6 - 0.39 * Math.sin(phase + 0.61)));
      tilt(palm, 5 * w, 0, w * 17 * Math.cos(phase));
      tilt(farPalm, 5 * w, 0, -w * 17 * Math.cos(phase));
      return;
    }
    if (move === 'laugh') {
      const roll = sweep(s, 0.06, 0.5, 1.48, 2.14);
      const chuckle =
        roll *
        (0.55 * pulseAt(s, 0.43, 0.13) +
          pulseAt(s, 0.87, 0.16) +
          0.78 * pulseAt(s, 1.32, 0.14) +
          0.42 * pulseAt(s, 1.69, 0.15));
      tilt(chest, 9 * chuckle - 4 * roll, -2 * roll, -5 * roll);
      tilt(head, -9 * roll + 8 * chuckle, 6 * roll, 2 * roll);
      mix(pondering, 0.59 * roll + 0.09 * chuckle);
      shoulder(farUpper, -9 * chuckle, 0, 0);
      return;
    }
    if (move === 'stretch') {
      const w = sweep(s, 0.34, 1.34, 2.09, 3.21);
      const curl = pulseAt(s, 0.35, 0.22);
      tilt(chest, 5 * curl - 7 * w, 3.1 * Math.sin(3 * s) * w, 0);
      tilt(head, 5 * curl - 10 * w, 5.5 * Math.sin(3 * s - 0.66) * w, 0);
      mix(liftRight, w);
      mix(liftLeft, sweep(s, 0.26, 1.23, 2.16, 3.35));
      tilt(palm, 17 * w, 0, 6 * w);
      tilt(farPalm, 17 * w, 0, -6 * w);
      return;
    }
    if (stage === 'speaking') speak(act, dir);
  }

  function speak(act: Acting, dir: number) {
    const { s, move, beats, clauses, variant, stillness = 0, energy = 1 } = act;
    const scale = move === 'consider' || move === 'wonder' ? smooth(s, 1.5, 2.2) : energy;
    // Layer a syllable onset and the slower breath on conversational poses.
    // Never move an authored prop, or raise an arm to speak an ordinary word.
    const { inflection = 0, support = 0 } = act;
    tilt(head, -3.9 * inflection + .65 * support, dir * .92 * support, dir * 1.35 * inflection);
    tilt(chest, -.94 * support, 0, .53 * dir * support);
    const arms = move === 'rest' ? 0 : scale * (1 - stillness);
    let accent = 0,
      follow = 0,
      open = 0,
      rightWeight = 0,
      leftWeight = 0;
    // A playout beat arrives at or after its onset. Start from zero
    // so inserting it mid-frame cannot pop the head or shoulders forward.
    for (const { at, weight } of beats) {
      const t = s - at;
      if (t < 0 || t > .55) continue;
      accent += (sweep(t, 0, .128, .13, .36) - .16 * sweep(t, .28, .385, .39, .55)) * weight;
      follow += sweep(t, .04, .19, .21, .49) * weight;
    }
    for (const [i, part] of clauses.entries()) {
      if (part.end < s - 0.33 || part.offset > s + 0.25) continue;
      const start = part.offset;
      const len = part.end - start;
      const phrase = sweep(
        s,
        start,
        start + Math.min(0.38, 0.55 * len),
        part.end - 0.14,
        part.end + 0.32,
      );
      open = Math.max(open, phrase);
      if (move === 'rest') continue;
      const wide = move === 'explain';
      const amp = wide ? .74 : .4;
      const lead = (variant + i) % 2 === 0;
      const arm = amp * phrase * sweep(s, start - 0.05, start + 0.52, start + 1.12, start + 1.9);
      const second =
        len > 2.5
          ? amp * 0.72 * phrase * sweep(s, start + 1.48, start + 2.13, start + 2.64, start + 3.44)
          : 0;
      leftWeight = Math.max(leftWeight, lead ? arm : second);
      rightWeight = Math.max(rightWeight, lead ? second : arm);
    }
    const emphasis = scale * (1 - .68 * stillness);
    accent *= emphasis;
    follow *= emphasis;
    open *= arms;
    leftWeight *= arms;
    rightWeight *= arms;
    const tiltSide = dir * (1.8 + 1.7 * Math.sin(s * 1.64)) * open;
    tilt(head, 3.8 * accent - 1.1 * open, tiltSide, -2.4 * dir * open + 1.35 * follow);
    tilt(chest, 1.35 * follow, 1.31 * dir * open, 3 * (rightWeight - leftWeight));
    if (!arms) return;
    mix(indicate, leftWeight);
    mix(variant % 3 === 1 ? pondering : offer, rightWeight);
    const release = follow * (1 - stillness);
    shoulder(upper, -3 * release, -0.8 * open, 1.6 * release);
    shoulder(farUpper, -2 * release, 0, -1.5 * release);
    tilt(palm, 7 * rightWeight, 0, 9 * follow * rightWeight);
    tilt(farPalm, 6 * leftWeight, 0, -9 * follow * leftWeight);
  }
  return function gesture(action: string, t: number, phase: number, act: Acting) {
    if (action === 'Idle' || action === 'Listen') {
      // Ease the background Welcome clip toward its neutral upper-body
      // sample. Keep the legs, helmet details and scarf in the authored rig.
      const rest = conversational(action, act) ? act.stillness ?? 0 : 0;
      mix(atEase, rest);
      const breath = Math.sin(phase) * (1 - rest);
      lowerHand(1, breath);
      mix(down, 0.41);
      tilt(head, 1, -1, -3);
      tilt(chest, .75 * Math.sin(phase * 2) * (1 - rest), .65 * breath, 1.05 * breath);
    } else if (action === 'Jump') {
      lowerHand(1 - smooth(t, 0.42, 0.99) + smooth(t, 1.81, 2.61));
    } else if (action === 'Wave') {
      lowerHand(1 - smooth(t, 0, 0.46) + smooth(t, 1.7, 2.45));
    } else if (action === 'Workflow') {
      lowerHand(0.49 + 0.51 * smooth(t, 2.78, 3.87));
    } else if (action === 'Devices' || action === 'Memory') {
      // Don't move the arm out from under an active hologram.
      lowerHand(0.48 * (1 - smooth(t, 0, 0.33)) + smooth(t, 3.48, 4));
    }
    perform(action, act);
  };
}
