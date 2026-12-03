import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

type ReadGit = (args: readonly string[], cwd: string) => Promise<{ stdout: string }>;
interface Identity { path: string; device: string; inode: string }
export interface ManagedGitRepositoryBinding {
  root: string;
  cwd: string;
  worktree: string;
  gitDirectory: string;
  commonDirectory: string;
  gitArguments: string[];
  identities: Identity[];
  configuration: Identity;
}

/** Bounded repository observations, not an atomic filesystem sandbox. No transport credential is used. */
export async function observeManagedGitRepository(root: string, cwd: string, readGit: ReadGit): Promise<ManagedGitRepositoryBinding> {
  const canonicalRoot = await realpath(root);
  const canonicalCwd = await realpath(cwd);
  assertWithin(canonicalRoot, canonicalCwd);
  const query = async (option: string) => oneLine((await readGit(['rev-parse', '--path-format=absolute', option], canonicalCwd)).stdout);
  if (await query('--is-inside-work-tree') !== 'true' || await query('--is-bare-repository') !== 'false') {
    throw refusal('a non-bare worktree is required');
  }
  const worktree = await canonicalDirectory(canonicalRoot, await query('--show-toplevel'));
  const gitDirectory = await canonicalDirectory(canonicalRoot, await query('--absolute-git-dir'));
  const commonDirectory = await canonicalDirectory(canonicalRoot, await query('--git-common-dir'));
  assertWithin(worktree, canonicalCwd);
  const gitArguments = [`--git-dir=${gitDirectory}`, `--work-tree=${worktree}`];
  const config = oneLine((await readGit([...gitArguments, 'rev-parse', '--path-format=absolute', '--git-path', 'config'], canonicalCwd)).stdout);
  const configuration = await configurationIdentity(canonicalRoot, commonDirectory, config);
  const identities = await Promise.all([...new Set([canonicalRoot, canonicalCwd, worktree, gitDirectory, commonDirectory])].map(directoryIdentity));

  return { root: canonicalRoot, cwd: canonicalCwd, worktree, gitDirectory, commonDirectory, gitArguments, identities, configuration };
}

export async function revalidateManagedGitRepository(binding: ManagedGitRepositoryBinding, readGit: ReadGit): Promise<void> {
  const observed = await observeManagedGitRepository(binding.root, binding.cwd, readGit);
  if (JSON.stringify(observed) !== JSON.stringify(binding)) throw refusal('repository binding changed before mutation');
}

async function canonicalDirectory(root: string, value: string): Promise<string> {
  if (!path.isAbsolute(value)) throw refusal('Git returned a relative repository path');
  assertWithin(root, path.resolve(value));
  const canonical = await realpath(value);
  assertWithin(root, canonical);
  await directoryIdentity(canonical);
  return canonical;
}

async function directoryIdentity(value: string): Promise<Identity> {
  const metadata = await lstat(value, { bigint: true });
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw refusal('repository directory is not canonical');
  return { path: value, device: metadata.dev.toString(), inode: metadata.ino.toString() };
}

async function configurationIdentity(root: string, common: string, value: string): Promise<Identity> {
  if (!path.isAbsolute(value)) throw refusal('Git returned a relative config target');
  const target = path.resolve(value);
  assertWithin(root, target);
  assertWithin(common, target);
  const metadata = await lstat(target, { bigint: true });
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1n || await realpath(target) !== target) {
    throw refusal('local config target is aliased or not a single regular file');
  }

  return { path: target, device: metadata.dev.toString(), inode: metadata.ino.toString() };
}

function assertWithin(root: string, candidate: string): void {
  const relative = path.relative(root, candidate);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw refusal('repository metadata escapes the Workspace root');
  }
}

function oneLine(value: string): string {
  const result = value.replace(/\r?\n$/, '');
  if (!result || /[\r\n\0]/.test(result)) throw refusal('unsupported Git path observation');
  return result; // Preserve legitimate leading/trailing spaces in paths.
}

function refusal(reason: string): Error {
  return new Error(`workspace_git_repository_refused: ${reason}`);
}