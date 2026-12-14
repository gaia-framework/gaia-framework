// The model can only select named, authored movements. No text, rig data or
// model-produced code is forwarded to the renderer.
export const gestures = {
  rest: 'Quiet, ordinary conversation. Keep the hands at rest.',
  nod: 'Acknowledge or agree with a small double nod.',
  comfort: 'Lean closer with empathy. Difficult news, uncertainty or vulnerability.',
  consider: 'Ponder a single idea or open question without comparing alternatives.',
  wonder: 'Open palms in genuine surprise or fascination.',
  wave: 'Greet someone or say goodbye.',
  jump: 'Joyful leap only at the first announcement of a major personal triumph. Never for details added later.',
  laugh: 'Share an unmistakable joke. Never laugh at distress.',
  shrug: 'Playful uncertainty or a lighthearted dilemma.',
  bow: 'A gracious response to sincere praise or thanks.',
  dance: 'A short joyful dance for a playful musical moment.',
  look: 'Look around while exploring or searching.',
  shake: 'Gently shake the head to disagree.',
  stretch: 'Loosen up after a long effort or on a break.',
  typing: 'Mime programming or working at a keyboard.',
  workflow: 'Illustrate a plan with a small flow chart.',
  reassure: 'Slow empathetic nod and an open hand for someone who needs encouragement.',
  welcome: 'Open both arms to welcome a return or celebrate a warm reunion.',
  listen: 'Lean in with a questioning head tilt, inviting the person to continue.',
  present: 'Sweep one hand to the side when presenting a suggestion or explaining something.',
  cheer: 'A small proud fist pump for progress or encouragement. If invited to high five, use highFive instead.',
  breathe: 'Take one grounding breath, lift the shoulders and let them settle.',
  salute: 'A brisk, friendly acknowledgement of a request. No claim of completion.',
  thanks: 'Bring a hand to the chest in sincere appreciation.',
  offer: 'Open both cupped hands to offer an idea or a choice.',
  point: 'Point to one side to draw attention to a particular detail.',
  ponder: 'Bring a hand toward the chin for a difficult question.',
  shy: 'Dip the head and draw in the hands at a personal compliment.',
  chuckle: 'A quiet chuckle for affectionate teasing or dry wit. Never at distress.',
  flinch: 'Briefly pull back, palms up at an unexpected jolt. Avoid for real danger or grief.',
  steady: 'Settle both palms to slow down together when overwhelmed.',
  groove: 'Sway and move the forearms gently to a rhythm or a musical reference.',
  peek: 'Lean around for a playful peek during a guessing game or reveal.',
  farewell: 'A slower one-handed goodbye with a fond tilt of the head.',
  count: 'Count off three steps on the fingers when discussing a list of three.',
  compare: 'Balance two options in opposite palms when asked which is better or how two choices compare.',
  recall: 'Study a floating note when revisiting a shared detail. Never imply a memory was saved.',
  devices: 'Illustrate a conversation about computers and phones. Never imply a connection or action.',
  time: 'Glance at the wrist when discussing a time, deadline or how long something takes.',
  tiny: 'Pinch the air to illustrate a very small amount or a fine adjustment.',
  wide: 'Open the hands wide to illustrate a large size, distance or broad range.',
  pause: 'Hold up one open palm when the caller wants a moment or a pause.',
  approve: 'Thumbs up for a sound idea. Never imply authorization or completion of a task.',
  invite: 'Beckon gently when guiding the caller to a next step or inviting them to join in.',
  highFive: 'Return an offered high five. Choose this whenever the caller invites a high five, including after a win.',
  trace: 'Trace a rising trend with a fingertip when discussing progress over time.',
  leanIn: 'Lean forward with hands low to hear an important detail. No nod or implied agreement.',
  acknowledge: 'One small chin dip for a routine acknowledgment, without implying agreement.',
  lookUp: 'Look up thoughtfully while imagining a possibility or retrieving a detail.',
  glance: 'Take one sideways glance when discussing a screen or sidebar. Never imply access to it.',
  shift: 'Ease to one side and settle when changing topics or finishing a long explanation.',
  shoulderLift: 'A single shoulder lift for a minor caveat or owning a harmless mistake.',
  bounce: 'A small two-beat lift of the upper body for a happy prospect. Feet stay down.',
  gather: 'Draw both hands together to bring scattered ideas into a single plan.',
  straighten: 'Square the shoulders for a promising decision or a firm commitment.',
  softShake: 'One slow, shallow head shake to gently ease needless self-blame. Never dismiss distress.',
  release: 'Loosen both wrists and let the shoulders drop as worry passes.',
  underline: 'Trace a short horizontal line with one finger to emphasize a single point.',
  realization: 'A quick upward tilt and lifted fingertip for the instant something clicks.',
  reconsider: 'Start to explain, draw back and take a second look when revising a suggestion.',
  apologeticDip: 'A modest regretful dip for owning a mistake or misunderstanding.',
  hesitantReach: 'Begin to offer a hand, pausing slightly for an uncertain suggestion.',
  quietCelebration: 'A contained, close-to-body celebration for a small personal win.',
  doubleTake: 'Look away and back at a genuinely unexpected, harmless reveal.',
  listeningAdjustment: 'Resettle while following a long explanation without suggesting agreement.',
  thoughtfulPacing: 'A short measured thinking step while working through a difficult problem.',
  friendlyBob: 'A small friendly bob during a familiar, informal exchange.',
  returnAttention: 'Turn back toward the caller when resuming after work or a distraction.',
  suppressedLaugh: 'A tiny, restrained ripple of laughter at an obvious joke. Never at distress.',
  encouragingPush: 'A gentle forward gesture to encourage the caller taking a difficult next step.',
} as const;

export const faces = {
  Neutral: 'Attentive round eyes, especially for gentle or serious conversation.',
  Happy: 'Warm smiling eyes.',
  Curious: 'Interested questioning eyes.',
  Surprised: 'Wide astonished eyes.',
  Excited: 'Joyful squeezed eyes for a big celebration.',
  Thinking: 'Pensive eyes while reflecting or considering.',
  Focused: 'Concentrated eyes for a task.',
  Soft: 'Gentle open eyes for reassurance and quiet care.',
  Grateful: 'A soft-eyed smile conveying gratitude or quiet pride.',
  Pensive: 'A reflective, softened gaze for a bittersweet moment.',
  Skeptical: 'One narrowed eye for a playful doubt or puzzling contradiction.',
  Sleep: 'Resting arcs for a bedtime farewell or a deliberate peaceful pause.',
  Wink: 'One brief wink for a shared joke. Only when clearly playful.',
  Concerned: 'Brows raised toward the middle for gentle concern.',
  Sad: 'Drooping arcs for shared sadness or disappointment.',
  Determined: 'Firm, narrowed gaze for resolve without anger.',
  Amazed: 'Star eyes for an extraordinary discovery or playful delight. Use rarely.',
  Adoring: 'Heart eyes for a particularly cute pet or cherished thing. Avoid directing at the caller.',
  Puzzled: 'Two gently knitted eyes for a detail that does not quite make sense.',
  Deadpan: 'Two horizontal lines for unmistakable dry humor, never distress.',
  Delighted: 'Broad upward arcs for sheer delight.',
  Bashful: 'Eyes turned down and inward on receiving a compliment.',
  Relieved: 'Eyes lightly closed in a slow exhale when tension lifts.',
  Playful: 'Upturned eyes for light banter and mischief.',
  Startled: 'Small abrupt eyes in a moment of comic surprise.',
  Scanning: 'Look from one side to the other while comparing two options or searching.',
  Attentive: 'Still, tall eyes for patient listening or an invitation to continue.',
  Hopeful: 'Lifted eyes for anticipation or the promise of a new idea.',
  Serious: 'Level, lowered eyes for grave or sensitive news without an exaggerated frown.',
  Assured: 'Calm, confident gaze when confirming something well understood.',
  Drowsy: 'Heavy eyelids when winding down for bed. Avoid during an ordinary pause.',
  Spark: 'Brief diamond-shaped lights for a sudden insight or breakthrough. Use rarely.',
  Proud: 'High, level smiling eyes for quiet satisfaction after effort.',
  Fascinated: 'Large, lifted oval eyes for sustained interest in a discovery.',
  Amused: 'A low, curved squint at a wry observation. Avoid during distress.',
  Sheepish: 'Small tucked crescents on admitting a harmless mix-up.',
  Reassured: 'Relaxed lower lids for a resolution or a worry put to rest.',
  Sympathetic: 'Soft inward lift for understanding, without exaggerating sadness.',
  PleasantSurprise: 'Wide smiling eyes for an unexpected kindness or small win.',
  Anticipating: 'Narrow upright eyes looking up expectantly before a reveal.',
  Engaged: 'Full rounded squares for following a detailed explanation.',
  Uncertain: 'Small, downturned eyes while acknowledging uncertainty or ambiguity.',
  Realization: 'Eyes briefly brighten and open as an idea clicks into place.',
  Apologetic: 'An inward, downcast gaze when taking responsibility for a mistake.',
  SuppressedAmusement: 'Nearly closed smiling eyes for a joke that barely escapes.',
  Disappointed: 'Falling lids for a setback. Never express disapproval of the caller.',
  Intrigued: 'A lifted, intent gaze for a surprising clue.',
  Hesitant: 'Small wavering eyes for a tentative idea.',
  KnowingSmile: 'Low smiling arcs for a shared joke or familiar reference.',
  Admiration: 'Bright, still eyes appreciating effort or craft in quiet admiration.',
  CompassionateConcern: 'A soft, worried gaze for someone in distress.',
} as const;

// This slower layer stays between turns. Momentary gestures and expressions
// can end without losing the emotional thread of a call.
export const moods = {
  steady: 'Even, composed presence for ordinary conversation.',
  warm: 'Quietly positive, supportive and friendly.',
  bright: 'Buoyant, playful and joyful, for shared good news.',
  tender: 'Gentle, unhurried support during grief, worry or vulnerability.',
  curious: 'Interested in exploring an open question together.',
  focused: 'Calm concentration on a practical problem or task.',
  playful: 'Mischievous and light during friendly banter or games.',
  reflective: 'Introspective while revisiting a memory or thinking through feelings.',
  serene: 'Slow and peaceful for rest, winding down or calm reflection.',
  proud: 'Quietly pleased with sustained progress after the initial celebration.',
  earnest: 'Grounded, supportive resolve for a commitment or challenge.',
  cautious: 'Attentive and restrained around uncertainty, worry or delicate news.',
  patient: 'Unhurried attention when the caller needs space, time, or another try.',
  inspired: 'Eager, inventive energy during brainstorming, discovery or creative work.',
  solemn: 'Still, serious presence for loss or weighty news. No cheerful accents.',
  confident: 'Composed assurance when explaining a familiar subject or confirming a clear plan.',
  relieved: 'Let tension dissipate after a concern has genuinely been resolved.',
  fascinated: 'Sustained wonder while hearing about an unusual discovery or passion.',
  amused: 'Understated shared humor across lighthearted turns. Never at hardship.',
  compassionate: 'Quiet solidarity with someone feeling isolated, discouraged or self-critical.',
  anticipatory: 'Attentive excitement before a positive event or reveal.',
  engaged: 'Sustained attention on a complex explanation from the caller.',
  optimistic: 'Cautious optimism about uncertain progress or recovery.',
  protective: 'Quiet protective care when looking out for someone. Respect their agency.',
  reassuring: 'Steady reassurance when the caller needs confidence.',
  nostalgic: 'Warm nostalgia while revisiting a meaningful past experience.',
  motivated: 'Purposeful energy when getting started on a goal.',
  contemplative: 'Slow, contemplative attention to an intricate question.',
  affectionate: 'Affectionately playful warmth in familiar, light banter.',
  encouraging: 'Encourage the next step while respecting the caller’s pace.',
  content: 'Quietly content after a satisfying resolution.',
} as const;

export type Mood = keyof typeof moods;
export type Expression = keyof typeof faces;
export type PoseChoice = { gesture: keyof typeof gestures; face: Expression };
// Delivery is per reply. The caller's preferred manner lasts until opt-out
// or the end of the call, independently of changes in the subject or mood.
export const deliveries = {
  still: 'Stay with the caller. Rest the hands, let the eyes carry a pause, an acknowledgement or quiet support.',
  light: 'A small response such as a nod or a listening tilt. No performance for a routine follow-up.',
  natural: 'One purposeful illustration or reaction when movement adds meaning.',
  emphatic: 'One clear peak for a milestone, invitation to play or delightful surprise. Use rarely.',
} as const;
export const styles = {
  calm: 'The caller explicitly asks for calmer, subtler or fewer gestures.',
  balanced: 'The caller explicitly asks to return to normal expressiveness.',
  lively: 'The caller explicitly asks for a more animated or playful manner.',
} as const;
export type Delivery = keyof typeof deliveries;
export type Style = keyof typeof styles;
export type Activity = 'working' | 'researching' | 'tool' | 'approval' | 'completed' | 'failed' | 'cancelled';
export type StepPhase = 'lead' | 'bridge' | 'settle';
export type DirectionStep = PoseChoice & { mood: Mood; delivery: Delivery; style: Style; phase: StepPhase };
export type Direction = PoseChoice & { sequence?: DirectionStep[]; mood: Mood; delivery?: Delivery; style?: Style };
export type Line = { speaker: 'user' | 'assistant'; text: string };
export type DirectionRequest = {
  surface?: 'chat';
  /** Captured by the Run service only. Never accepted from a client or sent to a model. */
  runScope?: { readonly projectId: string | null; readonly fresh: boolean };
  activity?: Activity;
  personalize?: boolean;
  lines: Line[];
  previous?: Direction;
  recent?: PoseChoice[];
  style?: Style;
};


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

// Reconcile the model's independent choices before returning one playable cue.
export function performDirection(input: Direction, previous?: Direction): Direction {
  const result = copyDirection(input);
  const style = input.style ?? previous?.style;
  if (style) result.style = style;
  if (!input.delivery) return result;
  const delicate = reservedMood(result.mood);
  const small = ['rest', 'listen', 'nod', 'pause', 'comfort', 'steady', 'reassure', 'breathe', 'farewell', 'leanIn', 'acknowledge', 'shift', 'lookUp', 'softShake', 'glance', 'straighten', 'release', 'shoulderLift',
    'apologeticDip', 'hesitantReach', 'listeningAdjustment', 'returnAttention', 'friendlyBob', 'reconsider', 'realization',
    'encouragingPush', 'quietCelebration'];
  const big = ['jump', 'dance', 'laugh', 'cheer', 'groove', 'highFive', 'flinch', 'bounce', 'suppressedLaugh', 'doubleTake', 'thoughtfulPacing'];
  const flashy = ['Spark', 'Amazed', 'Adoring', 'Wink', 'Startled', 'Excited'];
  if (result.delivery === 'emphatic' && (style === 'calm' || delicate || previous?.delivery === 'emphatic')) {
    // Keep an invitation playable after a celebration without two emphatic peaks.
    result.delivery = result.gesture === 'highFive' && style !== 'calm' && !delicate ? 'natural' : 'light';
  }
  if (delicate && (big.includes(result.gesture) || flashy.includes(result.face))) result.delivery = 'still';
  if (result.delivery === 'still' || (result.delivery === 'light' && !small.includes(result.gesture))
    || (style === 'calm' && big.includes(result.gesture))) result.gesture = 'rest';
  if (delicate && [...flashy, 'Happy', 'Playful', 'Delighted', 'Proud', 'PleasantSurprise', 'Amused', 'Sheepish', 'Anticipating', 'SuppressedAmusement', 'KnowingSmile'].includes(result.face)) result.face = 'Soft';
  if ((style === 'calm' || result.delivery === 'still' || result.delivery === 'light') && flashy.includes(result.face)) {
    result.face = 'Attentive';
  }
  if (result.gesture === 'rest' && (result.face === 'Scanning'
    || ((result.face === 'Sleep' || result.face === 'Drowsy') && result.mood !== 'serene'))) {
    result.face = 'Soft';
  }
  return result;
}
