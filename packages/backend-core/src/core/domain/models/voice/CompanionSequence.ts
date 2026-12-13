import { reservedMood, type Direction, type DirectionStep } from './CompanionDirection.js';

type Accent = [Direction['gesture'], Direction['face'], Direction['mood']];
interface Arc {
  description: string;
  lead?: Accent;
  bridge?: Accent;
  settle?: Accent;
}

// Luna chooses a short piece of choreography alongside the main pose. The
// renderer aligns the lead-in and recovery with playback, even on a slow link.
const arcs: Record<string, Arc> = {
  single: { description: 'One direct response. Prefer for routine instructions, explicit gestures or short exchanges.' },
  breakthrough: {
    description: 'A hard-won success after frustration. Notice the struggle, realize it worked, celebrate, settle with pride.',
    lead: ['leanIn', 'Concerned', 'engaged'],
    bridge: ['realization', 'Realization', 'optimistic'],
    settle: ['rest', 'Proud', 'content'],
  },
  relief: {
    description: 'A genuine worry resolves. A moment of concern softens into relief and calm.',
    lead: ['rest', 'CompassionateConcern', 'tender'],
    settle: ['rest', 'Reassured', 'content'],
  },
  discovery: {
    description: 'Follow an intriguing clue to an insight, then look back at the caller.',
    lead: ['rest', 'Intrigued', 'curious'],
    bridge: ['realization', 'Realization', 'inspired'],
    settle: ['rest', 'Engaged', 'engaged'],
  },
  repair: {
    description: 'Acknowledge a misunderstanding before revising the response and returning attention.',
    lead: ['apologeticDip', 'Apologetic', 'earnest'],
    settle: ['rest', 'Attentive', 'engaged'],
  },
  support: {
    description: 'Listen to a setback, acknowledge it, then offer unhurried support. No celebration.',
    lead: ['rest', 'Sympathetic', 'compassionate'],
    settle: ['rest', 'Soft', 'reassuring'],
  },
  anticipation: {
    description: 'A future outcome is still undecided. Show interest then encouragement.',
    lead: ['rest', 'Hesitant', 'contemplative'],
    settle: ['rest', 'Hopeful', 'optimistic'],
  },
  sharedJoke: {
    description: 'A harmless punchline lands, followed by a knowing smile. Only for clear shared humor.',
    lead: ['rest', 'SuppressedAmusement', 'amused'],
    settle: ['rest', 'KnowingSmile', 'affectionate'],
  },
  recognition: {
    description: 'Initial nerves give way to a warm reception or recognition. Share the joy of a successful outcome.',
    lead: ['rest', 'Hesitant', 'contemplative'],
    bridge: ['rest', 'Admiration', 'warm'],
    settle: ['rest', 'Proud', 'content'],
  },
  appreciation: {
    description: 'Pause to admire meaningful effort, then share a small moment of pride.',
    lead: ['rest', 'Admiration', 'warm'],
    settle: ['rest', 'Grateful', 'content'],
  },
};

export const sequences = Object.fromEntries(Object.entries(arcs).map(([key, value]) => [key, value.description]));

export function performSequence(main: Direction, name: string): Direction {
  const arc = arcs[name];
  if (!arc || name === 'single' || !main.style || !main.delivery || main.delivery === 'still') return main;
  if (reservedMood(main.mood) && !['relief', 'repair', 'support', 'anticipation'].includes(name)) return main;
  const quiet = main.style === 'calm' || main.delivery === 'light';
  const sequence: DirectionStep[] = [];
  for (const phase of ['lead', 'bridge', 'settle'] as const) {
    const accent = arc[phase];
    if (!accent || (quiet && phase === 'bridge')) continue;
    const [action, face, mood] = accent;
    const gesture = quiet || action === main.gesture ? 'rest' : action;
    if (gesture === 'rest' && face === main.face && mood === main.mood) continue;
    sequence.push({ phase, gesture, face, mood, style: main.style, delivery: gesture === 'rest' ? 'still' : 'light' });
  }
  return sequence.length ? { ...main, sequence } : main;
}
