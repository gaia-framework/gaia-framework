import type {
  VoiceCompanionActivity, VoiceCompanionStep, VoiceCompanionDelivery, VoiceCompanionDirectionRequest, VoiceCompanionFace, VoiceCompanionGesture,
  VoiceCompanionMood, VoiceCompanionPose, VoiceCompanionStyle,
} from '@gaia-framework/browser-sdk';

// The worker needs only the public labels. Keep model instructions on the server.
// Exhaustiveness against the SDK catches missing renderer support during the build.
function labels<T extends string>(...keys: T[]) {
  return Object.fromEntries(keys.map(key => [key, true])) as Record<T, true>;
}

export const gestures = labels(
  'rest', 'nod', 'comfort', 'consider', 'wonder', 'wave', 'jump', 'laugh', 'shrug', 'bow', 'dance', 'look',
  'shake', 'stretch', 'typing', 'workflow', 'reassure', 'welcome', 'listen', 'present', 'cheer', 'breathe',
  'salute', 'thanks', 'offer', 'point', 'ponder', 'shy', 'chuckle', 'flinch', 'steady', 'groove', 'peek',
  'farewell', 'count', 'compare', 'recall', 'devices', 'time', 'tiny', 'wide', 'pause', 'approve', 'invite',
  'highFive', 'trace', 'leanIn', 'acknowledge', 'lookUp', 'glance', 'shift', 'shoulderLift', 'bounce',
  'gather', 'straighten', 'softShake', 'release', 'underline',
  'realization', 'reconsider', 'apologeticDip', 'hesitantReach',
  'quietCelebration', 'doubleTake', 'listeningAdjustment', 'thoughtfulPacing',
  'friendlyBob', 'returnAttention', 'suppressedLaugh', 'encouragingPush',
) satisfies Record<VoiceCompanionGesture, true>;

export const faces = labels(
  'Neutral', 'Happy', 'Curious', 'Surprised', 'Excited', 'Thinking', 'Focused', 'Soft', 'Grateful', 'Pensive',
  'Skeptical', 'Sleep', 'Wink', 'Concerned', 'Sad', 'Determined', 'Amazed', 'Adoring', 'Puzzled', 'Deadpan',
  'Delighted', 'Bashful', 'Relieved', 'Playful', 'Startled', 'Scanning', 'Attentive', 'Hopeful', 'Serious',
  'Assured', 'Drowsy', 'Spark', 'Proud', 'Fascinated', 'Amused', 'Sheepish', 'Reassured', 'Sympathetic',
  'PleasantSurprise', 'Anticipating', 'Engaged', 'Uncertain',
  'Realization', 'Apologetic', 'SuppressedAmusement', 'Disappointed',
  'Intrigued', 'Hesitant', 'KnowingSmile', 'Admiration',
  'CompassionateConcern',
) satisfies Record<VoiceCompanionFace, true>;

export const moods = labels(
  'steady', 'warm', 'bright', 'tender', 'curious', 'focused', 'playful', 'reflective', 'serene', 'proud',
  'earnest', 'cautious', 'patient', 'inspired', 'solemn', 'confident', 'relieved', 'fascinated', 'amused',
  'compassionate', 'anticipatory', 'engaged',
  'optimistic', 'protective', 'reassuring', 'nostalgic',
  'motivated', 'contemplative', 'affectionate', 'encouraging',
  'content',
) satisfies Record<VoiceCompanionMood, true>;

export const deliveries = labels(
  'still', 'light', 'natural', 'emphatic',
) satisfies Record<VoiceCompanionDelivery, true>;

export const styles = labels(
  'calm', 'balanced', 'lively',
) satisfies Record<VoiceCompanionStyle, true>;

export type Mood = VoiceCompanionMood;
export type Expression = VoiceCompanionFace;
export type PoseChoice = VoiceCompanionPose;
export type Delivery = VoiceCompanionDelivery;
export type Style = VoiceCompanionStyle;
export type DirectionRequest = VoiceCompanionDirectionRequest;
export type Activity = VoiceCompanionActivity;
export type DirectionStep = VoiceCompanionStep;
export type StepPhase = DirectionStep['phase'];
export type Direction = NonNullable<DirectionRequest['previous']> & { sequence?: DirectionStep[] };
export type Line = DirectionRequest['lines'][number];
export type DecideMotion = (request: DirectionRequest, signal: AbortSignal) => Promise<unknown>;

function validPose(value: unknown): value is Direction {
  if (!value || typeof value !== 'object') return false;
  const { gesture, face, mood, delivery, style } = value as Partial<Direction>;
  return typeof gesture === 'string' && Object.hasOwn(gestures, gesture)
    && typeof face === 'string' && Object.hasOwn(faces, face)
    && typeof mood === 'string' && Object.hasOwn(moods, mood)
    && (delivery === undefined || (typeof delivery === 'string' && Object.hasOwn(deliveries, delivery)))
    && (style === undefined || (typeof style === 'string' && Object.hasOwn(styles, style)));
}

export function validDirection(value: unknown): value is Direction {
  if (!validPose(value)) return false;
  const steps = value.sequence;
  if (steps === undefined) return true;
  if (!Array.isArray(steps) || steps.length > 3) return false;
  let last = -1;
  for (const step of steps) {
    const position = ['lead', 'bridge', 'settle'].indexOf(step?.phase);
    if (position <= last || !validPose(step) || !step.delivery || step.style !== value.style || !step.style) return false;
    last = position;
  }
  return true;
}

export function copyPerformance(direction: Direction): Direction {
  const primary = copyDirection(direction);
  if (direction.sequence?.length) primary.sequence = direction.sequence.map(({ phase, gesture, face, mood, delivery, style }) =>
    ({ phase, gesture, face, mood, delivery, style }));
  return primary;
}

// Keep only approved labels on the way to the model and the render worker.
export function copyDirection({ gesture, face, mood, delivery, style }: Direction): Direction {
  return { gesture, face, mood, ...(delivery && { delivery }), ...(style && { style }) };
}

export function reservedMood(mood: Mood) {
  return mood === 'compassionate' || mood === 'tender' || mood === 'solemn' || mood === 'cautious' || mood === 'serene' || mood === 'patient'
    || mood === 'protective' || mood === 'reassuring' || mood === 'contemplative' || mood === 'content';
}

export function speechTone(mood?: Mood) {
  if (mood && reservedMood(mood)) return 'gentle';
  return mood && ['warm', 'playful', 'bright', 'proud', 'amused', 'relieved'].includes(mood) ? 'warm' : 'explain';
}
