import { randomUUID } from 'node:crypto';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { tracker } from '../../../proactive-intelligence/domain/continuity/Tracking.js';
import { resolvedLabel } from '../../domain/ReleaseBindings.js';
import { isRelease } from '../../domain/ReleaseOperation.js';
import { effect, done, outcomeConcern, type Assignment, type Step } from '../../domain/Assignment.js';
import type { Draft, State } from './Contract.js';

const clean = (s: string) => s.replace(/^after (?:none|[\d,]+): /, '');
const limited = (s: string) => s.trim().slice(0, 300);
const singleLine = (text: string) => text.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();

// A proposal without steps stores the free-text objective as its only manual step.
// It never went through the step parser. Keep it out of the command grammar on reuse.
export function manualLabel(a: Assignment, step: Step) {
  if (a.steps.length !== 1 || step.label !== a.objective) return step.label;
  const text = singleLine(step.label);
  return text.startsWith('Confirm: ') ? text : 'Confirm: ' + text;
}

const isWrite = (line: string) => {
  const verb = clean(line).split(' ')[0].toLowerCase();
  return isRelease(verb) || ['draft-pr', 'workflow', 'remind'].includes(verb);
};
export function permission(lines: string[]): Draft['permission'] {
  if (lines.some(isWrite)) return 'review';
  return lines.some((s) => clean(s).startsWith('patch ')) ? 'prepare' : 'track';
}

// Infer only exact read targets. Preserve explicit sequencing and never
// convert an ambiguous request into an operation on a remote service.
function outline(objective: string) {
  const lines = objective
    .split(/(?:\r?\n|;|\sthen\s)/i)
    .map((s) => s.trim())
    .filter(Boolean);
  const checks = Array.from(
    objective.matchAll(/(?:^|\s)([\w-]+\/[\w.-]+#[1-9]\d*)\b/g),
    (m) => 'pr ' + m[1],
  ).filter((s) => tracker(s));
  if (lines.length > 1)
    return lines.map((line, i) => {
      if (!tracker(line)) return limited('Confirm: ' + line);
      return i > 0 && /\sthen\s/i.test(objective) ? 'after ' + i + ': ' + line : line;
    });
  if (tracker(objective)) return [objective];
  if (checks.length) return [...new Set(checks), limited('Confirm the outcome: ' + objective)];
  const subject = objective.slice(0, 240);
  if (/\b(release|publish|ship)\b/i.test(objective))
    return [
      'Confirm the version and source revision for ' + subject,
      'Check approvals, required tests and dependent builds',
      'Verify publication and downstream compatibility for ' + subject,
    ];
  if (/\b(meeting|appointment|call)\b/i.test(objective))
    return [
      'Confirm the current time and participants for ' + subject,
      'Review the agenda and outstanding decisions',
      'Record the outcome and confirm any follow-up work',
    ];
  return [
    'Identify prerequisites and acceptance criteria for ' + subject,
    limited('Confirm: ' + objective),
    'Check the result against the agreed criteria',
  ];
}
function parallel(lines: string[]) {
  if (
    !lines.every((s) => tracker(s)?.kind === 'pr') &&
    !lines.slice(0, -1).every((s) => tracker(s)?.kind === 'pr')
  )
    return lines;
  return lines.map((s, i) => (i > 0 && tracker(s)?.kind === 'pr' ? 'after none: ' + s : s));
}
// Releases of a producer can precede checks for a different consumer.
// Warn only when a prerequisite of the same target has been misplaced.
function lateCheck(steps: string[]) {
  const released = new Set<string>();
  for (const step of steps) {
    const [op, ref] = clean(step).toLowerCase().split(/\s+/);
    if (!ref) continue;
    const repo = ref.split('#')[0];
    if (op === 'publish') released.add(repo);
    else if (['dependency', 'lock', 'checks', 'ready'].includes(op) && released.has(repo)) return true;
  }
  return false;
}

export function previewSummary(plan: Draft) {
  const [op, repo] = clean(plan.steps[0]).split(' ');
  const first =
    op === 'publish' && /^[\w.-]+\/[\w.-]+$/.test(repo) ? ' First publication target: ' + repo + '.' : '';
  return (
    'Preview only. ' +
    plan.steps.length +
    (plan.steps.length === 1 ? ' step, ' : ' total steps, ') +
    plan.changeLimit +
    (plan.changeLimit === 1 ? ' potential change.' : ' potential changes.') +
    first +
    ' Nothing has started.'
  );
}

export function draft(title: string, steps?: string[], independent = true): Draft {
  const raw = steps ?? outline(title);
  if (new Set(raw).size !== raw.length) throw new AppError(400, 'Choose distinct steps.');
  if (!raw.length || raw.length > 16 || raw.some((x) => !x.trim() || x.length > 300))
    throw new AppError(400, 'Choose up to 16 steps of 300 characters each.');
  const lines = independent ? parallel(raw) : raw;
  const explanation = [
    'Review each step. Plain text waits for your confirmation. New permissions require a separate decision.',
  ];
  if (lines.some((s) => s.startsWith('after none:')))
    explanation.push(
      'Independent checks can progress together. Use “after 1:” on a later check to wait for step one.',
    );
  if (lateCheck(lines))
    explanation.push(
      'A prerequisite follows publication. Move prerequisite checks before publishing to prevent a premature release.',
    );
  if (!steps)
    explanation.push('This is a suggested outline. Replace manual steps with exact checks where possible.');
  return {
    id: randomUUID(),
    title: singleLine(title).slice(0, 200),
    steps: lines,
    permission: permission(lines),
    changeLimit: lines.filter(isWrite).length,
    explanation,
    preserved: [],
    removed: [],
  };
}

function previousCheck(a: Assignment, s: Step) {
  if (s.kind === 'manual') return manualLabel(a, s);
  // A verified producer can supply immutable pins to a new read. Its grant
  // and execution ID remain attached to the original operation.
  if (!effect(s) && s.kind !== 'patch') {
    try {
      return resolvedLabel(a.steps, s);
    } catch {
      return s.label;
    }
  }
  return s.label;
}

export function successor(a: Assignment): Draft {
  if (!['completed', 'failed', 'expired', 'stopped', 'paused'].includes(a.status))
    throw new AppError(409, 'Pause the assignment or reconcile the outstanding action first.');
  const preserved: string[] = [],
    removed: string[] = [],
    steps: string[] = [];
  const parents = new Set(a.steps.flatMap((s) => s.dependsOn ?? []));
  const numbers = new Map<number, number>();
  for (const [i, s] of a.steps.entries()) {
    if (s.authorizedAt && !done(s))
      throw new AppError(409, 'Reconcile the dispatched action before replanning.');
    if (done(s)) {
      preserved.push(s.label + ' · ' + s.status + (s.verifiedAt ? ' · ' + s.verifiedAt : ''));
      if (!parents.has(i + 1) && (effect(s) || a.status !== 'completed')) continue;
    }
    numbers.set(i + 1, steps.length + 1);
    const dependencies = s.dependsOn?.map((n) => numbers.get(n));
    if (dependencies?.includes(undefined)) throw new AppError(409, 'Recheck the original dependencies.');
    const prefix = dependencies ? 'after ' + (dependencies.join(',') || 'none') + ': ' : '';
    const current = previousCheck(a, s);
    const target = prefix + current;
    if (
      effect(s) ||
      ['wait', 'appointment', 'patch'].includes(s.kind) ||
      target.length > 300 ||
      /(?:^|\s)@\d+(?:\s|$)/.test(current) ||
      current.includes('#@') ||
      current.includes('$')
    ) {
      removed.push(s.label);
      const purpose = done(s) ? 'Reconfirm evidence' : 'Confirm a current replacement';
      steps.push(purpose + ' for step ' + (i + 1) + ' (' + s.kind + ')');
    } else steps.push(target);
  }
  if (!steps.length) steps.push('Verify the original outcome and confirm the next decision');
  const result = draft(a.objective, steps, false);
  result.sourceId = a.id;
  result.revision = a.revision;
  result.preserved = preserved;
  result.removed = removed;
  result.explanation.push(
    'The original stays unchanged. Its receipts are historical evidence. No previous writes or approvals carry over.',
  );
  if (outcomeConcern(a)) result.explanation.push('Verify the latest evidence before continuing.');
  if (a.status === 'paused')
    result.explanation.push('The original is still paused. Stop it before resuming work elsewhere.');
  if (a.failures || a.status === 'failed')
    result.explanation.push(
      'Recheck the failed dependency first, or replace it with a manual verification if access has changed.',
    );
  return result;
}

export function personalize(plan: Draft, lessons: State['lessons']) {
  const terms = new Set(plan.title.toLowerCase().match(/[\p{L}\d]{4,}/gu));
  const relevant = lessons.filter(
    (l) =>
      l.assignmentId === plan.sourceId ||
      l.title
        .toLowerCase()
        .split(/\s+/)
        .some((word) => terms.has(word)),
  );
  const notes = new Set(relevant.map((lesson) => lesson.title + ' — ' + lesson.detail));
  return { ...plan, explanation: plan.explanation.concat([...notes].slice(0, 2)) };
}
