import type { WorkShift } from '../reliability/WorkSchedule.js';
import {
  day,
  sameDestination,
  type Scope,
  type Preferences,
  type Category,
  type Candidate,
} from '../Insight.js';

export interface Milestone {
  minutes?: number;
  label: string;
  done: boolean;
}
export type GoalState = 'active' | 'paused' | 'completed';
export const relationTypes = [
  'relatesTo',
  'dependsOn',
  'blocks',
  'supports',
  'verifies',
  'supersedes',
  'fulfills',
] as const;
export type LinkRelation = (typeof relationTypes)[number];

// Legacy choices apply to a record. A specific assertion belongs to the reviewed evidence only.
export function currentLink(choice: LinkChoice | undefined, digest?: string) {
  return !!choice && !choice.excluded && (!choice.sourceDigest || choice.sourceDigest === digest);
}

export interface LinkChoice {
  relation?: LinkRelation;
  sourceDigest?: string;
  fingerprint: string;
  source: string;
  kind: Category;
  excluded: boolean;
  at: number;
}
export interface MilestoneChange {
  at: number;
  event: 'created' | 'updated' | 'completed' | 'paused' | 'resumed';
  done: number;
}
export interface Observation {
  at: number;
  fingerprint: string;
  version: string;
  finding?: string;
  window?: number;
  event: 'tracked' | 'findings' | 'changed' | 'earlier' | 'later' | 'blocked' | 'recovered';
}
export interface Goal extends Scope {
  targetAt?: string;
  observations?: Observation[];
  links?: LinkChoice[];
  changes?: MilestoneChange[];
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
export type Tuning = Scope & { kind: Category; raise: boolean };
export interface Continuity extends Choices {
  mailBriefings?: import('../MailBriefing.js').BriefingRecord[];
  mailFollowUps?: import('../MailFollowUp.js').FollowRecord[];
  workSchedule?: WorkShift[];
  spokenBriefings?: boolean;
  briefingLength?: 'brief' | 'detailed';
  investigationLimit?: number;
  contextual?: (Scope & { kind: Category })[];
  briefingTopics?: (Scope & { kind: Category })[];
  tuning?: Tuning[];
  dismissed?: string[];
  goals: Goal[];
  // Do not revive short-lived feedback from before a reset.
  rankingSince?: number;
}
export interface Signal extends Scope {
  id: string;
  kind: Category;
  source: string;
  reason:
    | 'outcome_fewer'
    | 'behavior_snoozed'
    | 'behavior_resolved_early'
    | 'behavior_dismissed'
    | 'behavior_investigated'
    | `outcome_${import('../reliability/Policy.js').Outcome}`
    | 'fewer'
    | 'inaccurate'
    | 'wrong_timing'
    | 'resolve';
  at: number;
  expires: number;
  ranked: boolean;
  journal: boolean;
  reviewedAt?: number;
}
export interface ContinuityUpdate {
  mailChanged?: boolean;
  next: Continuity;
  reset?: Scope & { id?: string };
  expectedItem?: Scope & { id: string; revision: number; digest: string };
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
    spokenBriefings: !!c.spokenBriefings && p.voice,
    tuning:
      p.reliability?.learnOutcomes && p.personalize
        ? c.tuning?.filter((t) => accessible(p, t) && p.categories.includes(t.kind))
        : undefined,
    briefingTopics:
      p.personalize && p.briefingTime && (p.reliability?.learnOutcomes || p.reliability?.learnBehavior)
        ? c.briefingTopics?.filter((t) => accessible(p, t) && p.categories.includes(t.kind))
        : undefined,
    dismissed:
      (p.reliability?.learnOutcomes || p.reliability?.learnBehavior) && p.personalize
        ? c.dismissed
        : undefined,
    contextual:
      p.personalize && p.reliability?.learnOutcomes && p.briefingTime
        ? c.contextual?.filter((t) => accessible(p, t) && p.categories.includes(t.kind))
        : undefined,
    goals: c.goals
      .filter((g) => accessible(p, g))
      .map((g) => {
        if (!g.links) return g;
        return {
          ...g,
          links: g.links.filter((v) => p.sources.includes(v.source) && p.categories.includes(v.kind)),
        };
      }),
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
export function prefersBriefing(c: Continuity | undefined, item: Candidate) {
  const applies = (t: Scope & { kind: Category }) => sameDestination(t, item) && t.kind === item.kind;
  if (c?.contextual?.some(applies)) return !activeRelease(c, item);
  return !!c?.briefingTopics?.some(applies);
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
export function activeRelease(c: Continuity | undefined, s: Scope) {
  return currentGoals(c, s).some(
    (g) => g.state === 'active' && g.steps.some((step) => /^(release|npm) /.test(step.label)),
  );
}
export function matchesGoal(goal: Goal, c: Candidate) {
  if (goal.state !== 'active' || !sameDestination(goal, c) || c.historical) return false;
  if (c.key.startsWith('goal:')) return c.key === 'goal:' + goal.id || c.key === 'goal:plan:' + goal.id;
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const content = c.summary + ' ' + (c.evidence[0]?.excerpt ?? '');
  const negative = /\b(?:not|never|unrelated|excluding|except|without)\b|n['’]t\b/i;
  if (negative.test(content)) return false;
  const source = new Set(words(content));
  return [goal.title, ...goal.steps.filter((s) => !s.done).map((s) => s.label)].some((label) => {
    if (negative.test(label)) return false;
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
