import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { surfaces, optics } from './studio';
import { holograms } from './holograms';
import { cueTime, gazeAt, makeGestures, sampler, type Acting } from './gesture';
import { makeScarf } from './scarf';
import type { Frame } from './mountRig';
import { moves, resolveCue, type Motion } from './library';
import { Conversation } from './conversation';
import { makeKeyboard } from './keyboard';
import { addEyeShapes } from './visor';
import { makeEye, restingPose } from './expression';
import type { Mood } from '../../../../utils/voice/companionDirection';

export async function openScene(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  model: ArrayBuffer,
  thread: ArrayBuffer,
  url: string,
  report: (state: Record<string, unknown>) => void,
) {
  const asset = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(model, url);

  const root = asset.scene;
  const renderer = new T.WebGLRenderer({ canvas, alpha: true, premultipliedAlpha: true });
  const scene = new T.Scene();
  const cam = new T.OrthographicCamera(-2, 2, 2, -2, 0.15, 38);
  scene.add(root);
  const { voice, embroidery, reveal } = surfaces(root, thread);
  const post = optics(renderer),
    holo = holograms(scene, root);
  const props: T.Object3D[] = [],
    eyes: T.Mesh[] = [],
    bones: T.Bone[] = [],
    flex: T.Mesh[] = [];
  root.traverse((o) => {
    if (o.userData.prop) props.push(o);
    if (o instanceof T.Mesh && o.morphTargetDictionary?.Blink !== undefined) eyes.push(o);
    else if (o instanceof T.Mesh && o.morphTargetInfluences) flex.push(o);
    if (o instanceof T.Bone) bones.push(o);
  });
  const animateEyes = eyes.map(eye => {
    const right = /right/i.test(eye.name);
    addEyeShapes(eye, right);
    return makeEye(eye.morphTargetDictionary!, right);
  });
  // The laptop uses a separate reveal shader. Queue it with the body while
  // the poster is visible, before draw() hides the desk for the idle pose.
  await renderer.compileAsync(scene, cam);
  const head = root.getObjectByName('Head')!, chest = root.getObjectByName('Chest')!;
  // A stable helmet anchor for close inspection in the motion studio.
  const visor = head.worldToLocal(new T.Vector3(.06, 3.02, .5));
  const target = new T.Vector3();
  const typeKeys = makeKeyboard(root);
  const scarf = makeScarf(root),
    gesture = makeGestures(root, asset.animations);
  function pose() {
    return {
      bones: bones.map((o) => [o.position.clone(), o.quaternion.clone()] as const),
      flex: flex.map((o) => o.morphTargetInfluences!.slice()),
    };
  }
  const neutral = pose();
  // Evaluate animation tracks at an exact time, even while paused. Explicit
  // sampling also lets a face override coexist with the clip's body motion.
  const clips = new Map(
    asset.animations.map((c) => [
      c.name,
      c.tracks.map((t) => {
        const [node, field] = t.name.split('.');
        const obj = root.getObjectByName(node)!;
        const sample = sampler(t);
        // Eye morphs are resolved independently of clip time.
        if (field === 'morphTargetInfluences' && eyes.includes(obj as T.Mesh)) return () => {};
        if (field === 'morphTargetInfluences' && obj instanceof T.Mesh)
          return (time: number) => {
            const target = obj.morphTargetInfluences!;
            const w = sample.evaluate(time);
            for (let j = 0; j < w.length; j++) target[j] = w[j];
          };
        if (field !== 'position' && field !== 'quaternion' && field !== 'scale') throw new Error('Invalid track');
        return (time: number) => obj[field].fromArray(sample.evaluate(time));
      }),
    ]),
  );
  function reset() {
    bones.forEach((b, i) => {
      b.position.copy(neutral.bones[i][0]);
      b.quaternion.copy(neutral.bones[i][1]);
    });
  }
  function blend(prev: ReturnType<typeof pose>, amount: number) {
    bones.forEach((b, i) => {
      b.position.lerp(prev.bones[i][0], amount);
      b.quaternion.slerp(prev.bones[i][1], amount);
    });
    flex.forEach((o, i) =>
      o.morphTargetInfluences!.forEach((v, j, a) => (a[j] = v + (prev.flex[i][j] - v) * amount)),
    );
  }
  const act: Acting = { age: 0, s: 0, stage: 'idle', move: '', variant: 0, beats: [], clauses: [] };
  let action: Motion = 'Idle',
    cue: ReturnType<typeof resolveCue> | undefined;
  let previous = neutral,
    elapsed = 1,
    time = 0,
    span = 5.23,
    x = -0.213,
    desk = 0;
  let interrupt = 0, resetId = 0, transition = .34;
  let mood: Mood = 'steady';
  let pitch = 0, lean = 0, tilt = 0;
  let phase = 'idle';
  let awaitingCue = false, listening = 0;
  function change(next: Motion, reaction?: ReturnType<typeof resolveCue>) {
    transition = cue && !reaction && elapsed < cue.duration ? .49 : .34;
    previous = pose();
    elapsed = time = act.s = 0;
    act.beats.length = act.clauses.length = 0;
    act.variant++;
    action = next;
    cue = reaction;
  }
  const clock = new Conversation();
  let size = 0;
  function draw(frame: Frame) {
    const { dt, generation, moodReset = 0, edge, inspection, conversation } = frame;
    if (edge !== size) {
      size = edge;
      renderer.setSize(edge, edge, false);
      post.resize(edge, edge, false);
    }
    act.age += dt;
    elapsed += dt;
    if (interrupt !== generation || resetId !== moodReset) {
      clock.interrupt(resetId !== moodReset);
      interrupt = generation;
      listening = 0;
      awaitingCue = false;
      change(frame.sound.phase === 'attend' ? 'Listen' : 'Idle');
      phase = frame.sound.phase;
    }
    if (resetId !== moodReset) {
      resetId = moodReset;
      mood = 'steady';
      awaitingCue = false;
    }
    const timed = clock.advance(frame);
    const reaction = conversation ? timed : frame.reaction;
    const sound = conversation ? { ...frame.sound, phase: clock.phase } : frame.sound;
    // A short pause inside an utterance can alternate attend and busy.
    // Resume with the same attentive gaze when the speaker takes a breath.
    listening = sound.phase === 'attend' || sound.phase === 'busy' ? listening + dt : 0;
    if (sound.phase === 'attend' || (sound.phase === 'busy' && !cue)) awaitingCue = true;
    if (reaction) {
      awaitingCue = false;
      mood = reaction.mood;
      const next = resolveCue(reaction);
      change(next.action, next);
      if (conversation) {
        // Sequence identity belongs to the cue, not the number of silent
        // frames or phase changes while the caller was speaking.
        if (clock.cueId !== undefined) act.variant = clock.cueId;
        if (clock.intro) transition = .23;
      }
    }
    const active = sound.phase === 'attend' ? 'Listen' : 'Idle';
    if (
      cue &&
      (elapsed >= cue.duration || (!reaction && sound.phase === 'attend' && phase !== 'attend' && (conversation || elapsed > 0.55)))
    )
      change(active);
    if (!cue && (active !== action || phase !== sound.phase)) change(active);
    phase = sound.phase;
    const [clip, offset, duration] = moves[action];
    time = (time + dt) % duration;
    const ph = (time * Math.PI * 2) / duration;
    const sampleTime =
      action === 'Idle' || action === 'Listen'
        ? 0.18 * (1 - Math.cos(ph))
        : offset + time;
    reset();
    for (const sample of clips.get(clip)!) sample(sampleTime);
    const speaking = phase === 'speaking';
    const baseline = restingPose(mood, phase, phase === 'attend' ? listening : elapsed, awaitingCue,
      sound.tone === 'warm', conversation ? clock.attentiveFace : undefined);
    const gentle = speaking && sound.tone === 'gentle';
    act.mood = !cue || cue.move === 'rest' ? mood : undefined;
    act.stage = cue && !speaking && !(conversation && cue.move === 'rest') ? 'reaction' : phase;
    act.move = cue ? cue.move : gentle ? 'gentle' : baseline.speech;
    act.s = conversation && action === 'Idle' && cue && cue.move !== 'rest'
      ? cueTime(elapsed, cue.duration, act.variant, clock.intro) : elapsed;
    clock.shape(act, dt, frame.sound, mood, cue?.move);
    gesture(action, time, ph, act);
    voice.value = T.MathUtils.damp(voice.value, sound.level, 14, dt);
    // Bias only the upper body. Give authored actions and props priority.
    const amount = (action === 'Idle' || action === 'Listen') ? (cue ? .25 : 1) : 0;
    const radians = Math.PI / 180 * amount;
    pitch = T.MathUtils.damp(pitch, baseline.pitch * radians, 5, dt);
    lean = T.MathUtils.damp(lean, baseline.lean * radians, 5, dt);
    tilt = T.MathUtils.damp(tilt, baseline.tilt * radians, 5, dt);
    head.rotateX(pitch).rotateY(tilt);
    chest.rotateX(lean);
    const typing = action === 'Typing';
    // Bring the laptop up ahead of the lean. On release, give the torso
    // time to straighten, including the longer blend after an interruption.
    desk = T.MathUtils.clamp(desk + (typing ? dt / .24 : -dt / .68), 0, 1);
    reveal.value = 1.8 * T.MathUtils.smoothstep(desk, 0, 1);
    if (typing) typeKeys(time);
    // A completed chat can relax a held listening face. Active gestures
    // keep their authored expression until the body returns to rest.
    const resting = inspection?.hold && cue?.move === 'rest';
    const face = conversation ? clock.expression(resting ? undefined : cue?.face, inspection?.hold ?? baseline.face)
      : cue?.face ?? inspection?.hold ?? baseline.face;
    const blendWeight = T.MathUtils.smootherstep(elapsed, 0, transition);
    if (blendWeight < 1) blend(previous, 1 - blendWeight);
    const gaze = gazeAt(act.move, act.s, act.variant);
    const eyelid = conversation ? clock.blink() : undefined;
    const idleMood = phase === 'idle' && !cue && !inspection?.hold ? mood : undefined;
    animateEyes.forEach((animate, i) => animate(eyes[i].morphTargetInfluences!, face, act.age, gaze, eyelid, idleMood));
    scarf.update({ dt, action, wind: 0.78, blendWeight });
    holo.update(action, time);
    for (const obj of props) obj.visible = desk > 0;
    span = T.MathUtils.damp(span, typing ? 5.57 : 5.23, 10, dt);
    const panel = action === 'Memory' || action === 'Devices';
    const focus = panel ? -0.39 : action === 'Workflow' ? 0.32 : typing ? 0.15 : 0;
    x = T.MathUtils.damp(x, -0.213 + focus, 14, dt);
    const y = 0.382 * span + 0.02;
    if (inspection?.portrait) head.localToWorld(target.copy(visor));
    else target.set(x, y, 0);
    const frameSize = inspection?.portrait ? 3.18 : span;
    cam.position.copy(target);
    cam.position.y += 1.2;
    cam.position.z += 12.95;
    cam.lookAt(target);
    cam.top = cam.right = frameSize / 2;
    cam.bottom = cam.left = -frameSize / 2;
    cam.updateProjectionMatrix();
    post.draw(scene, cam);
    report({
      phase, face, mood, reaction: cue?.name || 'rest',
      delivery: clock.delivery, manner: clock.style, behavior: clock.behavior,
    });
  }
  return {
    draw,
    dispose() {
      post.dispose();
      holo.dispose();
      embroidery.dispose();
      root.traverse((o) => {
        if (o instanceof T.SkinnedMesh) o.skeleton.dispose();
        if (o instanceof T.Mesh) {
          o.geometry.dispose();
          for (const m of [o.material].flat()) m.dispose();
        }
      });
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
