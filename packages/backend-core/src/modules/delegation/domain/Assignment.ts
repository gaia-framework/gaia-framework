import { isRelease, type Operation } from './ReleaseOperation.js';

export interface Scope {
  projectId?: string;
  assistantId?: string;
  goalId?: string;
}
export type Permission = 'track' | 'prepare' | 'review' | 'selected' | 'release';
export type Status =
  | 'proposed'
  | 'monitoring'
  | 'waiting'
  | 'review'
  | 'paused'
  | 'running'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'expired'
  | 'uncertain';
export interface Step {
  label: string;
  kind:
    | Operation
    | 'checks'
    | 'patch'
    | 'ready'
    | 'merged'
    | 'sync'
    | 'published'
    | 'provenance'
    | 'dependency'
    | 'build'
    | 'asset'
    | 'lock'
    | 'draft-pr'
    | 'remind'
    | 'appointment'
    | 'workspace'
    | 'manual'
    | 'wait'
    | 'workflow'
    | 'pr'
    | 'artifact'
    | 'npm'
    | 'release'
    | 'consumer';
  status: 'pending' | 'verified' | 'confirmed' | 'running' | 'blocked' | 'failed';
  detail: string;
  verifiedAt?: string;
  patch?: string;
  dependsOn?: number[];
  version?: number;
  executionId?: string;
  authorizedAt?: string;
}
export const feedback = {
  wrong_result: 'Wrong result',
  already_resolved: 'Already resolved',
  bad_timing: 'Bad timing',
  wrong_context: 'Wrong context',
};
export interface Assignment extends Scope {
  id: string;
  objective: string;
  permission: Permission;
  status: Status;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
  nextCheckAt?: string;
  steps: Step[];
  events: { at: string; message: string }[];
  detail: string;
  result?: string;
  failures: number;
  changeLimit?: number;
  changeBlocked?: 'duplicate' | 'conflict';
  repositoryGrants?: string[];
  calendarGrants?: string[];
  auditWarning?: string;
  feedback?: keyof typeof feedback;
  auditEnabled?: boolean;
  acknowledgedAt?: string;
  audits?: { at: string; matched: number; changed: number; unknown: number }[];
  goalDigest?: string;
  policyRevision?: number;
  releaseGrant?: { policyRevision: number; fingerprint: string; at: string };
  reminderGrant?: { policyRevision: number; label: string; at: string };
  outcomeAt?: string;
  planningDecision?: {
    version: 1;
    at: string;
    evidence: string;
    revision: number;
    reason: string;
    steps?: string[];
    shadow: boolean;
    previousSteps: number;
    removed: number;
  };
  replanDepth?: number;
  routine?: { id: string; version: number };
  continuation?: { id: string; revision: number; origin: 'successor' | 'routine' };
  replaces?: { id: string; revision: number };
  requests: { id: string; key: string }[];
}
export const time = (ms: number) => new Date(ms).toISOString();
const terminalStatus = (status: Status) => ['completed', 'failed', 'expired', 'stopped'].includes(status);
export const terminal = (a: Assignment) => terminalStatus(a.status);
export const done = (s: Step) => s.status === 'verified' || s.status === 'confirmed';
export const effect = (s: Step) => isRelease(s.kind) || ['workflow', 'remind', 'draft-pr'].includes(s.kind);
export const changesUsed = (a: Assignment) => a.steps.filter((s) => effect(s) && s.authorizedAt).length;
export const changeLimit = (a: Assignment) => a.changeLimit ?? a.steps.filter(effect).length;
export const external = (s: Step) => !effect(s) && !['wait', 'manual'].includes(s.kind);
export const pending = (a: Assignment) => a.steps.find((s) => !done(s));
export function atChangeLimit(a: Assignment) {
  const step = pending(a);
  return !!step && effect(step) && !step.authorizedAt && changesUsed(a) >= changeLimit(a);
}
export function actions(a: Assignment): string[] {
  if (terminal(a)) {
    if (a.status !== 'completed' && a.status !== 'failed') return [];
    const options = a.feedback ? [] : Object.keys(feedback);
    if (a.status === 'completed') {
      if (a.nextCheckAt || a.auditWarning) options.unshift('stop');
      else if (
        a.steps.some((s) => external(s) || effect(s)) &&
        !a.steps.some((s) => s.kind === 'appointment') &&
        Date.parse(a.expiresAt) > Date.parse(a.updatedAt)
      )
        options.unshift('audit');
    }
    return options;
  }
  if (a.status === 'proposed')
    return [['selected', 'release'].includes(a.permission) ? 'authorize' : 'start', 'stop'];
  if (a.status === 'paused') return a.changeBlocked || atChangeLimit(a) ? ['stop'] : ['resume', 'stop'];
  if (a.status === 'uncertain' && !a.feedback) return ['check', 'stop', ...Object.keys(feedback)];
  if (
    a.status === 'running' &&
    a.steps.some((s) => isRelease(s.kind) && s.status === 'running' && !s.executionId)
  )
    return ['stop'];
  if (a.status === 'running' || a.status === 'uncertain') return ['check', 'stop'];
  const options = ['check', 'pause', 'stop'];
  if (a.status === 'review') options.unshift('approve', 'reject');
  if (a.status === 'waiting' && pending(a)?.kind === 'manual') options.unshift('confirm');
  return options;
}
export function transition(a: Assignment, now: number, status: Status, detail: string, due?: number) {
  if (status === 'uncertain' || status === 'paused' || terminalStatus(status)) {
    delete a.releaseGrant;
    delete a.reminderGrant;
  }
  if (status !== a.status && ['completed', 'failed', 'uncertain'].includes(status)) a.outcomeAt = time(now);
  if (a.status !== status || a.detail !== detail) {
    a.events.unshift({ at: time(now), message: detail });
    a.events.length = Math.min(a.events.length, 100);
  }
  a.status = status;
  a.detail = detail;
  a.nextCheckAt = terminal(a) ? undefined : time(Math.min(Date.parse(a.expiresAt), due ?? Infinity));
}
// Stopping follow-up clears its alert, but cannot erase the evidence.
export function outcomeConcern(a: Assignment) {
  const latest = a.audits?.[0];
  if (latest?.changed) return 'reversed';
  if (latest?.unknown || a.auditWarning) return 'uncertain';
  return undefined;
}

export function item(a: Assignment) {
  const { id, detail, updatedAt, revision, projectId, assistantId, status } = a;
  const nextCheckAt = ['monitoring', 'running', 'uncertain', 'completed'].includes(status)
    ? a.nextCheckAt
    : undefined;
  return {
    id,
    source: 'delegation',
    sourceId: id,
    title: a.objective,
    status,
    detail: a.auditWarning ?? detail,
    updatedAt,
    revision,
    actions: actions(a),
    needsYou:
      !!outcomeConcern(a) ||
      (status === 'paused' && (!!a.changeBlocked || atChangeLimit(a))) ||
      ['review', 'uncertain', 'proposed'].includes(status) ||
      (status === 'waiting' && pending(a)?.kind === 'manual'),
    projectId,
    assistantId,
    nextCheckAt,
    changeLimit: changeLimit(a),
    changesUsed: changesUsed(a),
    total: a.steps.length,
    done: a.steps.filter(done).length,
  };
}
export function view(a: Assignment) {
  const { objective, permission, expiresAt, steps, events, result, goalId, replaces } = a;
  const display = steps.map((s) =>
    s.dependsOn
      ? { ...s, label: 'after ' + (s.dependsOn.length ? s.dependsOn.join(',') : 'none') + ': ' + s.label }
      : s,
  );
  return { ...item(a), replaces, objective, permission, expiresAt, steps: display, events, result, goalId };
}
