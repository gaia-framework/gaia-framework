import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../../../shared/types/errorTypes.js';
import type { Assignment, Step } from '../../domain/Assignment.js';
import type { Draft, Destination } from './Contract.js';
import type { RecordState } from './Repository.js';
import { patchTarget } from '../../domain/PatchTarget.js';
import { draft } from './Planning.js';
import { conflict } from './Objectives.js';
import { successful, template } from './Learning.js';

export type Routine = RecordState['routines'][number];
export type Snapshot = Pick<Routine, 'title' | 'enabled' | 'parameters'> & { version: number };
type Field = NonNullable<Routine['parameters']>[number];
type Values = Record<string, string>;

// Fields are positional slots in known commands. No expression language or
// substitution in opaque labels, URLs, credentials, patches or manual text.
const fields: Partial<Record<Step['kind'], string[]>> = {
  dependency: ['repository', 'commit', 'path', 'package'],
  pr: ['pull'],
  release: ['repository', 'tag'],
  npm: ['package'],
  consumer: ['repository', 'package'],
  lock: ['repository', 'package'],
  checks: ['pull', 'commit', 'check'],
  ready: ['pull', 'commit', 'commit'],
  merged: ['pull', 'commit', 'branch', 'commit'],
  sync: ['repository', 'commit', 'branch'],
  published: ['repository', 'tag', 'commit'],
  provenance: ['repository', 'package', 'channel', 'commit'],
  asset: ['repository', 'tag', 'file'],
  build: ['repository', 'commit', 'check'],
  remind: ['date', 'message'],
  workflow: ['workflow'],
  workspace: ['workspace'],
  wait: ['date'],
  branch: ['repository', 'commit', 'branch'],
  merge: ['pull', 'commit', 'branch', 'commit'],
  tag: ['repository', 'tag', 'commit'],
  'draft-release': ['repository', 'tag', 'commit'],
  publish: ['repository', 'number', 'tag', 'commit'],
  dispatch: ['repository', 'number', 'tag', 'commit'],
  'draft-pr': ['repository', 'branch', 'branch'],
};
const slug = '[A-Za-z0-9_.-]+';
const repository = slug + '/' + slug;
const formats: Record<string, RegExp> = {
  repository: new RegExp('^' + repository + '$'),
  pull: new RegExp('^' + repository + '#[1-9][0-9]{0,8}$'),
  package: /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+@\d+\.\d+\.\d+(?:-[\w.-]+)?$/,
  path: /^(?:\.|[\w.-]+(?:\/[\w.-]+)*)$/,
  branch: /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/,
  tag: /^[\w.-]+$/,
  channel: /^[a-z][a-z0-9._-]*$/,
  message: /^[^\r\n\u2028\u2029]+$/,
  commit: /^[0-9a-f]{40}$/,
  number: /^[1-9]\d{0,14}$/,
  file: /^[\w.-]+$/,
  check: /^[\w.-]+$/,
};
const labels: Record<string, string> = {
  pull: 'Pull request (owner/repo#number)',
  repository: 'Repository (owner/repo)',
  commit: 'Commit SHA',
  package: 'Package and version',
  message: 'Reminder text',
  date: 'Date and time (ISO with offset)',
  workflow: 'Workflow ID',
  workspace: 'Workspace run ID',
  number: 'Resource ID',
};

function validate(params: Field[], values: Values) {
  for (const [key, value] of Object.entries(values)) {
    const p = params.find((f) => f.key === key);
    if (!p) conflict();
    if (!value) continue;
    const ok =
      p.kind === 'date'
        ? z.iso.datetime({ offset: true }).safeParse(value).success
        : ['workflow', 'workspace'].includes(p.kind)
          ? z.uuid().safeParse(value).success
          : formats[p.kind]?.test(value);
    if (!ok || (p.kind !== 'message' && value.includes('..')))
      throw new AppError(400, 'Check ' + p.label + '. Use one exact value.', { code: 'invalid_routine_input' });
  }
}

function slots(s: Step) {
  if (s.kind === 'patch') {
    const target = patchTarget(s.label);
    if (!target) return;
    return ['repository', 'commit', 'path', ...target.coordinates.map(() => 'package')];
  }
  return fields[s.kind];
}

function argumentsFor(s: Step) {
  if (s.kind === 'remind') {
    const [, date, ...message] = s.label.split(' ');
    return ['remind', date, message.join(' ')];
  }
  if (s.kind === 'patch') {
    const target = patchTarget(s.label);
    if (target) return ['patch', target.repo, target.head, target.workspace, ...target.coordinates];
  }
  return s.label.split(' ');
}

function fieldLabel(step: Step, kind: string, position: number) {
  if (step.kind === 'draft-pr' && kind === 'branch')
    return position === 1 ? 'Source branch' : 'Target branch';
  return labels[kind] ?? kind;
}

function shape(source: Assignment) {
  const parameters: Field[] = [];
  const keys = new Map<string, string>();
  const lines = source.steps.map((s, i) => {
    const kinds = slots(s);
    const [op, ...tokens] = argumentsFor(s);
    const prefix = s.dependsOn ? 'after ' + (s.dependsOn.join(',') || 'none') + ': ' : '';
    if (s.kind === 'manual') return { prefix, op: template(source)[i], parts: [] };
    if (!kinds || s.kind !== op || tokens.length !== kinds.length || tokens.some((t) => t.startsWith('$')))
      return;
    const parts = tokens.map((t, j) => {
      const kind = kinds[j];
      if ((kind === 'commit' || kind === 'number') && /^@([1-9]|1[0-6])$/.test(t)) return { ref: t };
      const pull = kind === 'pull' && t.includes('#@');
      const parameterKind = pull ? 'repository' : kind;
      const identity = parameterKind + ' ' + (pull ? t.split('#')[0] : t);
      let key = keys.get(identity);
      if (!key) {
        key = 'p' + (parameters.length + 1);
        keys.set(identity, key);
        parameters.push({
          key,
          kind: parameterKind,
          label:
            'Step ' +
            (i + 1) +
            ' · ' +
            fieldLabel(s, parameterKind, j) +
            (j > 1 && kind === 'commit' ? ' (target)' : ''),
        });
      }
      return { key, suffix: pull ? '#' + t.split('#')[1] : '' };
    });
    return { prefix, op, parts };
  });
  return { parameters: lines.every(Boolean) ? parameters : [], lines };
}
export function createRoutine(source: Assignment, title: string, id: string): Routine {
  return {
    id,
    source: source.id,
    title,
    uses: 0,
    steps: template(source),
    version: 1,
    enabled: true,
    parameters: shape(source).parameters,
    history: [],
  };
}

// Do not silently rebind saved defaults if a newer parser changes the slots.
function assertSlots(saved: Snapshot['parameters'], current: Field[]) {
  if (!saved) return;
  if (
    saved.length !== current.length ||
    saved.some((p, i) => p.key !== current[i].key || p.kind !== current[i].kind)
  )
    conflict();
}

export function revise(
  r: Routine,
  source: Assignment,
  version: number,
  title: string,
  enabled: boolean,
  values: Values,
) {
  if ((r.version ?? 1) !== version || !successful(source)) conflict();
  const { parameters } = shape(source);
  assertSlots(r.parameters, parameters);
  validate(parameters, values);
  r.history = [{ version, title: r.title }, ...(r.history ?? [])].slice(0, 20);
  r.version = version + 1;
  r.enabled = enabled;
  r.title = title;
  r.parameters = parameters.map((f) => ({ ...f, value: values[f.key] || undefined }));
}

export function defaults(r: Pick<Routine, 'parameters'>) {
  return Object.fromEntries((r.parameters ?? []).map((f) => [f.key, f.value ?? '']));
}

// Detect stale or transcribed source inputs. This digest identifies a preview,
// never an authorization. The server still rebuilds and validates every step.
export function routineDigest(owner: string, scope: Destination, routineId: string, plan: Draft) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        owner,
        scope.projectId,
        scope.assistantId,
        routineId,
        plan.sourceId,
        plan.revision,
        plan.title,
        plan.permission,
        plan.changeLimit,
        plan.steps,
      ]),
    )
    .digest('hex');
}

export function resolveRoutine(r: Routine, source: Assignment, inputs?: Values) {
  if (!successful(source) || r.enabled === false) conflict();
  const { parameters, lines } = shape(source);
  assertSlots(r.parameters, parameters);
  const values = { ...defaults(r), ...inputs };
  validate(parameters, values);
  // A partial binding is a checklist, never a partially executable plan.
  const missing = parameters.filter((p) => !values[p.key]);
  const complete = !!inputs && !!r.version && !!parameters.length && !missing.length && lines.every(Boolean);
  const steps = complete
    ? lines.map((line) => {
        if (!line) conflict();
        return (
          line.prefix +
          [line.op, ...line.parts.map((p) => (p.key ? values[p.key] + p.suffix : p.ref))].join(' ')
        );
      })
    : r.steps;
  const plan = draft(r.title, steps, false);
  plan.sourceId = source.id;
  plan.revision = source.revision;
  plan.explanation.push(
    complete
      ? 'Review the resolved targets. Previous approvals do not transfer.'
      : 'Review manually. Replace prompts with current targets before review. No dates, grants or effects are inherited.',
  );
  if (missing.length) plan.explanation.push('Missing: ' + missing.map((p) => p.label).join(', '));
  return plan;
}
