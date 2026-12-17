import { v5 as uuid } from 'uuid';
import { outcomeConcern, type Assignment } from '../../domain/Assignment.js';
import { releaseGate } from '../../domain/ReleaseGate.js';
import { successful } from './Learning.js';

interface Target {
  steps: string[];
  routine?: Assignment['routine'];
  exclude?: string;
  unbound?: boolean;
}

function label(text: string) {
  return text.replace(/^after (?:none|[\d,]+): /, '').trim();
}

// Compare identical operations in the same repository. Only a full commit
// reference is variable. Never copy a historical target into a new draft.
function shape(text: string) {
  const gate = gateFor(text);
  if (!gate) return text.trim();
  // Repository names, branches, check names and tags may also be 40 hex
  // characters long. Only abstract the positions parsed as commit IDs.
  const fields = text.trim().split(' ');
  if (gate.kind === 'ready' || gate.kind === 'merged') fields[2] = '<commit>';
  const pin = { ready: 3, merged: 4, published: 3, provenance: 4, sync: 2, dependency: 2, build: 2 };
  fields[pin[gate.kind]] = '<commit>';
  return fields.join(' ');
}

function comparable(a: Assignment, target: Target) {
  if (a.id === target.exclude || a.continuation?.origin === 'successor' || a.replanDepth) return false;
  // Keep manual plans separate from versioned routines even when the only
  // difference in their operations is a missing verification step.
  if (a.routine?.id !== target.routine?.id || a.routine?.version !== target.routine?.version) return false;

  const wanted = target.steps.map((line) => shape(label(line)));
  const matches = (steps: Assignment['steps']) =>
    wanted.length === steps.length && steps.every((step, i) => shape(label(step.label)) === wanted[i]);
  if (matches(a.steps)) return true;
  // One independent verification may be absent from the proposed draft. All
  // remaining operations still have to agree, including repository and order.
  const builds = a.steps.filter((step) => step.kind === 'build' && !step.dependsOn?.length);
  return builds.length === 1 && matches(a.steps.filter((step) => step !== builds[0]));
}

function gateFor(line: string) {
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(line)) return;
  try {
    return releaseGate(label(line));
  } catch {
    // Draft lines can be incomplete. Only derive targets from valid operations.
    return;
  }
}

function missingBuild(samples: Assignment[], steps: string[]) {
  const commits = new Map<string, Set<string>>();
  for (const line of steps) {
    const gate = gateFor(line);
    if (!gate || !('commit' in gate)) continue;
    commits.set(gate.repo, (commits.get(gate.repo) ?? new Set()).add(gate.commit));
  }
  const checks = new Set<string>();
  const verifiedPins = new Set<string>();
  for (const a of samples) {
    const found = a.steps.filter(
      (s) => s.kind === 'build' && !s.dependsOn?.length && s.status === 'verified' && s.verifiedAt,
    );
    if (found.length !== 1) return;
    const gate = gateFor(found[0].label);
    if (gate?.kind !== 'build') return;
    const related = a.steps.filter((s) => s !== found[0]).map((s) => gateFor(s.label));
    if (
      !related.some(
        (other) => other && 'commit' in other && other.repo === gate.repo && other.commit === gate.commit,
      )
    )
      return;
    const current = commits.get(gate.repo);
    if (current?.size !== 1) return;
    verifiedPins.add(gate.commit);
    checks.add('build ' + gate.repo + ' ' + [...current][0] + ' ' + gate.check);
  }
  const [check] = checks;
  if (verifiedPins.size < 2) return;
  if (checks.size === 1 && check.length <= 240 && !steps.some((s) => label(s) === check) && gateFor(check))
    return check;
}

function pattern(samples: Assignment[], target: Target) {
  const total = samples.length;
  if (total < 2 || samples.some((a) => outcomeConcern(a) || a.status === 'uncertain')) return;
  const count = total + ' comparable assignments';
  if (total >= 3 && samples.every((a) => a.feedback === 'already_resolved'))
    return {
      title: 'Check whether this is still needed',
      detail: 'You marked all ' + count + ' as already resolved.',
    };
  if (samples.some((a) => a.feedback)) return;
  const failures = samples.filter((a) => a.status === 'failed');
  if (failures.length) {
    const failed = failures.map((a) => a.steps.find((s) => s.status === 'failed'));
    const first = failed[0];
    if (
      first &&
      total >= 3 &&
      failures.length >= 2 &&
      failures.length * 2 >= total &&
      samples[0].status === 'failed' &&
      failed.every((s) => s && shape(s.label) === shape(first.label))
    )
      return {
        title: 'Review the ' + first.kind + ' step',
        detail:
          failures.length +
          ' of ' +
          count +
          ' failed at this step. Check its prerequisites before retrying. The cause is unconfirmed.',
      };
    return;
  }
  if (!samples.every(successful)) return;
  const check = target.unbound ? undefined : missingBuild(samples, target.steps);
  if (check)
    return {
      title: 'Consider a build check',
      check,
      detail: 'All ' + count + ' verified this check. Review the proposed check for the current commit.',
    };
  if (
    total >= 3 &&
    samples.every(
      (a) =>
        a.steps.length === target.steps.length &&
        a.steps.every((s) => s.status === 'verified' && s.verifiedAt),
    )
  )
    return {
      title: 'Review the previous sequence',
      detail:
        'All steps were verified in ' +
        count +
        '. Confirm that the prerequisites still apply to the current targets.',
    };
}

export function outcomeAdvice(history: Assignment[], target: Target, dismissed: string[] = []) {
  const samples = history.filter((a) => comparable(a, target));
  const result = pattern(samples, target);
  if (!result) return;
  const id = uuid(
    JSON.stringify([
      result.title,
      target.routine ?? target.steps.map(shape),
      samples.map((a) => a.id).sort((left, right) => left.localeCompare(right, 'en')),
    ]),
    uuid.URL,
  );
  if (dismissed.includes(id)) return;
  const examples = samples.slice(0, 5).map((a) => ({ assignmentId: a.id, title: a.objective }));
  return { id, ...result, examples };
}
