import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import {
  applyGrantChanges,
  canonical,
  currentGrants,
  checkedOutBranch,
  guard,
  validateChecks,
  validateRepository,
  within,
  type LocalGrant,
  type Settings,
} from '../Grant.js';
import { discoverRepositories } from './Discover.js';

export type CodeFolderOptions = {
  folder: string;
  worktrees?: string;
  check?: string;
  image?: string;
  apply?: boolean;
  revoke?: boolean;
  expectedPreview?: string;
};

export type CodeFolderRepository = {
  handle: string;
  label: string;
  repository: string;
  branch: string;
  status: 'available' | 'existing' | 'skipped' | 'granted' | 'revoked';
  owned: boolean;
  revision?: string;
  reason?: string;
  worktrees?: string;
  checkedOutBranch?: string;
};

export type CodeFolderResult = {
  version: 1;
  operation: 'grant' | 'revoke';
  applied: boolean;
  folder: string;
  previewHash: string;
  repositories: CodeFolderRepository[];
};

function digest(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

function identity(repository: string) {
  return process.platform === 'win32' ? repository.toLowerCase() : repository;
}

function handleFor(repository: string) {
  const stem = basename(repository).toLowerCase().replaceAll(/[^a-z0-9_-]+/g, '-').slice(0, 45);
  return 'repo-' + stem + '-' + digest(identity(repository)).slice(0, 12);
}

function labelFor(root: string, repository: string) {
  const name = relative(root, repository).split(sep).join('/') || basename(repository);
  return [...name.replaceAll(/[\p{Cc}\p{Cf}]/gu, ' ').trim()].slice(0, 80).join('') || 'Repository';
}

function managedBy(folder: string, grant: LocalGrant) {
  return grant.folder !== undefined && relative(folder, grant.folder) === '' && within(folder, grant.repository);
}

function existing(folder: string, handle: string, grant: LocalGrant): CodeFolderRepository {
  return {
    handle,
    label: grant.label ?? labelFor(folder, grant.repository),
    repository: grant.repository,
    branch: grant.branch,
    status: 'existing',
    owned: managedBy(folder, grant),
    worktrees: grant.worktrees,
    revision: grant.revision,
  };
}

function toRevoke(folder: string, { grants }: Settings) {
  return Object.keys(grants)
    .sort((left, right) => left.localeCompare(right, 'en'))
    .filter((handle) => managedBy(folder, grants[handle]))
    .map((handle) => existing(folder, handle, grants[handle]));
}

type Plan = {
  path: string;
  folder: string;
  worktrees?: string;
  current: Settings;
};

async function inspect(plan: Plan, repository: string): Promise<CodeFolderRepository> {
  const { path, folder, current, worktrees } = plan;
  const handle = handleFor(repository);
  const label = labelFor(folder, repository);
  const row = { handle, label, repository, branch: '', owned: false };
  try {
    row.branch = await checkedOutBranch(repository);
    await validateRepository(path, repository, row.branch, worktrees);
  } catch {
    return { ...row, status: 'skipped', reason: 'Check repository safety and select a local branch with a commit.' };
  }
  const known = Object.entries(current.grants).find(([, grant]) => relative(grant.repository, repository) === '');
  if (known) {
    const result = existing(folder, known[0], known[1]);
    if (row.branch !== result.branch) {
      result.checkedOutBranch = row.branch;
      result.reason = 'Existing grant kept its approved branch. Currently checked out on ' + row.branch + '.';
    }
    return result;
  }
  if (Object.hasOwn(current.grants, handle)) {
    return { ...row, status: 'skipped', reason: 'The proposed handle is already in use.' };
  }
  return { ...row, status: 'available', worktrees };
}

async function toGrant(plan: Plan) {
  const repositories = await discoverRepositories(plan.folder, plan.worktrees);
  const result: CodeFolderRepository[] = [];
  // Bound concurrent Git processes and retain stable path ordering on all platforms.
  for (let i = 0; i < repositories.length; i += 4) {
    result.push(...await Promise.all(repositories.slice(i, i + 4).map((repo) => inspect(plan, repo))));
  }
  return result;
}

function changesFor(options: CodeFolderOptions, plan: Plan, repositories: CodeFolderRepository[]) {
  if (options.revoke) return repositories.map(({ handle }) => ({ handle }));
  const { folder, worktrees } = plan;
  guard(worktrees);
  return repositories
    .filter(({ status }) => status === 'available')
    .map(({ handle, repository, branch, label }) => ({
      handle,
      input: { repository, worktrees, branch, folder, label, check: options.check, image: options.image },
    }));
}

async function validateFolder(options: CodeFolderOptions) {
  guard(isAbsolute(options.folder));
  const folder = resolve(options.folder);
  guard(folder !== dirname(folder) && !folder.split(sep).some((part) => part.toLowerCase() === '.git'));
  if (options.revoke) {
    guard(options.check === undefined && options.image === undefined);
    return { folder }; // A missing checkout must not prevent revoking its original grants.
  }
  guard(!/[\p{Cc}\p{Cf}]/u.test(folder));
  guard((options.check === undefined) === (options.image === undefined));
  validateChecks(options);
  const worktrees = options.worktrees === undefined ? undefined : await canonical(options.worktrees);
  guard(!options.apply || worktrees);
  guard(!worktrees || !within(worktrees, folder));
  return { folder: await canonical(folder), worktrees };
}

/** A folder authorizes the reviewed snapshot only. Never persist a wildcard or export a repository. */
export async function configureCodeFolder(path: string, options: CodeFolderOptions): Promise<CodeFolderResult> {
  const { folder, worktrees } = await validateFolder(options);
  const current = await currentGrants(path);
  const plan = { path, folder, worktrees, current };
  const operation = options.revoke ? 'revoke' : 'grant';
  const repositories = options.revoke ? toRevoke(folder, current) : await toGrant(plan);
  const previewHash = digest(JSON.stringify({
    path, operation, folder, worktrees, check: options.check, image: options.image, repositories,
  }));
  if (options.expectedPreview !== undefined && options.expectedPreview !== previewHash) {
    throw new Error('Folder selection changed. Review the repositories again before applying.');
  }
  if (options.apply) {
    const grants = await applyGrantChanges(path, current, changesFor(options, plan, repositories));
    for (const row of repositories) {
      if (options.revoke) row.status = 'revoked';
      else if (row.status === 'available') {
        row.revision = grants[row.handle].revision;
        row.status = 'granted';
        row.owned = true;
      }
    }
  }
  return { version: 1, operation, applied: Boolean(options.apply), folder, previewHash, repositories };
}
