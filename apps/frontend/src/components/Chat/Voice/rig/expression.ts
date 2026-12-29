import type { Expression, Mood } from '../../../../utils/voice/companionDirection';

import { gazeTargets, outlines } from './visor';

// Relative morphs in the original GLB. Happy is the unmodified mesh. Missing
// weight always belongs to Happy. Keep every transition inside this simplex.
export const shapes = ['Neutral', 'Curious', 'Thinking', 'Surprised', 'Excited', 'Focused', 'Sleep', 'Blink', ...outlines, ...gazeTargets] as const;
type Shape = (typeof shapes)[number];
type Mix = Partial<Record<Shape, number>>;
const neutral: Mix = { Neutral: 1 };
const smiles: Mix = {};
const faces: Record<Expression, Mix> = {
  Neutral: neutral, Happy: smiles, Curious: { Curious: 1 }, Thinking: { Thinking: 1 },
  Surprised: { Surprised: 1 }, Excited: { Excited: 1 }, Focused: { Focused: 1 },
  Sleep: { Sleep: 1 },
  Soft: { Neutral: .68, Sleep: .32 },
  Grateful: { Blink: .31 },
  Pensive: { Thinking: .32, Sleep: .62, Neutral: .06 },
  Skeptical: { Curious: .68, Surprised: .32 },
  Wink: smiles,
  Concerned: { Concerned: 1 },
  Sad: { Sad: 1 },
  Determined: { Determined: 1 },
  Amazed: { Amazed: 1 },
  Adoring: { Adoring: 1 },
  Puzzled: { Puzzled: 1 },
  Deadpan: { Deadpan: 1 },
  Delighted: { Delighted: 1 },
  Bashful: { Bashful: 1 },
  Relieved: { Relieved: 1 },
  Playful: { Playful: 1 },
  Startled: { Startled: 1 },
  Scanning: { Scanning: 1 },
  Attentive: { Attentive: 1 },
  Hopeful: { Hopeful: 1 },
  Serious: { Serious: 1 },
  Assured: { Assured: 1 },
  Drowsy: { Drowsy: 1 },
  Spark: { Spark: 1 },
  Proud: { Proud: 1 },
  Fascinated: { Fascinated: 1 },
  Amused: { Amused: 1 },
  Sheepish: { Sheepish: 1 },
  Reassured: { Reassured: 1 },
  Sympathetic: { Sympathetic: 1 },
  PleasantSurprise: { PleasantSurprise: 1 },
  Anticipating: { Anticipating: 1 },
  Engaged: { Engaged: 1 },
  Uncertain: { Uncertain: 1 },
  Realization: { Realization: 1 },
  Apologetic: { Apologetic: 1 },
  SuppressedAmusement: { SuppressedAmusement: 1 },
  Disappointed: { Disappointed: 1 },
  Intrigued: { Intrigued: 1 },
  Hesitant: { Hesitant: 1 },
  KnowingSmile: { KnowingSmile: 1 },
  Admiration: { Admiration: 1 },
  CompassionateConcern: { CompassionateConcern: 1 },
};
const narrowed: Mix = { Thinking: .72, Blink: .28 };

// The resting expression outlives any single animation. Listening and speech
// vary it slightly without reverting to a generic face between sentences.
const palette: Record<Mood, { idle: Expression; attend: Expression; busy: Expression; speaking: Expression;
  pitch: number; lean: number; tilt: number; speech: string }> = {
  steady: { idle: 'Neutral', attend: 'Neutral', busy: 'Thinking', speaking: 'Neutral', pitch: 0, lean: 0, tilt: 0, speech: 'explain' },
  bright: { idle: 'Delighted', attend: 'Happy', busy: 'Soft', speaking: 'Happy', pitch: -4, lean: -2, tilt: 4, speech: 'explain' },
  warm: { idle: 'Grateful', attend: 'Soft', busy: 'Pensive', speaking: 'Grateful', pitch: 1, lean: 1, tilt: -4, speech: 'gentle' },
  tender: { idle: 'Soft', attend: 'Concerned', busy: 'Pensive', speaking: 'Soft', pitch: 4, lean: 3, tilt: 7, speech: 'rest' },
  curious: { idle: 'Curious', attend: 'Attentive', busy: 'Puzzled', speaking: 'Curious', pitch: -2, lean: 3, tilt: -4, speech: 'explain' },
  focused: { idle: 'Thinking', attend: 'Determined', busy: 'Focused', speaking: 'Focused', pitch: 3, lean: 2, tilt: 0, speech: 'gentle' },
  playful: { idle: 'Playful', attend: 'Playful', busy: 'Puzzled', speaking: 'Happy', pitch: -2, lean: 1, tilt: 8, speech: 'explain' },
  reflective: { idle: 'Pensive', attend: 'Soft', busy: 'Pensive', speaking: 'Soft', pitch: 5, lean: 1.4, tilt: -5, speech: 'gentle' },
  serene: { idle: 'Relieved', attend: 'Soft', busy: 'Pensive', speaking: 'Soft', pitch: 2, lean: -1, tilt: 2, speech: 'rest' },
  proud: { idle: 'Happy', attend: 'Grateful', busy: 'Thinking', speaking: 'Grateful', pitch: -5, lean: -2.5, tilt: -2, speech: 'gentle' },
  earnest: { idle: 'Determined', attend: 'Neutral', busy: 'Thinking', speaking: 'Determined', pitch: 1, lean: 3, tilt: 1, speech: 'gentle' },
  cautious: { idle: 'Concerned', attend: 'Concerned', busy: 'Pensive', speaking: 'Concerned', pitch: 2, lean: -.8, tilt: -5, speech: 'rest' },
  patient: { idle: 'Attentive', attend: 'Soft', busy: 'Thinking', speaking: 'Soft', pitch: 1, lean: .5, tilt: -2, speech: 'rest' },
  inspired: { idle: 'Hopeful', attend: 'Curious', busy: 'Thinking', speaking: 'Happy', pitch: -3, lean: 2, tilt: 3, speech: 'explain' },
  solemn: { idle: 'Serious', attend: 'Serious', busy: 'Pensive', speaking: 'Soft', pitch: 5, lean: 2, tilt: 0, speech: 'rest' },
  relieved: { idle: 'Reassured', attend: 'Soft', busy: 'Pensive', speaking: 'Reassured', pitch: 3, lean: -2, tilt: 3, speech: 'gentle' },
  fascinated: { idle: 'Fascinated', attend: 'Fascinated', busy: 'Curious', speaking: 'Hopeful', pitch: -4, lean: 3, tilt: 6, speech: 'explain' },
  amused: { idle: 'Amused', attend: 'Amused', busy: 'Soft', speaking: 'Playful', pitch: 2, lean: -2, tilt: -7, speech: 'gentle' },
  compassionate: { idle: 'Sympathetic', attend: 'Sympathetic', busy: 'Pensive', speaking: 'Soft', pitch: 3, lean: 2, tilt: -6, speech: 'rest' },
  anticipatory: { idle: 'Anticipating', attend: 'Curious', busy: 'Engaged', speaking: 'Hopeful', pitch: -3, lean: 1, tilt: 1, speech: 'gentle' },
  engaged: { idle: 'Engaged', attend: 'Engaged', busy: 'Thinking', speaking: 'Assured', pitch: 2, lean: 3, tilt: -1, speech: 'explain' },
  confident: { idle: 'Assured', attend: 'Neutral', busy: 'Thinking', speaking: 'Assured', pitch: -2, lean: -1.5, tilt: 0, speech: 'explain' },
  optimistic: { idle: 'PleasantSurprise', attend: 'Curious', busy: 'Intrigued', speaking: 'Hopeful', pitch: -3, lean: -1, tilt: -3, speech: 'explain' },
  protective: { idle: 'CompassionateConcern', attend: 'CompassionateConcern', busy: 'Serious', speaking: 'Determined', pitch: 2, lean: 3, tilt: -3, speech: 'rest' },
  reassuring: { idle: 'Soft', attend: 'Soft', busy: 'Pensive', speaking: 'Reassured', pitch: 2, lean: 1, tilt: 4, speech: 'gentle' },
  nostalgic: { idle: 'Hesitant', attend: 'Soft', busy: 'Pensive', speaking: 'Grateful', pitch: -2, lean: -1, tilt: 6, speech: 'rest' },
  motivated: { idle: 'Realization', attend: 'Engaged', busy: 'Determined', speaking: 'Assured', pitch: -2, lean: 3, tilt: 0, speech: 'explain' },
  contemplative: { idle: 'Intrigued', attend: 'Attentive', busy: 'Thinking', speaking: 'Pensive', pitch: 3, lean: 1, tilt: 5, speech: 'gentle' },
  affectionate: { idle: 'Admiration', attend: 'Grateful', busy: 'Soft', speaking: 'Grateful', pitch: 1, lean: 2, tilt: -7, speech: 'rest' },
  encouraging: { idle: 'Proud', attend: 'Engaged', busy: 'Soft', speaking: 'Hopeful', pitch: -1, lean: 2, tilt: -3, speech: 'gentle' },
  content: { idle: 'Reassured', attend: 'Soft', busy: 'Pensive', speaking: 'Reassured', pitch: 1, lean: -2, tilt: 3, speech: 'rest' },
};

export function restingPose(mood: Mood, phase: string, elapsed: number, awaitingCue = false, warm = false,
  attentiveFace?: Expression) {
  const pose = palette[mood];
  // A breath before thinking should not flash a smile from the previous turn.
  const reflecting = phase === 'busy' && elapsed > .42;
  if (phase === 'busy' && !reflecting && attentiveFace) return { ...pose, face: attentiveFace };
  // Retain the buoyant posture but let a long utterance have our full
  // attention. Don't flash a smile over a change of subject while the
  // next decision is in flight.
  if (mood === 'bright' && (phase === 'busy' || (phase === 'attend' && elapsed > 1.1)
    || (phase === 'speaking' && awaitingCue && elapsed < 1))) {
    return { ...pose, face: 'Soft' as const, speech: 'rest' };
  }
  // A celebratory word in a reply can brighten ordinary conversation.
  // Let an explicit mood (especially a sensitive one) outrank that hint.
  if (phase === 'speaking' && mood === 'steady' && warm) return { ...pose, face: 'Happy' as const };
  const positive = mood === 'amused' || mood === 'playful' || mood === 'proud' || mood === 'warm'
    || mood === 'affectionate' || mood === 'optimistic' || mood === 'content';
  const listening = elapsed > 1.15 && (positive || mood === 'tender') ? 'Soft' : pose.attend;
  const face = reflecting ? pose.busy : phase === 'attend' ? listening
    : phase === 'speaking' ? pose.speaking : pose.idle;
  return { ...pose, face };
}

function smooth(t: number) {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

const blinkTimes = [2.46, 6.87, 7.24, 11.18, 16.74];
function blink(age: number) {
  const cycle = age % 18.9;
  for (const at of blinkTimes) {
    const gap = cycle - at;
    if (gap > -.1 && gap < .14) return 1 - smooth(Math.abs(gap) / (gap < 0 ? .1 : .14));
  }
  return 0;
}

function needsBlink(face: Expression) {
  return face === 'Excited' || face === 'Amazed' || face === 'Adoring' || face === 'Spark';
}

// Distinct resting shapes without introducing a joke or a smile during a pause.
// Keep directed faces intact, including a smile deliberately chosen by the model.
const quietEyes: Partial<Record<Mood, Mix>> = {
  reassuring: { Neutral: .58, Reassured: .42 },
  content: { Reassured: .76, Neutral: .24 },
};

// Each eye maintains a separate blend. The blink overlays the current shape,
// so interrupting a closed eye never leaves the next pose half shut.
export function makeEye(dictionary: Record<string, number>, right: boolean) {
  const indices = shapes.map(key => dictionary[key]);
  if (!indices.every(Number.isInteger)) throw new Error('Incomplete GAIA eye rig');
  const current = shapes.map(key => neutral[key] ?? 0);
  const start = current.slice();
  let previous: Expression = 'Neutral', since = 0, crossing = false;
  let previousTarget = neutral;
  return (output: number[], face: Expression, age: number, gaze = 0, eyelid = blink(age), idleMood?: Mood) => {
    const idle = idleMood && face === palette[idleMood].idle ? quietEyes[idleMood] : undefined;
    const target = idle ?? (right && face === 'Skeptical' ? narrowed : faces[face]);
    if (face !== previous || target !== previousTarget) {
      previousTarget = target;
      since = age;
      crossing = needsBlink(previous) || needsBlink(face);
      previous = face;
      for (let i = 0; i < start.length; i++) start[i] = current[i];
    }
    const t = age - since;
    // A slight conjugate gaze on open eyes retains their silhouette.
    // Never stretch a wink, smile, closed eyelid or pictogram into a scan.
    const open = face === 'Neutral' || face === 'Curious' || face === 'Attentive' || face === 'Intrigued'
      || face === 'Startled' || face === 'Engaged' || face === 'Pensive' || face === 'Surprised';
    const shift = Math.min(1, Math.abs(gaze)) * (face === 'Scanning' ? 1 : open ? .4 : 0);
    const look = gaze > 0 ? 'ScanLeft' : 'ScanRight';
    // Hide the outline reversal and pictogram changes in a quick blink.
    const gentle = face === 'Soft' || face === 'Sympathetic' || face === 'Reassured' || face === 'Sad'
      || face === 'Relieved' || face === 'CompassionateConcern' || face === 'Apologetic' || face === 'Disappointed';
    const travel = face === 'Startled' || face === 'Realization' ? .14 : gentle ? .4 : .255;
    const mix = crossing ? smooth((t - .075) / .055) : smooth(t / travel);
    let close = face === 'Sleep' || face === 'Wink' || face === 'Relieved' || needsBlink(face) ? 0 : eyelid;
    if (crossing) close = Math.max(close, smooth(t / .075) * (1 - smooth((t - .13) / .135)));
    if (face === 'Wink' && right) close = Math.max(close, .96 * smooth((t - .31) / .14) * (1 - smooth((t - .93) / .2)));
    for (let i = 0; i < shapes.length; i++) {
      const weight = (target[shapes[i]] ?? 0) * (1 - shift) + (shapes[i] === look ? shift : 0);
      const value = start[i] + (weight - start[i]) * mix;
      current[i] = value;
      output[indices[i]] = (1 - close) * value + (shapes[i] === 'Blink' ? close : 0);
    }
  };
}
