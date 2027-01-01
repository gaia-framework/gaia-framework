import { lstat, realpath } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { canonical, git, guard } from './Grant.js';
import type { Checkout } from './Checkout.js';
import { hasGithubTip, requireGithubTip, type GithubTip } from './GithubPacks.js';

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

type Conflict = Partial<Record<Side, { mode: string; hash: string }>>;

// merge-tree aligns both sides at the destination of a one-sided rename. Looking
// up that path in the unrenamed commit would mistake its content for a deletion.
function conflictStages(records: string[]) {
  const conflicts = new Map<string, Conflict>();
  for (const record of records) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    const [mode, hash, stage] = record.slice(0, tab).split(' ');
    guard(tab > 0 && (mode === '100644' || mode === '100755') && /^[123]$/.test(stage));
    const path = record.slice(tab + 1);
    const entries = conflicts.get(path) ?? {};
    if (stage === '2') entries.task = { mode, hash: oid(hash) };
    if (stage === '3') entries.base = { mode, hash: oid(hash) };
    conflicts.set(path, entries);
  }
  guard(conflicts.size > 0 && conflicts.size <= 128);
  return conflicts;
}

async function combine(root: string, ancestor: string, task: string, base: string) {
  const args = ['merge-tree', '--write-tree', '--no-messages', '-z',
    '--merge-base=' + ancestor, task, base];
  try {
    const result = await git(root, args);
    return { tree: oid(result.split('\0')[0]), conflicts: new Map<string, Conflict>() };
  } catch (error) {
    const failure = error as { code?: number; stdout?: Buffer };
    if (failure.code !== 1 || !Buffer.isBuffer(failure.stdout)) throw error;
    const [tree, ...records] = failure.stdout.toString().split('\0');
    return { tree: oid(tree), conflicts: conflictStages(records) };
  }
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
  if (!result.conflicts.size) return result.tree;
  let unresolved = false;
  for (const path of result.conflicts.keys()) {
    guard(allowed(path) && !path.includes('\uFFFD'));
    // Resolutions identify a path, not a commit. Never reuse a decision if a
    // later commit in this rebase conflicts on the same path again.
    if (conflicts.has(path) || !selected.has(path)) unresolved = true;
    conflicts.add(path);
  }
  guard(conflicts.size <= 128);
  if (unresolved) return null;
  await git(checkout.root, ['read-tree', result.tree], checkout.index);
  const updates = [];
  for (const [path, entries] of result.conflicts) {
    const chosen = entries[selected.get(path)!];
    const entry = chosen ? chosen.mode + ' ' + chosen.hash : '0 ' + '0'.repeat(task.length);
    updates.push(entry + '\t' + path + '\0');
  }
  await git(checkout.root, ['update-index', '-z', '--index-info'], checkout.index, updates.join(''));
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

export async function requireClean(checkout: Checkout, head: string, revision: string) {
  const { root } = checkout;
  const [live, index] = await Promise.all([
    git(root, ['--no-replace-objects', 'rev-parse', 'HEAD', 'HEAD^{tree}']),
    git(root, ['write-tree']),
  ]);
  const [commit, tree] = live.trim().split(/\r?\n/);
  guard(oid(commit) === head && oid(tree) === revision && oid(index) === revision);
  guard(!(await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])));
}

function pathKeys(path: string) {
  const key = path.normalize('NFC').toLowerCase();
  const parents = [];
  for (let i = key.indexOf('/'); i !== -1; i = key.indexOf('/', i + 1)) parents.push(key.slice(0, i));
  return { key, parents };
}

// Templates can travel with an upstream Git tree, but never become visible to
// file tools, checks or conflict resolutions. Keep the normal parent policy.
function changedTemplates(changes: string, allowed: (path: string) => boolean) {
  const templates = new Map<string, string>();
  for (const path of changes.split('\0')) {
    if (!path) continue;
    guard(!path.includes('\uFFFD'));
    if (allowed(path)) continue;
    const start = path.lastIndexOf('/') + 1;
    guard(path.slice(start) === '.env.example' && allowed(path.slice(0, start) + '_env.example'));
    const { key } = pathKeys(path);
    guard(!templates.has(key));
    templates.set(key, path);
  }
  return templates;
}

async function templateEntries(root: string, ref: string, templates: Map<string, string>) {
  const entries = await git(root, ['ls-tree', '-rz', ref]);
  const matched = [];
  for (const entry of entries.split('\0')) {
    const path = entry.slice(entry.indexOf('\t') + 1);
    const expected = templates.get(path.normalize('NFC').toLowerCase());
    if (!expected) continue;
    guard(path === expected && entry.startsWith('100644 blob '));
    matched.push(entry);
  }
  return matched.join('\0');
}

// The visible file snapshot deliberately skips templates. Git status can
// miss their edits when stat data matches or the user set assume-unchanged.
// Hash only affected tracked files, using Git's line-ending normalization.
async function verifyTemplates(root: string, entries?: string) {
  if (!entries) return;
  const names: string[] = [];
  const expected: string[] = [];
  for (const entry of entries.split('\0')) {
    const [header, name] = entry.split('\t');
    const file = join(root, name);
    await canonical(dirname(file));
    const info = await lstat(file);
    guard(info.isFile() && info.nlink === 1 && relative(file, await realpath(file)) === '');
    names.push(JSON.stringify(name));
    expected.push(oid(header.slice('100644 blob '.length)));
  }
  const hashes = await git(root, ['hash-object', '--stdin-paths'], undefined, names.join('\n') + '\n');
  guard(hashes.trimEnd() === expected.join('\n'));
}

async function validateChanges(
  root: string,
  { head, next, common, source }: { head: string; next: string; common: string; source: string },
  allowed: (path: string) => boolean,
) {
  const changes = await git(root, ['diff-tree', '--no-renames', '-r', '-z', '--name-only', head, next]);
  const templates = changedTemplates(changes, allowed);
  if (!templates.size) return;
  const before = await templateEntries(root, head, templates);
  const after = await templateEntries(root, next, templates);
  // A merge or rebase must carry the exact upstream blobs, without overwriting
  // a task's own changes or accepting automatically combined template contents.
  if (head !== common) guard(before === await templateEntries(root, common, templates));
  if (next !== source) guard(after === await templateEntries(root, source, templates));
  await verifyTemplates(root, before);
  return { before, after };
}

// Status omits ignored files, and read-tree can silently replace them. Include
// untracked files without standard exclusions and check file/directory swaps.
async function protectUntracked(root: string, head: string, next: string) {
  const additions = await git(root, ['diff-tree', '--no-renames', '-r', '-z', '--name-only', '--diff-filter=A', head, next]);
  if (!additions) return;
  const files = new Set<string>();
  const directories = new Set<string>();
  for (const path of additions.split('\0').filter(Boolean)) {
    const { key, parents } = pathKeys(path);
    files.add(key);
    for (const parent of parents) directories.add(parent);
  }
  const others = await git(root, ['ls-files', '--others', '-z']);
  for (const path of others.split('\0').filter(Boolean)) {
    const { key, parents } = pathKeys(path);
    guard(!files.has(key) && !directories.has(key) && !parents.some(parent => files.has(parent)));
  }
}

async function updateWorktree(root: string, { from, to, templates }: { from: string; to: string; templates?: string }) {
  await protectUntracked(root, from, to);
  await verifyTemplates(root, templates);
  // Two-tree checkout refuses to overwrite local changes. Do not use reset --hard.
  await git(root, ['read-tree', '-m', '-u', from, to]);
}

async function apply(
  checkout: Checkout, head: string, revision: string, source: string, next: string, sourceRef?: string,
  templates?: { before: string; after: string },
) {
  const { root } = checkout;
  const [revisionId, files] = await Promise.all([
    git(root, ['rev-parse', next + '^{tree}']),
    git(root, ['ls-tree', '-rz', next]),
  ]);
  const tree = oid(revisionId);
  guard(!files.split('\0').some(line => line && !/^100(644|755) blob /.test(line)));
  await checkout.attach(false);
  guard((await checkout.tree()) === revision);
  await requireClean(checkout, head, revision);
  await checkout.ensure();
  await updateWorktree(root, { from: head, to: next, templates: templates?.before });
  try {
    await checkout.ensure();
    guard((await git(root, ['symbolic-ref', 'HEAD'])).trim() === 'refs/heads/' + checkout.branch);
    const transaction = sourceRef ? ['verify ' + sourceRef + ' ' + source] : [];
    transaction.push('update refs/heads/' + checkout.branch + ' ' + next + ' ' + head);
    await git(root, ['update-ref', '--stdin'], undefined, transaction.join('\n') + '\n');
  } catch (error) {
    // A concurrent ref update or revoked grant cannot leave the new index
    // staged against the old branch. Preserve any intervening working edits.
    await updateWorktree(root, { from: next, to: head, templates: templates?.after });
    throw error;
  }
  return tree;
}

/** The original sync operation always reads the granted local branch. */
export async function syncCheckout(
  checkout: Checkout,
  request: Request,
  head: string,
  revision: string,
  allowed: (path: string) => boolean,
) {
  guard(request && !Object.hasOwn(request, 'source'));
  const { root, grant } = checkout;
  guard(/^\w[\w./-]*$/.test(grant.branch) && grant.branch !== checkout.branch);
  const sourceRef = 'refs/heads/' + grant.branch;
  const source = oid(await git(root, ['rev-parse', '--verify', sourceRef + '^{commit}']));
  const selected = await prepare(checkout, request, head, revision, allowed, source);
  return syncFrom(checkout, request, { head, revision, source, sourceRef }, allowed, selected);
}

/** The signed GitHub operation pins an immutable commit without touching a host branch. */
export async function syncGithub(
  checkout: Checkout,
  request: Request & GithubTip,
  head: string,
  revision: string,
  allowed: (path: string) => boolean,
) {
  requireGithubTip(checkout, request);
  guard(request.operation !== 'merge');
  const { source } = request;
  const selected = await prepare(checkout, request, head, revision, allowed, source);
  // requireClean already resolved the current HEAD and its tree.
  if (source === head && source === checkout.task.base) {
    return { status: 'current', base: source, head, source, revision, conflicts: [] };
  }
  if (!await hasGithubTip(checkout, source)) return { status: 'needs-pack', revision };
  return syncFrom(checkout, request, { head, revision, source }, allowed, selected);
}

async function prepare(
  checkout: Checkout, request: Request, head: string, revision: string, allowed: (path: string) => boolean, source: string,
) {
  const selected = choices(request, allowed);
  guard(!request.apply || (request.operation !== 'fetch' && request.expectedBase === source));
  guard(request.expectedBase === undefined || request.expectedBase === source);
  await requireClean(checkout, head, revision);
  return selected;
}

async function syncFrom(
  checkout: Checkout,
  request: Request,
  { head, revision, source, sourceRef }: { head: string; revision: string; source: string; sourceRef?: string },
  allowed: (path: string) => boolean,
  selected: Map<string, Side>,
) {
  const { root, task } = checkout;
  const base = oid(task.base!);
  const conflicts = new Set<string>();
  const result = (status: Status) => ({ status, base, head, source, revision, conflicts: [...conflicts] });

  if (source === base) return result('current');
  if (request.operation === 'fetch') return result('preview');
  // Do not allow repository-defined external merge drivers, nor a rewritten base.
  const config = await git(root, ['config', '--local', '--no-includes', '--name-only', '--list']);
  guard(!config.split('\n').some(name => /^merge\..*\.driver$/i.test(name)));
  // hasGithubTip already verified ancestry for an immutable GitHub source.
  // A task without local commits needs no additional merge-base traversal.
  if (sourceRef && oid(await git(root, ['merge-base', base, source])) !== base) return result('diverged');
  const common = head === base ? base : oid(await git(root, ['merge-base', head, source]));
  if (common === source) return result('current');
  if (request.operation === 'pull' && common !== head) return result('diverged');

  const next = await plan(checkout, request, { head, source, common }, selected, conflicts, allowed);
  if (!next) return result('conflict');
  guard([...selected.keys()].every(path => conflicts.has(path)));
  const templates = await validateChanges(root, { head, next, common, source }, allowed);
  if (!request.apply) return result('preview');
  const updated = await apply(checkout, head, revision, source, next, sourceRef, templates);
  return { ...result('applied'), base: source, head: next, revision: updated };
}
