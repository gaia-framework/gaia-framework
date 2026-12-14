import {
  day,
  sameDestination,
  type Scope,
  type Preferences,
  type Category,
  type Candidate,
} from '../Insight.js';

export interface Milestone {
  label: string;
  done: boolean;
}
export type GoalState = 'active' | 'paused' | 'completed';
export interface Goal extends Scope {
  id: string;
  title: string;
  state: GoalState;
  steps: Milestone[];
  changedAt: number;
}
export interface Choices {
  rememberFeedback: boolean;
  smartCatchUp: boolean;
  backgroundInvestigations: boolean;
  reviewBehavior: boolean;
}
export interface Continuity extends Choices {
  goals: Goal[];
  // Do not revive short-lived feedback from before a reset.
  rankingSince?: number;
}
export interface Signal extends Scope {
  id: string;
  kind: Category;
  source: string;
  reason: 'fewer' | 'inaccurate' | 'wrong_timing' | 'resolve';
  at: number;
  expires: number;
  ranked: boolean;
  journal: boolean;
  reviewedAt?: number;
}
export interface ContinuityUpdate {
  next: Continuity;
  reset?: Scope & { id?: string };
}
export const emptyContinuity = (): Continuity => ({
  rememberFeedback: false,
  smartCatchUp: false,
  backgroundInvestigations: false,
  reviewBehavior: false,
  goals: [],
});
export function accessible(p: Preferences, s: Scope) {
  return (
    (!s.projectId || p.sources.includes('project:' + s.projectId)) &&
    (!s.assistantId || p.sources.includes('assistant:' + s.assistantId))
  );
}
export function retained(c: Continuity, p: Preferences): Continuity {
  if (!p.enabled) return emptyContinuity();
  return {
    ...c,
    goals: c.goals.filter((g) => accessible(p, g)),
    rememberFeedback: c.rememberFeedback && p.personalize,
    backgroundInvestigations: c.backgroundInvestigations && p.investigate,
    reviewBehavior:
      c.reviewBehavior &&
      !!p.reflectOnFeedback &&
      p.personalize &&
      p.sources.includes('identity') &&
      p.sources.includes('learned'),
  };
}
export function weight(signal: Signal, c: Candidate, now: number) {
  if (
    !signal.ranked ||
    signal.kind !== c.kind ||
    !sameDestination(signal, c) ||
    c.evidence[0]?.source !== signal.source ||
    signal.at > now ||
    signal.expires <= now ||
    signal.reason === 'resolve'
  )
    return 0;
  const tau = signal.reason === 'wrong_timing' ? day / 2 : 7 * day;
  return Math.exp(-(now - signal.at) / tau);
}
export function currentGoals(c: Continuity | undefined, s: Scope) {
  return c?.goals.filter((g) => sameDestination(g, s)) ?? [];
}
export function matchesGoal(goal: Goal, c: Candidate) {
  if (goal.state !== 'active' || !sameDestination(goal, c) || c.historical) return false;
  if (c.key.startsWith('goal:')) return c.key === 'goal:' + goal.id;
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const source = new Set(words(c.summary + ' ' + c.evidence[0]?.excerpt));
  return [goal.title, ...goal.steps.filter((s) => !s.done).map((s) => s.label)].some((label) => {
    const terms = [...new Set(words(label).filter((w) => w.length >= 3 && !stop.has(w)))];
    return terms.length >= 2 && terms.every((t) => source.has(t));
  });
}
const stop = new Set([
  'the',
  'and',
  'will',
  'for',
  'from',
  'with',
  'this',
  'that',
  'have',
  'you',
  'your',
  'our',
  'into',
  'are',
  'not',
  'was',
  'today',
  'tomorrow',
]);
