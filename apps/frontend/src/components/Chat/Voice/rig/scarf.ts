import { Mesh, type Object3D, MathUtils, Quaternion, Vector3 } from 'three';

// This layer works in the original rig's units (300 illustration pixels per unit).
// Its inputs are a freshly sampled pose and animation delta in seconds. The
// Blender tracks carry the large gestures. This model supplies moving air and
// reacts to actual movement of the knot, including interruptions between clips.
const vec = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
const rotation = () => new Quaternion();
const { clamp, smootherstep } = MathUtils;
const up = vec(0, 1, 0);
const across = vec(0.556, 0, -0.831).normalize();
const along = vec(-0.831, 0, -0.556).normalize();
const { sin, cos } = Math;

export function makeScarf(root: Object3D) {
  const chest = root.getObjectByName('Chest')!;
  const chain = Array.from({ length: 6 }, (_, i) => ({
    bone: root.getObjectByName('Silk_0' + i)!,
    rest: root.getObjectByName('Silk_0' + i)!.quaternion.clone(),
    bend: vec(),
    velocity: vec(),
    // The thick fold reacts quickly. The free edge can overshoot its target.
    frequency: 23 - i * 1.87,
    damping: 0.87 - i * 0.051,
    amount: [0.055, 0.32, 0.69, 0.93, 1.045, 1.12][i],
  }));
  const folds: number[][] = [],
    panels: number[][] = [];
  let hem!: Mesh;
  root.traverse((o) => {
    if (!(o instanceof Mesh) || !o.name.startsWith('Scarf')) return;
    if (o.name.startsWith('Scarfturquoisebinding')) hem = o;
    if (o.morphTargetInfluences?.length === 4) panels.push(o.morphTargetInfluences);
    if (o.morphTargetInfluences?.length === 2) folds.push(o.morphTargetInfluences);
  });
  // Small set of samples along the free edge. All bindings share this solver.
  const positions = hem.geometry.attributes.position;
  let left = Infinity,
    right = -Infinity;
  for (let i = 0; i < positions.count; i++) {
    left = Math.min(left, positions.getX(i));
    right = Math.max(right, positions.getX(i));
  }
  const markers: number[] = [];
  for (let k = 0; k <= 12; k++) {
    const x = MathUtils.lerp(left, right, k / 12);
    let index = 0,
      best = Infinity;
    for (let i = 0; i < positions.count; i++) {
      const score = positions.getY(i) + Math.abs(positions.getX(i) - x) * 5;
      if (score < best) {
        best = score;
        index = i;
      }
    }
    markers.push(index);
  }
  const chestRest = chest.getWorldQuaternion(rotation());
  const chestPose = rotation(),
    chestInverse = rotation();
  const knot = chain[0].bone;
  const position = vec(),
    last = vec(),
    velocity = vec(),
    local = vec();
  const demand = vec(),
    target = vec(),
    force = vec();
  const correction = rotation(),
    axisTurn = rotation(),
    orientation = rotation(),
    previous = rotation(),
    delta = rotation();
  const p = vec(),
    radial = vec(),
    axis = vec();
  let age = 0,
    running = false,
    phase = 0,
    curl = 0,
    gain = 0,
    softening = 0;
  function reset() {
    for (const b of chain) {
      b.bend.setScalar(0);
      b.velocity.setScalar(0);
    }
    age = phase = curl = gain = softening = 0;
    velocity.setScalar(0);
    running = false;
  }

  function integrate(dt: number, action: string) {
    // Measure the moving attachment in the current torso frame. This makes
    // both a turn and a takeoff tug on the cloth, independently of the camera.
    if (!running) {
      last.copy(position);
      running = true;
    }
    local
      .subVectors(position, last)
      .multiplyScalar(1 / Math.max(dt, 0.0001))
      .applyQuaternion(chestInverse);
    local.clampLength(0, 3.5);
    velocity.lerp(local, 1 - Math.exp(-18 * dt));
    last.copy(position);
    // Substep at 120 Hz for phones and for accelerated playback.
    const steps = Math.ceil(dt * 120),
      h = dt / steps;
    const body = velocity.dot(across);
    // The baked jump and spin already carry most of the impulse.
    const impulse = action === 'Jump' ? 0.18 : action === 'Turn' ? 0.48 : 1;
    const reversed = action === 'Think' || action === 'Listen';
    const scale = action === 'Idle' ? 0.76 : reversed ? 0.83 : action === 'Jump' ? 0.29 : 0.42;
    const attenuation = reversed ? 0.59 : action === 'Idle' ? 0.24 : 0;
    gain = MathUtils.damp(gain, scale, 5.2, dt);
    softening = MathUtils.damp(softening, attenuation, 8, dt);
    for (let i = 0; i < steps; i++) {
      age += h;
      const t = age;
      const slow = sin(t * 1.21 + 0.41 * sin(0.37 * t));
      const medium = sin(t * 2.97 + 0.67 * slow);
      const flutter = sin(t * 5.03 + 0.56 * sin(1.39 * t));
      const air = 0.71 + 0.18 * cos(0.93 * t) + 0.1 * sin(2.04 * t);
      demand.set(
        air * (0.071 * slow + 0.078 * medium + 0.04 * flutter) + 0.023 - 0.063 * impulse * velocity.y,
        air * (0.071 * sin(1.89 * t + 0.32 * medium) + 0.046 * cos(3.83 * t + 0.27 * slow)) +
          0.073 * impulse * body,
        air * (0.138 * sin(2.51 * t + 0.55 * slow) + 0.055 * flutter) + 0.045 * impulse * body,
      );
      let source = demand;
      for (const b of chain) {
        // Propagate the deflection down the ribbon instead of giving all
        // stations the same phase. No translations or changes to bone length.
        target.copy(source).lerp(demand, 0.105);
        const w = b.frequency;
        force.subVectors(target, b.bend).multiplyScalar(w * w);
        force.addScaledVector(b.velocity, -2 * w * b.damping);
        b.velocity.addScaledVector(force, h);
        b.bend.addScaledVector(b.velocity, h);
        source = b.bend;
      }
      phase += h * (4.86 + 1.15 * air + 1.04 * slow + 0.28 * medium);
      curl += h * (7.5 + 1.58 * air + 1.17 * medium + 0.52 * flutter);
    }
  }
  function apply(amount: number, soften: number) {
    // The springs describe absolute deflections per station. Take their
    // relative rotations to avoid summing up the same bend six times.
    orientation.copy(chestRest);
    previous.identity();
    for (const { bone, bend, amount: weight, rest } of chain) {
      // The listening poses play a snippet of Welcome forward and backward.
      // Retain the gesture while softening the reversal of its baked breeze.
      if (soften > 1e-6) bone.quaternion.slerp(rest, soften);
      orientation.multiply(bone.quaternion);
      const k = amount * weight;
      correction.setFromAxisAngle(across, k * bend.x);
      correction.multiply(axisTurn.setFromAxisAngle(up, k * bend.y));
      correction.multiply(axisTurn.setFromAxisAngle(along, k * bend.z));
      delta.copy(orientation).invert().multiply(previous.invert()).multiply(correction).multiply(orientation);
      bone.quaternion.multiply(delta);
      previous.copy(correction);
    }
    // Blender's pairs use a negative spatial phase. Subtract the quadrature
    // component so crests travel out from the knot. Apply the same weights
    // to the body, return, trim and embroidery to keep them stitched together.
    const pressure = clamp(chain[4].velocity.length(), 0, 1);
    const swell = amount * (0.7 + 0.145 * cos(age * 1.52) + 0.14 * pressure);
    const ripple = amount * (0.55 + 0.091 * sin(age * 2.21) + 0.12 * pressure);
    for (const m of panels) {
      for (let j = 0; j < 4; j++) m[j] *= 1 - soften;
      m[0] += swell * sin(phase);
      m[1] -= swell * cos(phase);
      m[2] += ripple * sin(curl);
      m[3] -= ripple * cos(curl);
    }
    for (const [i, m] of folds.entries()) {
      m[0] += amount * (0.1 * sin(phase * 0.48 - 0.63 * i) + 0.16 * chain[i].velocity.x);
      m[1] += amount * 0.095 * chain[i + 1].velocity.y;
    }
  }
  function liftHem(amount: number) {
    // A smooth near-floor support, applied at the knot as one rigid correction.
    // It preserves registration, length and the lift of the rest of the cloth.
    knot.updateWorldMatrix(false, true);
    let y = Infinity;
    for (const i of markers) {
      hem.getVertexPosition(i, p).applyMatrix4(hem.matrixWorld);
      if (p.y < y) {
        y = p.y;
        radial.subVectors(p, position);
      }
    }
    if (y >= 0.155) return;
    radial.y = 0;
    const deficit = 0.155 - y;
    const lift = (deficit < 0.1 ? 5 * deficit * deficit : deficit - 0.05) * smootherstep(amount, 0, 0.22);
    axis.crossVectors(radial, up).normalize().applyQuaternion(correction.copy(chestPose).invert());
    knot.quaternion.premultiply(
      correction.setFromAxisAngle(axis, Math.min(0.26, lift / Math.max(radial.length(), 0.7))),
    );
  }
  function update({
    dt,
    action,
    wind = 1,
    paused = false,
    seek = false,
    compare = false,
    lowMotion = false,
    blendWeight = 1,
  }: {
    dt: number;
    action: string;
    wind?: number;
    blendWeight?: number;
    paused?: boolean;
    seek?: boolean;
    compare?: boolean;
    lowMotion?: boolean;
  }) {
    if (compare || lowMotion || seek || wind <= 0) {
      reset();
      return;
    }
    chest.getWorldQuaternion(chestPose);
    chestInverse.copy(chestRest).multiply(correction.copy(chestPose).invert());
    knot.getWorldPosition(position);
    if (!paused && dt > 0) integrate(Math.min(0.24, dt), action);
    else last.copy(position);
    if (!running) return;
    // The outgoing transition snapshot already includes its own deflection.
    const envelope = smootherstep(age, 0, 0.87) * blendWeight;
    const amount = clamp(wind, 0, 1.8) * gain * envelope;
    if (amount <= 0) return;
    apply(amount, Math.min(1, wind) * softening * envelope);
    liftHem(amount);
  }
  return { update, reset };
}
