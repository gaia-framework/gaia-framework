import { Euler, MathUtils, type Object3D, Quaternion, Vector3 } from 'three';

type Side = 'R' | 'L';
type Strike = [time: number, finger: 'Index' | 'Middle', column: number, row: number];
// Two short bursts, a pause to read, then a final line. Only one key is down
// at a time. The columns and rows follow the laptop's rotated X/Z grid.
const strokes: Record<Side, Strike[]> = {
  R: [
    [0.51, 'Index', 2, 1],
    [0.85, 'Middle', 1, 2],
    [1.23, 'Index', 3, 1],
    [1.65, 'Middle', 1, 1],
    [1.98, 'Index', 2, 1],
    [2.68, 'Middle', 1, 2],
    [3.11, 'Index', 2, 1],
    [3.48, 'Middle', 1, 1],
  ],
  L: [
    [0.69, 'Middle', 9, 0],
    [1.04, 'Index', 7, 0],
    [1.43, 'Middle', 8, 0],
    [1.81, 'Index', 7, 0],
    [2.17, 'Middle', 9, 0],
    [2.92, 'Index', 7, 0],
    [3.27, 'Middle', 8, 0],
    [3.69, 'Index', 7, 0],
  ],
};

// Baked dimensions of the 11 x 4 caps in DeskMidnightenamel. The separate
// keyboard inlay mesh sits below the keys. Distal lengths are measured to the
// lowest rigid skin vertex of each rounded pad, beyond the last finger joint.
const keyTop = 0.76224;
const pads = {
  R: { Index: 0.277405, Middle: 0.227817 },
  L: { Index: 0.224397, Middle: 0.244126 },
};
const forward = new Vector3(0, 0, -1);
const down = new Vector3(0, -1, 0);

export function makeKeyboard(root: Object3D) {
  const find = (name: string) => root.getObjectByName(name)!;
  const chest = find('Chest');
  const head = find('Head');
  // The far arm is shorter. Turn the shoulders into the keyboard while the
  // head keeps its authored screen glances and the boots stay planted.
  const lean = new Quaternion().setFromEuler(new Euler(0.27, -0.45, 1.09, 'ZXY'));
  const look = new Quaternion();
  const axis = new Vector3();
  const twist = new Quaternion();

  function hand(side: Side) {
    const near = side === 'R';
    const upper = find('Humerus_' + side);
    const lower = find('Radius_' + side);
    const palm = find('Palm_' + side);
    const a = lower.position.length();
    const b = palm.position.length();
    const pole = new Vector3(near ? -1 : 1, -0.25, -0.12);
    const orientation = new Quaternion().setFromEuler(
      new Euler(Math.PI + 0.12, near ? 0.13 : -0.12, near ? 0 : -2.38, 'YXZ'),
    );
    const digits = (['Index', 'Middle', 'Little', 'Thumb'] as const).map((name) => ({
      name,
      joint: find(name + '_01_' + side),
      tip: find(name + '_02_' + side),
      direction: name === 'Index'
        ? new Vector3(near ? 0.37 : -0.23, near ? -0.2 : -0.57, 1).normalize()
        : new Vector3(0, near ? -0.62 : -0.43, 1).normalize(),
    }));
    // Work backwards from each exact key contact to a wrist position. This is
    // independent of clip time, including when playback skips frames.
    const keys = strokes[side].map(([time, finger, col, row]) => {
      const { joint, tip, direction } = digits.find((d) => d.name === finger)!;
      const target = new Vector3(
        -0.605 + 0.11695 * col - 0.0284 * row,
        keyTop + pads[side][finger],
        1.187 + 0.027 * col + 0.1234 * row,
      );
      target.sub(joint.position.clone().applyQuaternion(orientation));
      target.addScaledVector(direction, -tip.position.length());
      return { time, finger, target };
    });

    const shoulder = new Vector3();
    const wrist = new Vector3();
    const elbow = new Vector3();
    const reach = new Vector3();
    const bend = new Vector3();
    const normal = new Vector3();
    const parent = new Quaternion();
    const world = new Quaternion();
    const aim = (bone: Object3D, dir: Vector3) => {
      world.multiplyQuaternions(parent, bone.quaternion);
      axis.copy(forward).applyQuaternion(world);
      world.premultiply(twist.setFromUnitVectors(axis, dir));
      bone.quaternion.copy(parent).invert().multiply(world);
      parent.copy(world);
    };

    return (t: number) => {
      let i = 0;
      while (i + 1 < keys.length && keys[i + 1].time < t) i++;
      const current = keys[i];
      const next = keys[Math.min(i + 1, keys.length - 1)];
      const hold = 0.033;
      const travel = MathUtils.smootherstep(t, current.time + hold, next.time - hold);
      const stroke = t < (current.time + next.time) / 2 ? current : next;
      const lift = MathUtils.smootherstep(Math.abs(t - stroke.time), hold, 0.154);
      wrist.copy(current.target).lerp(next.target, travel);
      wrist.y += 0.054 * lift;
      // Two-link inverse kinematics. Project an outward elbow pole into the
      // plane perpendicular to the reach and solve the triangle analytically.
      upper.getWorldPosition(shoulder);
      reach.subVectors(wrist, shoulder);
      const distance = MathUtils.clamp(reach.length(), Math.abs(a - b) + 0.001, a + b - 0.001);
      reach.normalize();
      const along = (a * a - b * b + distance * distance) / (2 * distance);
      bend.copy(pole).projectOnPlane(reach).normalize();
      elbow.copy(shoulder).addScaledVector(reach, along).addScaledVector(bend, Math.sqrt(a * a - along * along));
      chest.getWorldQuaternion(parent);
      aim(upper, normal.subVectors(elbow, shoulder).normalize());
      aim(lower, normal.subVectors(wrist, elbow).normalize());
      palm.quaternion.copy(parent).invert().multiply(orientation);

      for (const { name, joint, tip, direction } of digits) {
        parent.copy(orientation);
        const hover = name === stroke.finger ? lift : 1;
        normal.copy(direction);
        normal.y += 0.28 * hover;
        if (name === 'Thumb') normal.set(near ? 1 : -1, near ? -0.23 : 0.09, -0.35);
        if (name === 'Little') normal.set(near ? -0.52 : 0.4, -0.1, 0.93);
        aim(joint, normal.normalize());
        normal.copy(down);
        normal.z += 0.72 * hover;
        if (name === 'Thumb') normal.set(near ? 1 : -1, near ? -0.12 : 0.02, 0.51);
        aim(tip, normal.normalize());
      }
    };
  }

  const right = hand('R');
  const left = hand('L');
  return (time: number) => {
    look.multiplyQuaternions(chest.quaternion, head.quaternion);
    chest.quaternion.slerp(lean, 0.925);
    head.quaternion.copy(chest.quaternion).invert().multiply(look);
    right(time);
    left(time);
  };
}
