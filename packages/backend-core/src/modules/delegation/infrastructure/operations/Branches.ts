import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { createHash } from 'node:crypto';
import { gitBlobId as blob } from '../GitBlob.js';
import { z } from 'zod';
import { verifyReport } from '../../application/Preparation.js';
import { patchTarget } from '../../domain/PatchTarget.js';
import type { Assignment, Scope, Step } from '../../domain/Assignment.js';
import type { ReleaseOperation } from '../../domain/ReleaseOperation.js';
import { PinnedSnapshot } from '../preparation/PinnedSnapshot.js';
import { materializeDependency } from '../preparation/DependencyPatch.js';
import { sha } from '../release/GitHub.js';
import { changed, user, type Remote } from './Remote.js';

type Branch = Extract<ReleaseOperation, { kind: 'branch' | 'apply-patch' }>;
type Apply = Extract<Branch, { kind: 'apply-patch' }>;
type File = { path: string; before: string; after: string };
const commit = z.object({ sha, tree: z.object({ sha }) });
const pointer = z.object({ ref: z.string(), object: z.object({ sha, type: z.literal('commit') }) });
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const filename = (name: string) => '/git/ref/heads/' + name.split('/').map(encodeURIComponent).join('/');
const changedFiles = z.object({
  sha,
  parents: z.array(z.object({ sha })).length(1),
  author: user,
  committer: user,
  commit: z.object({ message: z.string() }),
  files: z
    .array(z.object({ filename: z.string(), sha, status: z.literal('modified') }))
    .min(1)
    .max(8),
});
function digest(files: [string, string][]) {
  files.sort(([a], [b]) => compareOrdinalStrings(a, b));
  return hash(JSON.stringify(files));
}
function message(a: Assignment, s: Step) {
  return (
    'Apply reviewed dependency update\n\nGAIA-Assignment: ' +
    hash(a.id + ':' + a.steps.indexOf(s) + ':' + s.detail)
  );
}

async function prepared(remote: Remote, t: Apply, scope: Scope, source?: Assignment, image?: string) {
  const row = source?.steps[t.step - 1];
  const target = row && patchTarget(row.label);
  if (
    !source ||
    source.status !== 'completed' ||
    !source.result ||
    !verifyReport(source, source.result) ||
    source.projectId !== scope.projectId ||
    source.assistantId !== scope.assistantId ||
    source.auditWarning ||
    !source.repositoryGrants?.includes(remote.account.grant) ||
    !row?.patch ||
    row.kind !== 'patch' ||
    row.status !== 'verified' ||
    target?.repo !== t.repo
  )
    throw changed();
  const files = await materializeDependency(
    row.label,
    remote.account.token,
    remote.signal,
    row.patch,
    image,
  ).catch(() => {
    throw changed();
  });
  const manifest = target.workspace === '.' ? 'package.json' : target.workspace + '/package.json';
  if (
    files.length !== 2 ||
    !files.some((f) => f.path === manifest) ||
    !files.some((f) => ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'].includes(f.path)) ||
    files.some((f) => f.before === f.after)
  )
    throw changed();
  const checksum = digest(files.map((f) => [f.path, blob(f.after)]));
  return {
    files,
    patch: row.patch,
    detail:
      'Commit the reviewed diff to a NEW branch ' +
      t.branch +
      ' based on ' +
      target.head +
      '. This can start workflows. Patch SHA-256 ' +
      hash(row.patch) +
      '. Files SHA-256 ' +
      checksum,
    head: target.head,
  };
}

export async function describeBranch(
  remote: Remote,
  t: Branch,
  scope: Scope,
  source?: Assignment,
  image?: string,
) {
  await remote.requireAbsent(filename(t.branch));
  if (t.kind === 'apply-patch') return prepared(remote, t, scope, source, image);
  // A fork's unmerged SHA can resolve through the upstream repository. Pin a current trusted head.
  const branch = t.branch.startsWith('hotfix/') ? 'main' : 'develop';
  const base = await remote.read(
    '/branches/' + branch,
    z.object({ name: z.string(), commit: z.object({ sha }) }),
  );
  if (base.name !== branch || base.commit.sha !== t.head) throw changed();
  return {
    detail:
      'Create NEW branch ' +
      t.branch +
      ' from ' +
      branch +
      ' at ' +
      t.head +
      '. This may start build or release workflows.',
    head: t.head,
    files: undefined,
    patch: undefined,
  };
}

async function createCommit(remote: Remote, a: Assignment, s: Step, head: string, files: File[]) {
  const parent = await remote.read('/git/commits/' + head, commit);
  if (parent.sha !== head) throw changed();
  const tree = files.map(({ path, after }) => ({ path, content: after, type: 'blob', mode: '100644' }));
  const root = await remote.write(
    '/git/trees',
    'POST',
    { base_tree: parent.tree.sha, tree },
    z.object({ sha }),
  );
  const next = await remote.write(
    '/git/commits',
    'POST',
    { tree: root.sha, parents: [head], message: message(a, s) },
    commit,
  );
  if (next.tree.sha !== root.sha || !(await matches(remote, a, s, next.sha, head))) throw changed();
  return next.sha;
}

async function matches(remote: Remote, a: Assignment, s: Step, tip: string, head: string) {
  const data = await remote.read('/commits/' + tip, changedFiles);
  return (
    data.sha === tip &&
    data.parents[0].sha === head &&
    data.commit.message === message(a, s) &&
    String(data.author.id) === remote.account.authorId &&
    String(data.committer.id) === remote.account.authorId &&
    s.detail.endsWith('Files SHA-256 ' + digest(data.files.map((f) => [f.filename, f.sha])))
  );
}

export async function createBranch(
  remote: Remote,
  t: Branch,
  a: Assignment,
  s: Step,
  source?: Assignment,
  image?: string,
) {
  const snapshot = await describeBranch(remote, t, a, source, image);
  if (remote.identity + snapshot.detail !== s.detail || snapshot.patch !== s.patch) throw changed();
  const tip = snapshot.files
    ? await createCommit(remote, a, s, snapshot.head, snapshot.files)
    : snapshot.head;
  const ref = 'refs/heads/' + t.branch;
  remote.beforeWrite = async () => {
    if (t.kind === 'branch') {
      await describeBranch(remote, t, a);
      return;
    }
    const latest = new PinnedSnapshot(t.repo, remote.account.token, remote.signal);
    if (!(await latest.rootTree(snapshot.head))) throw changed();
    await remote.requireAbsent(filename(t.branch));
  };
  const result = await remote.write('/git/refs', 'POST', { ref, sha: tip }, pointer);
  if (result.ref !== ref || result.object.sha !== tip) throw changed();
  return tip;
}

export async function branchReceipt(remote: Remote, t: Branch, a: Assignment, s: Step, source?: Assignment) {
  const result = await remote.read(filename(t.branch), pointer);
  if (result.ref !== 'refs/heads/' + t.branch) return;
  const tip = result.object.sha;
  if (t.kind === 'branch') return tip === t.head ? tip : undefined;
  const row = source?.steps[t.step - 1];
  const target = row && patchTarget(row.label);
  if (target?.repo === t.repo && row?.patch === s.patch && (await matches(remote, a, s, tip, target.head)))
    return tip;
}
