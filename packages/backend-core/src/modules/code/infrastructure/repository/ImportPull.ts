import { hash } from 'node:crypto';
import { validGithubDestination, validTaskBranch } from '@gaia-framework/action-executor-core/checkout';
import { allowedPath, requireCode, type Grant, type Task } from '../../domain/Session.js';
import type { GitHubApi } from './GithubPullRequest.js';

const maxFiles = 30;
const maxBlob = 128 * 1024;
const maxBytes = 1024 * 1024;
const invalid = 'GitHub could not verify the complete pull request. Refresh and try again.';
const unsupported = 'Only regular UTF-8 files without renames or mode changes can be imported.';
const tooLarge = 'Import at most 30 files, 128 KiB per file and 1 MiB in total.';
type Blob = { sha: string; size: number };
type Entry = Blob & { path: string; type: string; mode: string };
type FileChange = { path: string; before?: Blob; after?: Blob };
type Side = { ref?: string; sha?: string; repo?: { full_name?: string } };

function isSha(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
}

async function inspect(api: GitHubApi, number: number, repository: string, branch: string, base: string) {
  const pr = await api('/pulls/' + number);
  const from = pr.head as Side | undefined;
  const to = pr.base as Side | undefined;
  const sameRepo = (side?: Side) => typeof side?.repo?.full_name === 'string' &&
    side.repo.full_name.toLowerCase() === repository.toLowerCase();
  requireCode(pr.number === number && pr.state === 'open' && pr.merged === false &&
    sameRepo(from) && sameRepo(to), 'Choose an open pull request within the approved repository.', 409);
  requireCode(to?.sha === base && to.ref === branch && isSha(from?.sha) && validTaskBranch(from.ref, branch),
    'The pull request must target this checkout’s exact starting branch and revision.', 409);
  const count = pr.changed_files;
  requireCode(typeof count === 'number' && Number.isSafeInteger(count) && count > 0, invalid, 409);
  requireCode(count <= maxFiles, tooLarge, 413);
  return { head: from.sha, ref: from.ref, count };
}

async function tree(api: GitHubApi, sha: string) {
  const commit = await api('/git/commits/' + sha);
  const root = (commit.tree as { sha?: string } | undefined)?.sha;
  requireCode(commit.sha === sha && isSha(root), invalid, 409);
  const result = await api('/git/trees/' + root + '?recursive=1');
  requireCode(result.sha === root && result.truncated === false && Array.isArray(result.tree), invalid, 409);
  const entries = new Map<string, Entry>();
  for (const entry of result.tree as Entry[]) {
    requireCode(typeof entry?.path === 'string' && isSha(entry.sha), invalid, 409);
    const key = entry.path.normalize().toLowerCase();
    requireCode(!entries.has(key), 'Ambiguous paths in this repository.', 409);
    entries.set(key, entry);
  }
  return entries;
}

function regular(entries: Map<string, Entry>, path: string) {
  const entry = entries.get(path.normalize().toLowerCase());
  if (!entry) return undefined;
  requireCode(entry.path === path && entry.type === 'blob' && entry.mode === '100644', unsupported, 409);
  requireCode(Number.isSafeInteger(entry.size) && entry.size >= 0, invalid, 409);
  requireCode(entry.size <= maxBlob, tooLarge, 413);
  return entry;
}

function checkPath(path: string) {
  // Prevent aliases on case-insensitive hosts and changes to Git hooks, filters or automation.
  requireCode(allowedPath(path) && !/^\.github\/workflows\//i.test(path), 'Unsupported import path.', 403);
  for (const part of path.split('/')) {
    requireCode(!/[. ]$|[~"*?<>|]/.test(part) && !/^\.(?:gitmodules|gitattributes)$/i.test(part) &&
      !/^(?:aux|prn|con|nul|lpt[0-9]|com[0-9])(?:\.|$)/i.test(part), 'Unsupported import path.', 403);
  }
}

function changes(before: Map<string, Entry>, after: Map<string, Entry>) {
  const files = new Map<string, FileChange>();
  let bytes = 0;
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(key);
    const next = after.get(key);
    if (old && next) {
      requireCode(old.path === next.path && old.type === next.type && old.mode === next.mode, unsupported, 409);
      if (old.sha === next.sha) continue;
    }
    const entry = next ?? old!;
    if (entry.type === 'tree' && entry.mode === '040000') continue;
    const path = entry.path;
    checkPath(path);
    const file = { path, before: regular(before, path), after: regular(after, path) };
    bytes += Math.max(file.before?.size ?? 0, file.after?.size ?? 0);
    requireCode(bytes <= maxBytes && files.size < maxFiles, tooLarge, 413);
    files.set(path, file);
  }
  return files;
}

async function compare(api: GitHubApi, base: string, head: string, count: number) {
  // GitHub's PR diff uses the merge base. Applying it to a newer checkout could undo unrelated work.
  const result = await api('/compare/' + base + '...' + head + '?per_page=1');
  const ancestor = result.merge_base_commit as { sha?: string } | undefined;
  requireCode(ancestor?.sha === base && result.status === 'ahead', 'Update the PR branch from this base first.', 409);
  requireCode(Array.isArray(result.files) && result.files.length === count, invalid, 409);
  const files = changes(await tree(api, base), await tree(api, head));
  requireCode(files.size === count, invalid, 409);
  const ordered: FileChange[] = [];
  for (const row of result.files) {
    const file = files.get(row?.filename);
    requireCode(file && !row.previous_filename && row.sha === (file.after ?? file.before)?.sha, invalid, 409);
    const status = file.before ? 'modified' : 'added';
    requireCode(row.status === (file.after ? status : 'removed'), unsupported, 409);
    ordered.push(file);
    files.delete(file.path);
  }
  return ordered;
}

async function readText(api: GitHubApi, blob: Blob) {
  const result = await api('/git/blobs/' + blob.sha);
  requireCode(result.sha === blob.sha && result.encoding === 'base64' && result.size === blob.size &&
    typeof result.content === 'string' && result.content.length <= maxBlob * 2, invalid, 409);
  const encoded = result.content.replaceAll(/[\r\n]/g, '');
  const bytes = Buffer.from(encoded, 'base64');
  // Git blob object IDs use the Git wire header and SHA-1, not the bare file digest.
  const id = hash('sha1', Buffer.concat([Buffer.from('blob ' + bytes.length + '\0'), bytes]), 'hex');
  requireCode(bytes.length === blob.size && bytes.toString('base64') === encoded && id === blob.sha, invalid, 409);
  const text = bytes.toString('utf8');
  requireCode(!text.includes('\0') && Buffer.from(text).equals(bytes), unsupported, 409);
  return text;
}

/** Read-only. A preview passes an empty head, application must re-read using the reviewed head. */
export async function importPull(api: GitHubApi, task: Task, grant: Grant, number: number, head: string) {
  const repository = grant.github?.repository;
  const base = task.base;
  requireCode(validGithubDestination(repository) && task.targetId === grant.id &&
    grant.users.length === 1 && grant.users[0] === task.owner && !grant.publish, 'Unapproved repository.', 403);
  requireCode(isSha(base) && (!task.baseBranch || task.baseBranch === grant.branch), 'Checkout unavailable.', 409);
  requireCode(Number.isSafeInteger(number) && number > 0 && (head === '' || isSha(head)), 'Invalid PR number or head.', 422);
  const pull = await inspect(api, number, repository, grant.branch, base);
  requireCode(!head || pull.head === head, 'The PR changed since preview. Review it again.', 409);
  const files = [];
  for (const file of await compare(api, base, pull.head, pull.count)) {
    if (file.before) await readText(api, file.before);
    const content = file.after ? await readText(api, file.after) : '';
    files.push({ path: file.path, content, remove: !file.after, revision: file.before?.sha ?? 'new' });
  }
  const current = await inspect(api, number, repository, grant.branch, base);
  requireCode(current.head === pull.head && current.ref === pull.ref && current.count === pull.count,
    'The PR changed during import. Review it again.', 409);
  return { head: pull.head, files };
}
