import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { allowedPath, requireCode, type Task, type Grant } from '../../domain/Session.js';
import { taskBranch } from './TaskBranch.js';
import { sourceTip } from './FileMerge.js';
import { GithubSyncError } from './GithubSync.js';
import { command } from './Repository.js';

type Conflict = { id: string; kind: 'binary' | 'rename' | 'text'; paths: string[] };

type Input = Record<string, unknown>;

const hash = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function decisions(input?: Input) {
  const result = new Map<string, string>();
  const choices = input?.choices ?? [];
  requireCode(Array.isArray(choices) && choices.length <= 256);
  for (const choice of choices) {
    requireCode(
      typeof choice?.id === 'string' &&
        hash.test(choice.id) &&
        !result.has(choice.id) &&
        ['target', 'task'].includes(choice.side),
    );
    result.set(choice.id, choice.side);
  }
  return result;
}

// Parse the machine-readable records after the unmerged index. A rename decision
// owns the old name and both destinations. Never infer paths from English messages.
function conflictKind(type: string): Conflict['kind'] {
  if (type.includes('rename')) return 'rename';
  return type.includes('binary') ? 'binary' : 'text';
}

function comparePaths(left: string, right: string) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function conflicts(records: string[], commit: string, target: string) {
  const separator = records.indexOf('');
  requireCode(separator > 0, 'Invalid merge result', 409);
  const stages = mergeStages(records.slice(0, separator));
  const unresolved = new Set(stages.keys());
  const groups: { paths: Set<string>; kind: Conflict['kind'] }[] = [];
  let i = separator + 1;

  while (records[i]) {
    const count = Number(records[i++]);
    requireCode(Number.isInteger(count) && count > 0 && count <= 64 && i + count + 1 < records.length);
    const paths = records.slice(i, i + count);
    i += count;
    const type = records[i++];
    i++;
    if (!type.startsWith('CONFLICT')) continue;
    const group = {
      paths: new Set(paths),
      kind: conflictKind(type),
    };
    for (let j = groups.length - 1; j >= 0; j--) {
      const previous = groups[j];
      if (![...previous.paths].some((p) => group.paths.has(p))) continue;
      previous.paths.forEach((p) => group.paths.add(p));
      if (previous.kind === 'rename' || group.kind === 'text') group.kind = previous.kind;
      groups.splice(j, 1);
    }
    groups.push(group);
  }
  const result = groups.map((group) => {
    // Keep hash inputs stable across locales and compatible with existing conflict IDs.
    const paths = [...group.paths].sort(comparePaths);
    for (const path of paths) {
      requireCode(allowedPath(path), 'Unsupported conflict path', 422);
      unresolved.delete(path);
    }
    const id = createHash('sha256')
      .update(JSON.stringify([target, commit, paths]))
      .digest('hex');
    return { id, kind: group.kind, paths };
  });
  requireCode(!unresolved.size && result.length > 0, 'Resolve this conflict in a local checkout', 422);
  return { groups: result, stages };
}

function mergeStages(records: string[]) {
  // Git aligns both blobs to the destination of a one-sided rename. Looking up
  // the new path in the unrenamed commit would silently interpret it as deleted.
  const stages = new Map<string, Map<string, string>>();
  for (const record of records) {
    const tab = record.indexOf('\t');
    const [mode, oid, stage] = record.slice(0, tab).split(' ');
    const path = record.slice(tab + 1);
    requireCode(tab > 0 && hash.test(oid) && /^[123]$/.test(stage), 'Invalid merge stage', 409);
    const entries = stages.get(path) ?? new Map<string, string>();
    requireCode(!entries.has(stage), 'Duplicate merge stage', 409);
    entries.set(stage, mode + ' blob ' + oid + '\t' + path + '\0');
    stages.set(path, entries);
  }
  return stages;
}

type ReplayMode = 'rebase' | 'merge' | 'pull' | 'fetch';
export type ReplayTask = Omit<Task, 'review'> & { review?: { revision: string } };

async function replayCommits(head: string, base: string, mode: ReplayMode, value: (...args: string[]) => Promise<string>) {
  if (head === base) return [];
  if (mode === 'merge') return [head];
  return (await value('rev-list', '--reverse', '--max-count=257', base + '..' + head)).split('\n');
}

function checkedBranch(grant: Grant, task: ReplayTask) {
  const { commitSha: head, base, review, branch } = task;
  requireCode(
    grant.source &&
      !grant.local &&
      !task.pushed &&
      !task.pendingPublication &&
      !task.pullRequest &&
      task.state === 'review' &&
      branch === taskBranch(task, grant.branch) &&
      head &&
      base &&
      review &&
      !task.staged &&
      task.commitRevision === review.revision,
    'Rebase needs a clean, unpublished managed branch',
    409,
  );
  return { head, base, review, branch, origin: grant.source };
}

async function verifyHistory(
  plan: { base: string; target: string; commits: number },
  mode: ReplayMode,
  github: boolean,
  value: (...args: string[]) => Promise<string>,
) {
  if (mode === 'fetch' && !github) return;
  const common = await value('merge-base', plan.base, plan.target).catch(() => '');
  if (github && common !== plan.base) throw new GithubSyncError('history-diverged');
  requireCode(common === plan.base, 'The base history was rewritten', 409);
  requireCode(mode !== 'pull' || plan.commits === 0, 'Cannot fast-forward. Preview merge or rebase instead.', 409);
}

export async function replayBranch(
  root: string,
  grant: Grant,
  task: ReplayTask,
  input?: Input,
  confirm?: () => Promise<void>,
  mode: ReplayMode = 'rebase',
  githubHead?: string,
) {
  const { head, base, review, branch, origin } = checkedBranch(grant, task);
  const git = (args: string[], cwd = root, stdin = '', index?: string, merge = false) =>
    command(
      'git',
      ['--no-replace-objects', '-c', 'core.hooksPath=/dev/null', ...args],
      cwd,
      stdin,
      undefined,
      index,
      { allowConflict: merge },
    );
  const value = async (...args: string[]) => (await git(args)).toString().trim();
  const ref = 'refs/heads/' + branch;
  // A verified GitHub object is already in the task's private object store.
  // Its branch is rechecked by confirm immediately before the ref update.
  const target = githubHead ?? await sourceTip(git, grant);
  validatePreview(input, target, head, base, task.version, review.revision);
  // A preview may have already fetched this exact tip. Probe the task ref
  // and target together without invoking the source's upload-pack again.
  const [objects, revision] = await Promise.all([
    git(['cat-file', '--batch-check'], root, ref + '\n' + target + '\n'),
    value('write-tree'),
  ]);
  const [current, fetched] = objects.toString().split('\n');
  requireCode(current.startsWith(head + ' commit ') && revision === review.revision, 'Checkout changed', 409);
  const available = fetched.startsWith(target + ' commit ');
  requireCode(!githubHead || available, 'Missing GitHub commit', 409);

  const choices = decisions(input);
  const commits = await replayCommits(head, base, mode, value);
  requireCode(commits.every((c) => hash.test(c)) && commits.length <= 256, 'Unsupported history', 422);
  const plan = { head, base, target, commits: commits.length };
  if (!input && target === base) {
    return { ...plan, ready: true, conflicts: [] };
  }

  if (!available) await git([
    'fetch',
    '--no-tags',
    '--no-write-fetch-head',
    '--no-recurse-submodules',
    '--',
    origin,
    target,
  ]);
  await verifyHistory(plan, mode, !!githubHead, value);
  if (mode === 'fetch' || (!commits.length && !confirm && !choices.size)) {
    return { ...plan, ready: true, conflicts: [] };
  }
  const temp = await mkdtemp(join(tmpdir(), 'gaia-replay-'));
  const index = join(temp, 'index');
  let parent = target,
    old = base;
  const verifyPreview = async () => {
    requireCode(
      target !== base &&
        (githubHead !== undefined || (await sourceTip(git, grant)) === target) &&
        (await value('write-tree')) === review.revision,
      'Refresh the target branch',
      409,
    );
  };
  const updateBranch = async (confirm: () => Promise<void>) => {
    await verifyPreview();
    const tree = await value('rev-parse', parent + '^{tree}');
    await confirm();
    // Pairing and policy checks can yield while the source or checkout changes.
    await verifyPreview();
    await git(['update-ref', 'refs/gaia/pre-rebase/' + head, head]);
    await git(['update-ref', ref, parent, head]);
    try {
      requireCode((await value('write-tree')) === review.revision, 'Checkout changed', 409);
      await git(['read-tree', tree]);
    } catch (error) {
      await git(['update-ref', ref, head, parent]);
      throw error;
    }
    if (!task.checkpoints.includes(review.revision)) task.checkpoints.push(review.revision);
    task.base = target;
    task.commitSha = parent;
    task.commitRevision = tree;
    task.lastTurn = undefined;
  };

  const resolveConflicts = async (records: string[], commit: string) => {
    const pending: Conflict[] = [];
    const { groups, stages } = conflicts(records, commit, target);
    const applyPaths = async (conflict: Conflict, side: string) => {
      const source = side === 'task' ? commit : parent;
      for (const path of conflict.paths) {
        const single = conflict.paths.length === 1 && conflict.kind !== 'rename';
        const entries = stages.get(path);
        requireCode(!single || entries, 'Missing conflict stages', 409);
        const stage = side === 'task' ? '3' : '2';
        const entry = single
          ? (entries?.get(stage) ?? '')
          : (await git(['--literal-pathspecs', 'ls-tree', '-z', source, '--', path])).toString();
        requireCode(!entry.length || /^100(?:644|755) blob /.test(entry), 'Unsupported file type', 422);
        await git(
          ['update-index', '-z', '--index-info'],
          root,
          '0 ' + '0'.repeat(head.length) + '\t' + path + '\0',
          index,
        );
        if (entry.length) await git(['update-index', '-z', '--index-info'], root, entry, index);
      }
    };
    for (const conflict of groups) {
      const side = choices.get(conflict.id);
      if (!side) {
        pending.push(conflict);
        continue;
      }
      choices.delete(conflict.id);
      await applyPaths(conflict, side);
    }
    return pending;
  };

  const mergeCommit = async (commit: string) => {
    requireCode(
      mode === 'merge' || (await value('show', '-s', '--format=%P', commit)) === old,
      'Only linear task commits can be replayed',
      422,
    );
    const result = await git(
      ['merge-tree', '--write-tree', '-z', '--messages', '--merge-base=' + old, parent, commit],
      root,
      '',
      undefined,
      true,
    );
    requireCode(Buffer.from(result.toString()).equals(result), 'Unsupported file name', 422);
    const [merged, ...records] = result.toString().split('\0');
    requireCode(hash.test(merged), 'Invalid merge result', 409);
    await git(['read-tree', merged], root, '', index);
    return records;
  };

  const recordCommit = async (commit: string) => {
    const tree = (await git(['write-tree'], root, '', index)).toString().trim();
    const message = mode === 'merge'
      ? 'Merge ' + grant.branch + ' into ' + branch
      : (await git(['show', '-s', '--format=%B', commit])).toString();
    const parents = mode === 'merge' ? ['-p', head, '-p', target] : ['-p', parent];
    return (await git(['commit-tree', tree, ...parents, '-F', '-'], root, message)).toString().trim();
  };

  try {
    for (const commit of commits) {
      const records = await mergeCommit(commit);
      if (records[0]) {
        const pending = await resolveConflicts(records, commit);
        if (pending.length) {
          requireCode(!confirm, 'Resolve conflicts before applying', 409);
          return { ...plan, ready: false, conflicts: pending };
        }
      }
      parent = await recordCommit(commit);
      old = commit;
    }
    requireCode(!choices.size, 'Conflict decisions expired', 409);
    if (confirm) {
      await updateBranch(confirm);
    }
    return { ...plan, ready: true, conflicts: [] };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

function validatePreview(
  input: Record<string, unknown> | undefined,
  target: string,
  head: string,
  base: string,
  version: number,
  revision: string,
) {
  requireCode(
    !input ||
      (input.target === target &&
        input.head === head &&
        input.base === base &&
        input.version === version &&
        input.revision === revision),
    'Rebase preview expired',
    409,
  );
}
