import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AnimationMixer, Raycaster, SkinnedMesh, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { expect, it } from 'vitest';
import { makeKeyboard } from './keyboard';

it('lands alternating fingertip pads on the actual laptop keys and clears them between presses', async () => {
  const bytes = readFileSync(resolve(process.cwd(), 'public/voice-companion/companion.glb'));
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const { scene, animations } = await loader.parseAsync(new Uint8Array(bytes).buffer, '');
  const mixer = new AnimationMixer(scene);
  mixer.clipAction(animations.find((clip) => clip.name === 'Typing')!).play();
  const keyboard = scene.getObjectByName('DeskMidnightenamel')!;
  const hand = scene.getObjectByName('BodyOnyxjointcasing') as SkinnedMesh;
  const solve = makeKeyboard(scene);

  // The rounded tips extend beyond the distal pivots. Measure rendered skin,
  // then cast onto the laptop to catch misses and strikes between keycaps.
  const tips = new Map<number, string>();
  const indices = hand.geometry.attributes.skinIndex;
  for (let i = 0; i < indices.count; i++) {
    const name = hand.skeleton.bones[indices.getX(i)].name;
    if (/^(Thumb|Index|Middle|Little)_02_/.test(name)) tips.set(i, name);
  }
  const vertex = new Vector3();
  const bottom = new Vector3();
  const ray = new Raycaster(new Vector3(), new Vector3(0, -1, 0));
  const presses: string[] = [];
  let touching = false;
  for (let frame = 0; frame < 120; frame++) {
    const time = frame / 30;
    mixer.setTime(time);
    solve(time);
    scene.updateMatrixWorld(true);
    bottom.y = Infinity;
    let finger = '';
    for (const [i, name] of tips) {
      hand.getVertexPosition(i, vertex).applyMatrix4(hand.matrixWorld);
      if (vertex.y < bottom.y) {
        bottom.copy(vertex);
        finger = name;
      }
    }
    const gap = bottom.y - 0.76224;
    expect(gap).toBeGreaterThan(-0.0001);
    if (gap < 0.0001) {
      ray.ray.origin.copy(bottom).y += 0.01;
      const [hit] = ray.intersectObject(keyboard, false);
      expect(hit?.distance).toBeCloseTo(0.01, 3);
      if (!touching) presses.push(finger);
    }
    touching = gap < 0.0001;
  }
  expect(presses).toEqual(Array(4).fill(['Index_02_R', 'Middle_02_L', 'Middle_02_R', 'Index_02_L']).flat());
});
