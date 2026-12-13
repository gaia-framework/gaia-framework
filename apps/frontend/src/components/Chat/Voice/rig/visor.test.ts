import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Box2, Mesh, Vector2, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { expect, it } from 'vitest';
import { faces, moods, type Expression, type Mood } from '../../../../utils/voice/companionDirection';
import { makeEye, restingPose } from './expression';
import { addEyeShapes } from './visor';

function measure(eye: Mesh) {
  const right = /right/i.test(eye.name);
  addEyeShapes(eye, right);
  // Take out the original head roll and lens foreshortening. Measure the
  // actual morphed vertices in bind space before any animated head tilt.
  const [cx, cy, scale] = right ? [-.1371, 2.9653, 1] : [.5908, 3.0699, .1498 / .1739];
  return (face: Expression, gaze = 0) => {
    const render = makeEye(eye.morphTargetDictionary!, right);
    render(eye.morphTargetInfluences!, face, 0, gaze);
    render(eye.morphTargetInfluences!, face, .66, gaze);
    const bounds = new Box2(), p = new Vector3(), xy = new Vector2();
    for (let i = 0; i < eye.geometry.attributes.position.count; i++) {
      Mesh.prototype.getVertexPosition.call(eye, i, p);
      const x = p.x - cx;
      bounds.expandByPoint(xy.set(x / scale, p.y - cy - .14 * x));
    }
    const { x, y } = bounds.getCenter(xy);
    const { x: width, y: height } = bounds.getSize(xy);
    return { x, y, width, height };
  };
}

it('gives every expression a distinct silhouette and keeps both eyes balanced at rest and during Compare', async () => {
  const bytes = readFileSync(resolve(process.cwd(), 'public/voice-companion/companion.glb'));
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const { scene } = await loader.parseAsync(new Uint8Array(bytes).buffer, '');
  const eyes: Mesh[] = [];
  scene.traverse(node => {
    if (node instanceof Mesh && node.morphTargetDictionary?.Blink !== undefined) eyes.push(node);
  });
  expect(eyes).toHaveLength(2);
  const [first, second] = eyes.map(measure);
  const silhouettes = new Map<Expression, number[]>();
  for (const face of Object.keys(faces) as Expression[]) {
    const signature = [...Object.values(first(face)), ...Object.values(second(face))];
    for (const [other, previous] of silhouettes) {
      const difference = Math.max(...signature.map((x, i) => Math.abs(x - previous[i])));
      expect(difference, face + ' vs ' + other).toBeGreaterThan(.01);
    }
    silhouettes.set(face, signature);
  }

  const baselines = (Object.keys(moods) as Mood[]).map(mood => restingPose(mood, 'idle', 3).face);
  for (const face of new Set<Expression>([...baselines, 'Puzzled', 'Scanning'])) {
    const a = first(face), b = second(face);
    for (const axis of ['width', 'height', 'y'] as const) {
      expect(Math.abs(a[axis] - b[axis]), face + ' ' + axis).toBeLessThan(.006);
    }
  }
  for (const gaze of [-1, 0, 1]) {
    for (const eye of [first, second]) {
      expect(eye('Scanning', gaze).x).toBeCloseTo(-.066 * gaze, 2);
    }
  }
});
