import { v5 as uuid } from 'uuid';
import {
  done,
  effect,
  feedback,
  outcomeConcern,
  type Assignment,
  type Step,
} from '../../domain/Assignment.js';
import type { State } from './Contract.js';
import { manualLabel } from './Planning.js';
import type { RecordState } from './Repository.js';

export function successful(a: Assignment) {
  return (
    a.status === 'completed' && !a.feedback && !outcomeConcern(a) && a.steps.length > 0 && a.steps.every(done)
  );
}

function pattern(s: Step) {
  if (s.kind === 'manual') return s.label.toLowerCase().replace(/\d+/g, '#').trim();
  const shape = s.label
    .split(' ')
    .slice(1)
    .map((token) => {
      if (/^@\d+$/.test(token)) return token;
      if (token.includes('#@')) return token.slice(token.indexOf('#@'));
      return '_';
    });
  return [s.kind, shape];
}
function signature(a: Assignment) {
  return JSON.stringify(a.steps.map((s) => [s.kind, pattern(s), s.dependsOn]));
}

// Retain the shape, never the authority, mutable resource or a time from the previous run.
export function template(a: Assignment) {
  return a.steps.map((s, i) => {
    if (s.kind === 'manual' && !/\d|@|https?:|\//i.test(s.label)) return manualLabel(a, s).slice(0, 300);
    const action = effect(s) ? 'Review a new request for' : 'Choose a current target for';
    return action + ' ' + s.kind + ' (step ' + (i + 1) + ')';
  });
}
export function lessonId(id: string) {
  return uuid('gaia/outcome/' + id, uuid.URL);
}
export function eligible(a: Assignment, data: RecordState) {
  return (
    !!data.learnSince &&
    a.createdAt >= data.learnSince &&
    ['completed', 'failed', 'uncertain'].includes(a.status) &&
    !data.forgotten.includes(lessonId(a.id))
  );
}
export function outcomeTime(a: Assignment) {
  if (a.outcomeAt) return a.outcomeAt;
  const last = a.steps
    .flatMap((s) => (s.verifiedAt ? [s.verifiedAt] : []))
    .sort((a, b) => a.localeCompare(b))
    .at(-1);
  return a.status === 'completed' && last ? last : a.updatedAt;
}
function advice(a: Assignment) {
  if (a.feedback)
    return {
      wrong_result: 'Verify the result independently before using this pattern again.',
      bad_timing: 'Review the timing with the owner before scheduling similar work.',
      wrong_context: 'Confirm the destination before using this pattern.',
      already_resolved: 'Check whether the work is still needed first.',
    }[a.feedback];
  if (outcomeConcern(a)) return 'Recheck the latest evidence before using this outcome again.';
  if (!successful(a)) return 'Review the blocked step and reconcile any pending effects first.';
  const minutes = Math.max(1, Math.ceil((Date.parse(outcomeTime(a)) - Date.parse(a.createdAt)) / 60000));
  return (
    'Completed in about ' +
    minutes +
    ' min including waits. ' +
    a.steps.filter((s) => s.status === 'verified').length +
    ' verified, ' +
    a.steps.filter((s) => s.status === 'confirmed').length +
    ' confirmed by you.'
  );
}

const addedChecks = new Map<string, string>([
  ['npm', 'npm availability'],
  ['checks', 'CI'],
  ['ready', 'merge readiness'],
  ['dependency', 'dependency'],
  ['published', 'release publication'],
  ['provenance', 'package provenance'],
  ['asset', 'release asset'],
  ['lock', 'lockfile'],
]);

// Restrict suggestions to a single unambiguous additional read. Use the
// existing save-as flow so the previous routine and its approvals stay separate.
function improvement(source: Assignment, uses: Assignment[]) {
  if (uses.length < 2 || !successful(source) || !uses.every(successful)) return;
  const [first] = uses;
  if (first.steps.length !== source.steps.length + 1) return;
  if (
    uses.some(
      (a) =>
        signature(a) !== signature(first) ||
        a.continuation?.origin !== 'routine' ||
        a.continuation.id !== source.id ||
        a.continuation.revision !== source.revision,
    )
  )
    return;
  const original = signature(source);
  const positions = first.steps.flatMap((step, i) => {
    if (!addedChecks.has(step.kind) || step.dependsOn) return [];
    const steps = first.steps.filter((_, j) => i !== j);
    return signature({ ...first, steps }) === original ? [i] : [];
  });
  if (positions.length !== 1) return;
  const [index] = positions;
  if (!uses.every((a) => a.steps[index].status === 'verified' && a.steps[index].verifiedAt)) return;
  return { check: addedChecks.get(first.steps[index].kind), number: index + 1 };
}

function refinements(samples: Assignment[], saved: Set<string>, routines: RecordState['routines']) {
  const suggestions: State['suggestions'] = [];
  for (const r of routines) {
    if (!r.enabled || !r.version) continue;
    const source = samples.find((a) => a.id === r.source);
    if (!source) continue;
    const uses = samples.filter((a) => a.routine?.id === r.id && a.routine.version === r.version);
    if (uses.some((a) => saved.has(a.id))) continue;
    const extra = improvement(source, uses);
    if (extra)
      suggestions.push({
        title: ('Update · ' + r.title).slice(0, 200),
        assignmentId: uses[0].id,
        detail:
          'All ' +
          uses.length +
          ' observed runs of version ' +
          r.version +
          ' included an extra ' +
          extra.check +
          ' check at step ' +
          extra.number +
          '. Review the assignment. Saving makes a separate routine and preserves the original.',
      });
  }
  return suggestions;
}

export function learn(samples: Assignment[], saved: Set<string>, routines: RecordState['routines'] = []) {
  const lessons: State['lessons'] = [],
    suggestions = refinements(samples, saved, routines);
  const similar = new Map<string, Assignment[]>();
  for (const a of samples) {
    lessons.push({
      id: lessonId(a.id),
      assignmentId: a.id,
      createdAt: outcomeTime(a),
      title: (a.feedback ? feedback[a.feedback] : a.status) + ' · ' + a.objective,
      detail: advice(a),
    });
    if (a.routine) continue;
    const key = signature(a);
    const group = similar.get(key) ?? [];
    group.push(a);
    similar.set(key, group);
  }
  for (const group of similar.values()) {
    if (group.length < 2 || group.some((a) => !successful(a) || saved.has(a.id))) continue;
    const [first] = group;
    suggestions.push({
      title: first.objective.slice(0, 200),
      assignmentId: first.id,
      detail: group.length + ' separate completions with the same steps. Review and save as a routine.',
    });
  }
  return { lessons, suggestions };
}
