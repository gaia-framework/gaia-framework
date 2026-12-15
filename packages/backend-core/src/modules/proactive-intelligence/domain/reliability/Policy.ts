import { type Candidate, type Category, type Preferences, type Scope } from '../Insight.js';

export const levels = ['informational', 'normal', 'important', 'urgent', 'critical'] as const;
export type Priority = (typeof levels)[number];
export interface Policy {
  priorities: string[];
  reserve: number;
  bypassCooldown: boolean;
  allowBusy: boolean;
  criticalQuiet: boolean;
  criticalCategories: Category[];
  criticalSources: string[];
  alertProjects: string[];
  autoReminders: boolean;
  leadMinutes: number;
  retryMinutes: number;
  retryLimit: number;
  planning: boolean;
  effortMinutes: number;
  travelMinutes: number;
  discoverDependencies: boolean;
  learnOutcomes: boolean;
  learnBehavior?: boolean;
  predictiveAlerts?: boolean;
}

export function defaultPolicy(): Policy {
  return {
    priorities: [],
    reserve: 0,
    bypassCooldown: false,
    allowBusy: false,
    criticalQuiet: false,
    criticalCategories: [],
    criticalSources: [],
    alertProjects: [],
    autoReminders: false,
    leadMinutes: 15,
    retryMinutes: 0,
    retryLimit: 0,
    planning: false,
    effortMinutes: 30,
    travelMinutes: 0,
    discoverDependencies: false,
    learnOutcomes: false,
    learnBehavior: false,
    predictiveAlerts: false,
  };
}
export const outcomes = [
  'useful',
  'bad_timing',
  'prefer_push',
  'prefer_voice',
  'accurate',
  'incorrect',
  'already_done',
  'missed',
] as const;
export type Outcome = (typeof outcomes)[number];
export interface AlertEvent {
  stage: string;
  at: string;
  detail: string;
}
export interface Alert {
  acknowledged?: boolean;
  protected?: boolean;
  attempts?: number;
  notificationId?: string;
  deliveredAt?: number;
  receivedAt?: number;
  events?: AlertEvent[];
  task?: {
    id: string;
    dueAt: string;
    stage: 'pending' | 'scheduled' | 'uncertain' | 'cancelled';
    at: number;
  };
  deadline?: string;
  urgentAlerted?: boolean;
}
export const projectAllowed = (p: Preferences, s: Scope) =>
  !s.assistantId &&
  (!s.projectId ||
    (!!p.reliability?.alertProjects.includes(s.projectId) && p.sources.includes('project:' + s.projectId)));
export const timed = (c: Candidate) =>
  c.kind === 'commitment' && !!c.confirmedDueAt && !c.historical && c.classification !== 'suggestion';
export function priority(p: Preferences, c: Candidate, state?: Alert): Priority {
  if (c.historical || c.classification === 'suggestion') return 'informational';
  const r = p.reliability;
  const selected =
    r?.criticalCategories.includes(c.kind) || r?.criticalSources.includes(c.evidence[0]?.source);
  if (state?.protected || selected) return 'critical';
  if (c.urgent) return 'urgent';
  if (timed(c) || c.kind === 'failure' || c.kind === 'conflict') return 'important';
  return 'normal';
}
export const pressing = (level: Priority) => level === 'urgent' || level === 'critical';
export const levelOrder = (level: Priority) => levels.indexOf(level);

export function restrictPolicy(policy: Policy, p: Preferences): Policy {
  const scoped = (id: string) => p.sources.includes(id);
  return {
    ...policy,
    priorities: [...new Set(policy.priorities)],
    reserve: Math.min(policy.reserve, p.dailyLimit),
    criticalCategories: policy.criticalCategories.filter((k) => p.categories.includes(k)),
    criticalSources: policy.criticalSources.filter(
      (id) => scoped(id) && !id.startsWith('assistant:') && !id.startsWith('project:'),
    ),
    alertProjects: policy.alertProjects.filter((id) => scoped('project:' + id)),
    learnOutcomes: policy.learnOutcomes && p.personalize,
    learnBehavior: !!policy.learnBehavior && p.personalize,
    predictiveAlerts: !!policy.predictiveAlerts && policy.planning,
    autoReminders:
      policy.autoReminders && p.categories.includes('commitment') && scoped('learned') && scoped('activity'),
    discoverDependencies:
      policy.discoverDependencies &&
      p.investigate &&
      p.categories.includes('dependency') &&
      p.sources.some((s) => s.startsWith('github:')),
  };
}
