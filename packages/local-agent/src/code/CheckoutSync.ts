import { git, guard } from './Grant.js';
import type { Checkout } from './Checkout.js';

type Side = 'task' | 'base';
type Operation = 'fetch' | 'pull' | 'merge' | 'rebase';
type Request = {
  operation: Operation;
  expectedBase?: string;
  apply?: boolean;
  resolutions?: { path: string; take: Side }[];
};
type Status = 'current' | 'preview' | 'conflict' | 'applied' | 'diverged';

function oid(value: string) {
  const id = value.trim();
  guard(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id));
  return id;
}

function choices(request: Request, allowed: (path: string) => boolean) {
  guard(request && ['fetch', 'pull', 'merge', 'rebase'].includes(request.operation));
  guard(request.apply === undefined || typeof request.apply === 'boolean');
  guard(request.resolutions === undefined || Array.isArray(request.resolutions));
  const entries = request.resolutions ?? [];
  guard(entries.length <= 128);
  const selected = new Map<string, Side>();
  for (const item of entries) {
    guard(item && allowed(item.path) && !selected.has(item.path));
    guard(item.take === 'task' || item.take === 'base');
    selected.set(item.path, item.take);
  }
  return selected;
}

// The two input trees and all intermediate objects remain in this repository.
// Git's merge-tree returns status 1 with both a result tree and the conflict paths.
async function combine(root: string, ancestor: string, task: string, base: string) {
  const args = ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z',
    '--merge-base=' + ancestor, task, base];
  try {
    const result = await git(root, args);
    return { tree: oid(result.split('\0')[0]), conflicts: [] };
  } catch (error) {
    const failure = error as { code?: number; stdout?: Buffer };
    if (failure.code !== 1 || !Buffer.isBuffer(failure.stdout)) throw error;
    const [tree, ...names] = failure.stdout.toString().split('\0');
    const conflicts = names.filter(Boolean);
    guard(conflicts.length > 0 && conflicts.length <= 128);
    return { tree: oid(tree), conflicts };
  }
}

async function takeFile(checkout: Checkout, from: string, path: string) {
  const entry = await git(checkout.root, ['ls-tree', '-z', from, '--', path]);
  if (!entry) {
    await git(checkout.root, ['update-index', '--force-remove', '--', path], checkout.index);
    return;
  }
  const [header, name] = entry.split('\t');
  const [mode, kind, hash] = header.split(' ');
  guard(name === path + '\0' && kind === 'blob' && (mode === '100644' || mode === '100755'));
  await git(checkout.root, ['update-index', '--add', '--cacheinfo', mode, oid(hash), path], checkout.index);
}

async function resolvedTree(
  checkout: Checkout,
  ancestor: string,
  task: string,
  base: string,
  selected: Map<string, Side>,
  conflicts: Set<string>,
  allowed: (path: string) => boolean,
) {
  const result = await combine(checkout.root, ancestor, task, base);
  if (!result.conflicts.length) return result.tree;
  for (const path of result.conflicts) {
    guard(allowed(path) && !path.includes('\uFFFD'));
    conflicts.add(path);
  }
  guard(conflicts.size <= 128);
  if (result.conflicts.some(path => !selected.has(path))) return null;
  await git(checkout.root, ['read-tree', result.tree], checkout.index);
  for (const path of result.conflicts) {
    await takeFile(checkout, selected.get(path) === 'task' ? task : base, path);
  }
  return oid(await git(checkout.root, ['write-tree'], checkout.index));
}

async function plan(
  checkout: Checkout,
  request: Request,
  { head, source, common }: { head: string; source: string; common: string },
  selected: Map<string, Side>,
  conflicts: Set<string>,
  allowed: (path: string) => boolean,
) {
  const { root } = checkout;
  if (head === common) return source;
  if (request.operation === 'merge') {
    const tree = await resolvedTree(checkout, common, head, source, selected, conflicts, allowed);
    if (!tree) return null;
    return oid(await git(root, ['commit-tree', tree, '-p', head, '-p', source, '-m',
      'Merge approved base ' + checkout.grant.branch]));
  }

  // Replay only the linear unpublished range. A merge in that range needs a
  // separate decision about its parents and must never be silently flattened.
  const list = await git(root, ['rev-list', '--reverse', '--parents', '--max-count=257', common + '..' + head]);
  const commits = list.trim().split('\n');
  guard(commits.length <= 256);
  let parent = common;
  let tip = source;
  for (const line of commits) {
    const [commit, prior, ...others] = line.split(' ');
    guard(!others.length && prior === parent);
    await checkout.ensure();
    const tree = await resolvedTree(checkout, parent, oid(commit), tip, selected, conflicts, allowed);
    if (!tree) return null;
    const message = await git(root, ['log', '-1', '--format=%B', commit]);
    tip = oid(await git(root, ['commit-tree', tree, '-p', tip], undefined, message));
    parent = commit;
  }
  guard(parent === head);
  return tip;
}

async function requireClean(checkout: Checkout, head: string, revision: string) {
  const { root } = checkout;
  guard(oid(await git(root, ['rev-parse', 'HEAD'])) === head);
  guard(oid(await git(root, ['rev-parse', 'HEAD^{tree}'])) === revision);
  guard(oid(await git(root, ['write-tree'])) === revision);
  guard(!(await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])));
}

async function apply(
  checkout: Checkout, head: string, revision: string, source: string, next: string, sourceRef: string,
) {
  const { root } = checkout;
  const tree = oid(await git(root, ['rev-parse', next + '^{tree}']));
  const files = await git(root, ['ls-tree', '-rz', next]);
  guard(!files.split('\0').some(line => line && !/^100(644|755) blob /.test(line)));
  await checkout.attach(false);
  guard((await checkout.tree()) === revision);
  await requireClean(checkout, head, revision);
  await checkout.ensure();
  // Two-tree checkout refuses to overwrite local changes. Do not use reset --hard.
  await git(root, ['read-tree', '-m', '-u', head, next]);
  try {
    await checkout.ensure();
    guard((await git(root, ['symbolic-ref', 'HEAD'])).trim() === 'refs/heads/' + checkout.branch);
    const transaction = [
      'verify ' + sourceRef + ' ' + source,
      'update refs/heads/' + checkout.branch + ' ' + next + ' ' + head,
    ];
    await git(root, ['update-ref', '--stdin'], undefined, transaction.join('\n') + '\n');
  } catch (error) {
    // A concurrent ref update or revoked grant cannot leave the new index
    // staged against the old branch. Preserve any intervening working edits.
    await git(root, ['read-tree', '-m', '-u', next, head]);
    throw error;
  }
  return tree;
}

/** Only the granted local branch is a source. Network remotes are never consulted. */
export async function syncCheckout(
  checkout: Checkout,
  request: Request,
  head: string,
  revision: string,
  allowed: (path: string) => boolean,
) {
  const selected = choices(request, allowed);
  const { root, grant, task } = checkout;
  const base = oid(task.base!);
  guard(/^\w[\w./-]*$/.test(grant.branch) && grant.branch !== checkout.branch);
  const sourceRef = 'refs/heads/' + grant.branch;
  const source = oid(await git(root, ['rev-parse', '--verify', sourceRef + '^{commit}']));
  guard(!request.apply || (request.operation !== 'fetch' && request.expectedBase === source));
  guard(request.expectedBase === undefined || request.expectedBase === source);
  const conflicts = new Set<string>();
  const result = (status: Status) => ({ status, base, head, source, revision, conflicts: [...conflicts] });
  await requireClean(checkout, head, revision);

  if (source === base) return result('current');
  if (request.operation === 'fetch') return result('preview');
  // Do not allow repository-defined external merge drivers, nor a rewritten base.
  const config = await git(root, ['config', '--local', '--no-includes', '--name-only', '--list']);
  guard(!config.split('\n').some(name => /^merge\..*\.driver$/i.test(name)));
  if (oid(await git(root, ['merge-base', base, source])) !== base) return result('diverged');
  const common = oid(await git(root, ['merge-base', head, source]));
  if (common === source) return result('current');
  if (request.operation === 'pull' && common !== head) return result('diverged');

  const next = await plan(checkout, request, { head, source, common }, selected, conflicts, allowed);
  if (!next) return result('conflict');
  guard([...selected.keys()].every(path => conflicts.has(path)));
  const changes = await git(root, ['diff-tree', '--no-renames', '-r', '-z', '--name-only', head, next]);
  guard(changes.split('\0').every(path => !path || (allowed(path) && !path.includes('\uFFFD'))));
  if (!request.apply) return result('preview');
  const updated = await apply(checkout, head, revision, source, next, sourceRef);
  return { ...result('applied'), base: source, head: next, revision: updated };
}
