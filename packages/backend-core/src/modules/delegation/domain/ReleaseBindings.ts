import type { Step } from './Assignment.js';
import { operation } from './ReleaseOperation.js';

const reference = /^@([1-9]|1[0-6])$/;
const heads: Record<string, number> = {
  tag: 3,
  'draft-release': 3,
  dispatch: 4,
  publish: 4,
  published: 3,
  build: 2,
  dependency: 2,
  sync: 2,
  provenance: 4,
};

function invalid(): never {
  throw new RangeError('Use an earlier merge from this repository and its matching tag and draft steps.');
}

function source(before: Step[], field: string, kind: 'merge' | 'draft-release', repo: string) {
  if (!reference.test(field)) throw invalid();
  const step = before[Number(field.slice(1)) - 1];
  const target = step && operation(step.label);
  if (!step || step.kind !== kind || target?.kind !== kind || target.repo !== repo) throw invalid();
  return step;
}

// Only exact, named positions can bind an output. Text, package names and arbitrary arguments
// never undergo substitution. Writer references must follow a matching tag on the same merge.
export function bindings(before: Step[], label: string) {
  const fields = label.split(' ');
  const [kind, repo, arg, fourth] = fields;
  const slot = Object.hasOwn(heads, kind) ? heads[kind] : undefined;
  const result = new Map<number, Step>();
  // A PR number identifies a read target only. Never bind a merge/write
  // to a future PR whose contents have not been reviewed.
  if (['checks', 'ready', 'merged'].includes(kind) && repo?.includes('#@')) {
    const [name, ref, ...extra] = repo.split('#');
    const draft = before[Number(ref.slice(1)) - 1];
    if (
      extra.length ||
      !reference.test(ref) ||
      draft?.kind !== 'draft-pr' ||
      draft.label.split(' ')[1] !== name
    )
      throw invalid();
    result.set(1, draft);
    return result;
  }
  if (!slot || !fields[slot]?.startsWith('@')) return result;
  const ref = fields[slot];
  result.set(slot, source(before, ref, 'merge', repo));
  if (['draft-release', 'publish', 'dispatch'].includes(kind)) {
    const tag = kind === 'draft-release' ? arg : fourth;
    if (!before.some((s) => s.kind === 'tag' && s.label === ['tag', repo, tag, ref].join(' ')))
      throw invalid();
    if (kind === 'publish') {
      const draft = source(before, arg, 'draft-release', repo);
      if (draft.label !== ['draft-release', repo, tag, ref].join(' ')) throw invalid();
      result.set(2, draft);
    }
  }
  return result;
}

export function resolvedLabel(steps: Step[], step: Step): string {
  if (!step.label.includes(' @') && !step.label.includes('#@')) return step.label;
  const index = steps.indexOf(step);
  const before = steps.slice(0, index === -1 ? 0 : index);
  const fields = step.label.split(' ');
  for (const [position, dependency] of bindings(before, step.label)) {
    const pattern = dependency.kind === 'merge' ? /^[a-f0-9]{40}$/ : /^[1-9]\d{0,14}$/;
    if (
      dependency.status !== 'verified' ||
      !dependency.authorizedAt ||
      !dependency.executionId ||
      !pattern.test(dependency.executionId)
    )
      throw invalid();
    if (dependency.kind === 'draft-pr') {
      if (dependency.executionId.length > 9) throw invalid();
      fields[position] = fields[position].split('#')[0] + '#' + dependency.executionId;
    } else fields[position] = dependency.executionId;
  }
  return fields.join(' ');
}

export function validateBindings(before: Step[], label: string) {
  const fields = label.split(' ');
  for (const [position, source] of bindings(before, label)) {
    fields[position] = source.kind === 'draft-pr' ? fields[position].split('#')[0] + '#1' : '0'.repeat(40);
  }
  return fields.join(' ');
}
