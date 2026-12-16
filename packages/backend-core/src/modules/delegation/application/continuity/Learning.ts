import { v5 as uuid } from 'uuid';
import { done, effect, feedback, type Assignment, type Step } from '../../domain/Assignment.js';
import type { State } from './Contract.js';
import { manualLabel } from './Planning.js';
import type { RecordState } from './Repository.js';

export function successful(a: Assignment) {
  return (
    a.status === 'completed' && !a.feedback && !a.auditWarning && a.steps.length > 0 && a.steps.every(done)
  );
}

function pattern(s: Step) {
  if (s.kind === 'manual') return s.label.toLowerCase().replace(/\d+/g, '#').trim();
  return s.kind;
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
  if (a.auditWarning) return 'An outcome changed after completion. Recheck its source before proceeding.';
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

export function learn(samples: Assignment[], saved: Set<string>) {
  const lessons: State['lessons'] = [],
    suggestions: State['suggestions'] = [];
  const similar = new Map<string, Assignment[]>();
  for (const a of samples) {
    lessons.push({
      id: lessonId(a.id),
      assignmentId: a.id,
      createdAt: outcomeTime(a),
      title: (a.feedback ? feedback[a.feedback] : a.status) + ' · ' + a.objective,
      detail: advice(a),
    });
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
