import type { Step } from './Assignment.js';
export const operations = [
  'branch',
  'apply-patch',
  'merge',
  'publish',
  'rerun',
  'dispatch',
  'tag',
  'draft-release',
] as const;
export type Operation = (typeof operations)[number];
export const isRelease = (name: string): name is Operation => operations.some((k) => k === name);

type Target =
  | { kind: 'tag'; tag: string; head: string }
  | { kind: 'draft-release'; tag: string; head: string }
  | { kind: 'branch'; head: string; branch: string }
  | { kind: 'apply-patch'; source: string; step: number; branch: string }
  | { kind: 'merge'; number: number; head: string; branch: string; base: string }
  | { kind: 'publish'; id: number; tag: string; head: string }
  | { kind: 'dispatch'; id: number; tag: string; head: string }
  | { kind: 'rerun'; id: number; attempt: number; head: string };

export type ReleaseOperation = Target & { repo: string };

const sha = /^[0-9a-f]{40}$/;
const slug = /^[a-z0-9_][a-z0-9_.-]{0,79}$/i;
const output = /^@([1-9]|1[0-6])$/;
const positive = /^[1-9]\d{0,14}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const safe = (s: string) => slug.test(s) && !s.includes('..') && !s.endsWith('.') && !s.endsWith('.lock');
function ref(value: string) {
  const parts = value.split('/');
  return parts.length <= 5 && parts.every(safe);
}

export function operation(label: string): ReleaseOperation | undefined {
  const [kind, target, x, y, z, ...extra] = label.split(' ');
  if (!isRelease(kind) || !target || !x || !y || extra.length) return;
  const [repo, number, ...rest] = target.split('#');
  if (rest.length || (kind !== 'merge' && number !== undefined)) return;
  if (!/^[\w-]{1,100}\/[a-z0-9_][\w.-]{0,99}$/i.test(repo) || repo.includes('..')) return;
  if (kind === 'branch') {
    if (z === undefined && sha.test(x) && /^(release|hotfix|gaia)\//.test(y) && ref(y))
      return { kind, repo, head: x, branch: y };
    return;
  }
  if (kind === 'tag' || kind === 'draft-release') {
    if (!z && safe(x) && !sha.test(x) && output.test(y)) return { kind, repo, tag: x, head: y };
    return;
  }
  if (!z) return;
  if (kind === 'apply-patch') {
    if (uuid.test(x) && positive.test(y) && Number(y) <= 16 && z.startsWith('gaia/') && ref(z))
      return { kind, repo, source: x, step: Number(y), branch: z };
    return;
  }
  if (output.test(z) && safe(y) && !sha.test(y)) {
    if (kind === 'dispatch' && positive.test(x)) return { kind, repo, id: Number(x), tag: y, head: z };
    if (kind === 'publish' && output.test(x)) return { kind, repo, id: 0, tag: y, head: z };
    return;
  }
  if (!sha.test(z)) return;
  if (kind === 'merge') {
    if (/^[1-9]\d{0,8}$/.test(number) && sha.test(x) && ref(y) && x !== z)
      return { kind, repo, number: Number(number), head: x, branch: y, base: z };
    return;
  }
  if (!positive.test(x)) return;
  const id = Number(x);
  if (kind === 'rerun') {
    if (/^[1-9]\d{0,3}$/.test(y)) return { kind, repo, id, attempt: Number(y), head: z };
    return;
  }
  if (safe(y) && !sha.test(y)) return { kind, repo, id, tag: y, head: z };
}

const names: Record<Operation, string> = {
  'apply-patch': 'apply the reviewed patch',
  branch: 'create a branch',
  merge: 'merge the pull request',
  tag: 'create a release tag',
  'draft-release': 'create a release draft',
  dispatch: 'run a GitHub workflow',
  rerun: 'rerun failed jobs',
  publish: 'publish the draft release',
};
export function actionSummary(label: string) {
  const target = operation(label);
  return target ? names[target.kind] + ' in ' + target.repo : undefined;
}

// Once a matching merge is independently proven, its open-PR requirement has been consumed.
// Keep the original readiness receipt while rechecking the stronger merge proof.
export function consumedReadiness(
  steps: { kind: string; label: string; status: string }[],
  step: { kind: string; label: string; status: string },
) {
  if (step.kind !== 'ready' || step.status !== 'verified') return false;
  return steps.some((s) => {
    if (s.kind !== 'merge' || s.status !== 'verified') return false;
    const t = operation(s.label);
    return (
      t?.kind === 'merge' && step.label === 'ready ' + t.repo + '#' + t.number + ' ' + t.head + ' ' + t.base
    );
  });
}

export function linkedPatch(steps: Step[], label: string) {
  const [kind, repo, head] = label.split(' ');
  if (kind !== 'draft-pr') return;
  return steps.find((s) => {
    if (s.kind !== 'apply-patch') return false;
    const source = operation(s.label);
    return (
      source?.kind === 'apply-patch' &&
      source.repo.toLowerCase() === repo.toLowerCase() &&
      source.branch === head
    );
  });
}
