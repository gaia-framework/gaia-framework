import { gitTransferTimeoutMs, hostExecutable, validGithubDestination } from '@gaia-framework/action-executor-core/checkout';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, realpath, writeFile, rename, lstat, stat, unlink, type FileHandle } from 'node:fs/promises';
import { mkdtempSync, realpathSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isDeepStrictEqual, promisify } from 'node:util';
import { withLease } from './Lease.js';

export function guard(ok: unknown): asserts ok {
  if (!ok) throw new Error('Code access denied. Check repository, branch and local grant.');
}

export function within(root: string, file: string) {
  const name = relative(root, file);
  return name !== '..' && !name.startsWith('..' + sep) && !isAbsolute(name);
}

export async function canonical(folder: string) {
  const actual = await realpath(folder);
  guard(isAbsolute(folder) && relative(resolve(folder), actual) === '' && (await stat(actual)).isDirectory());
  return actual;
}

export type LocalGrant = {
  repository: string;
  worktrees: string;
  branch: string;
  check?: string;
  githubRepository?: string;
  debug?: boolean;
  image?: string;
  keyFile: string;
  revision: string;
  folder?: string;
  label?: string;
};

let commandScratch: string | undefined;

// Git and Docker launch frequently. Allocate a private directory once per agent process,
// including for Git for Windows, which may consult either spelling of the temp variable.
export function commandTempEnv() {
  if (!commandScratch) {
    const root = tmpdir();
    guard(isAbsolute(root));
    const scratch = mkdtempSync(join(realpathSync(root), 'gaia-code-'));
    process.once('exit', () => {
      try {
        rmdirSync(scratch);
      } catch {
        // Never recursively remove leftovers that a child process may still be using.
      }
    });
    commandScratch = scratch;
  }
  return { TMPDIR: commandScratch, TEMP: commandScratch, TMP: commandScratch };
}

function gitTimeout(command: string) {
  if (command === 'index-pack' || command === 'pack-objects') return gitTransferTimeoutMs;
  return ['worktree', 'update-index', 'read-tree', 'hash-object'].includes(command) ? 120000 : 25000;
}

function gitInvocation(cwd: string, args: string[], index?: string) {
  const checkingIgnore = args[0] === 'check-ignore' || (args[0]?.startsWith('--git-dir=') && args[2] === 'check-ignore');
  const command = args[0] === '--no-replace-objects' ? args[1] : args[0];
  return {
    argv: [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.symlinks=false',
      // A long tracked path plus the task UUID can exceed MAX_PATH.
      ...(process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : []),
      '-c',
      'core.quotePath=false',
      '-c',
      'core.autocrlf=false',
      '-c',
      'submodule.recurse=false',
      ...args,
    ],
    options: {
      cwd,
      windowsHide: true,
      timeout: gitTimeout(command),
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        ...commandTempEnv(),
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        // Pin every read and checkout to the same real objects as pack verification.
        GIT_NO_REPLACE_OBJECTS: '1',
        GIT_TERMINAL_PROMPT: '0',
        GIT_ALLOW_PROTOCOL: 'file',
        GIT_LITERAL_PATHSPECS: checkingIgnore ? undefined : '1',
        GIT_INDEX_FILE: index,
        GIT_AUTHOR_NAME: 'GAIA Code',
        GIT_AUTHOR_EMAIL: 'code@localhost',
        GIT_COMMITTER_NAME: 'GAIA Code',
        GIT_COMMITTER_EMAIL: 'code@localhost',
      },
    },
  };
}

export async function git(cwd: string, args: string[], index?: string, input?: string | Buffer) {
  const { argv, options } = gitInvocation(cwd, args, index);
  const running = promisify(execFile)(hostExecutable('git', cwd), argv, { ...options, maxBuffer: 24000000, encoding: 'buffer' });
  running.child.stdin?.on('error', () => {});
  running.child.stdin?.end(input);
  const { stdout } = await running;
  return stdout.toString();
}

// An aborted child can emit error before its pipes close. Keep the checkout
// lease and scratch descriptor until Git has actually exited.
function packProcess(cwd: string, args: string[], signal?: AbortSignal, output?: FileHandle) {
  signal?.throwIfAborted();
  const { argv, options } = gitInvocation(cwd, args);
  const child = spawn(hostExecutable('git', cwd), argv, {
    ...options, signal, stdio: ['pipe', output?.fd ?? 'ignore', 'ignore'],
  });
  const closed = new Promise<void>((resolve, reject) => {
    let failure: Error | undefined;
    child.once('error', error => { failure = error; });
    child.once('close', status => {
      if (failure || status !== 0) reject(failure ?? new Error('Git pack operation failed'));
      else resolve();
    });
  });
  return { child, closed };
}

export async function indexGithubPack(cwd: string, input: Readable, signal?: AbortSignal) {
  const { child, closed } = packProcess(cwd, ['--no-replace-objects', 'index-pack', '--stdin', '--strict'], signal);
  const [result, pipe] = await Promise.allSettled([closed, pipeline(input, child.stdin!, { signal })]);
  signal?.throwIfAborted();
  if (result.status === 'rejected') throw result.reason;
  if (pipe.status === 'rejected') throw pipe.reason;
}

/** Export only the reviewed commit range. No credentials, remote URLs or arbitrary refs cross the bridge. */
async function reviewRange(cwd: string, base: string, head: string) {
  guard(/^[a-f0-9]{40}$/.test(base) && /^[a-f0-9]{40}$/.test(head));
  // A second parent would export unreviewed history. Check before making a pack,
  // even though the receiving server independently checks the imported objects.
  const output = await git(cwd, ['--no-replace-objects', 'rev-list', '--parents', '--max-count=257', head, '^' + base]);
  const commits = output.trim().split(/\r?\n/);
  guard(commits.length <= 256);
  let expected = head;
  for (const line of commits) {
    const [sha, parent, other] = line.split(' ');
    guard(sha === expected && parent && !other);
    expected = parent;
  }
  guard(expected === base);
  return head + '\n^' + base + '\n';
}

const packArgs = ['--no-replace-objects', 'pack-objects', '--stdout', '--revs', '--no-reuse-delta'];

/** Write directly to a private scratch descriptor. Neither the pack nor stderr is buffered by Node. */
export async function packReviewToFile(cwd: string, base: string, head: string, output: FileHandle, signal?: AbortSignal) {
  const range = await reviewRange(cwd, base, head);
  const { child, closed } = packProcess(cwd, [...packArgs, '--threads=1', '--window-memory=16m'], signal, output);
  child.stdin?.on('error', () => {});
  child.stdin?.end(range);
  await closed;
  signal?.throwIfAborted();
}

// Preview the user's existing checkout with its line-ending policy. Read only this
// setting. Never load inherited filters, hooks or config includes into status.
export async function sourceLineEndings(cwd: string) {
  const { PATH, SystemRoot, HOME, USERPROFILE, XDG_CONFIG_HOME, PROGRAMDATA } = process.env;
  const { stdout } = await promisify(execFile)(
    hostExecutable('git', cwd),
    ['config', '--no-includes', '--get', '--default', 'false', '--type=bool-or-str', 'core.autocrlf'],
    {
      cwd,
      env: { PATH, SystemRoot, HOME, USERPROFILE, XDG_CONFIG_HOME, PROGRAMDATA, GIT_TERMINAL_PROMPT: '0' },
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 1024,
    },
  );
  const value = stdout.trim().toLowerCase();
  return value === 'true' || value === 'input' ? value : 'false';
}

export async function verify(root: string, withHead = false) {
  await canonical(root);
  // Bind the checkout location and HEAD in one Git invocation. An unborn
  // source branch is allowed here, but an attached worktree needs a HEAD.
  const [location, config, replacements] = await Promise.all([
    git(root, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir',
      ...(withHead ? ['HEAD', '--symbolic-full-name', 'HEAD'] : [])]),
    git(root, ['config', '--local', '--no-includes', '--name-only', '--list']),
    // The source and its linked worktrees share refs. Refuse a source whose
    // normal Git view would disagree with the objects used by the agent.
    withHead ? '' : git(root, ['for-each-ref', '--count=1', '--format=%(refname)', 'refs/replace/']),
  ]);
  guard(!replacements);
  const [top, common, head, branch, extra] = location.trimEnd().split(/\r?\n/);
  guard(common && !extra && relative(root, top) === '');
  // Never run a repository-defined clean/smudge program or include inherited configuration.
  const names = config.split('\n');
  guard(
    !names.some((n) =>
      /^(filter\.|include|core\.worktree|extensions\.worktreeconfig|core\.sparsecheckout|core\.sshcommand)/i.test(
        n,
      ),
    ),
  );
  return { common: await realpath(common), head, branch };
}

export type Settings = { grants: Record<string, LocalGrant> };

export async function settings(path: string): Promise<Settings> {
  guard(isAbsolute(path));
  await canonical(dirname(path));
  const info = await lstat(path);
  guard(info.isFile() && info.nlink === 1 && (process.platform === 'win32' || (info.mode & 0o077) === 0));
  return JSON.parse(await readFile(path, 'utf8'));
}

export type GrantInput = Omit<LocalGrant, 'keyFile' | 'revision'>;

export async function currentGrants(path: string): Promise<Settings> {
  const config = await settings(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return { grants: {} };
  });
  guard(config.grants && typeof config.grants === 'object' && !Array.isArray(config.grants));
  return config;
}

export function validateChecks(input: Pick<GrantInput, 'check' | 'image'>) {
  if (input.check === undefined) return;
  guard(input.check?.trim() && input.check.length <= 4096);
  guard(/^[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64}$/.test(input.image ?? ''));
}

export async function checkedOutBranch(repository: string) {
  const marker = join(repository, '.git');
  guard((await lstat(marker)).isDirectory());
  await canonical(marker);
  for (const name of ['HEAD', 'config']) guard((await lstat(join(marker, name))).isFile());
  return (await git(repository, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).trim();
}

export async function validateRepository(path: string, repository: string, branch: string, worktrees?: string) {
  guard(!within(repository, path));
  if (worktrees) guard(!within(repository, worktrees) && !within(worktrees, repository) && !within(worktrees, path));
  await verify(repository);
  guard(/^\w[\w./-]*$/.test(branch));
  await git(repository, ['check-ref-format', '--branch', branch]);
  await git(repository, ['rev-parse', '--verify', 'refs/heads/' + branch + '^{commit}']);
}

type GrantChange = { handle: string; input?: GrantInput };

async function addGrant(path: string, handle: string, input: GrantInput, created: string[]) {
  const repository = await canonical(input.repository);
  const worktrees = await canonical(input.worktrees);
  if (input.folder !== undefined) {
    guard(within(input.folder, repository) && !input.debug && input.githubRepository === undefined);
    guard((await checkedOutBranch(repository)) === input.branch);
  }
  await validateRepository(path, repository, input.branch, worktrees);
  if (input.githubRepository !== undefined) guard(input.check?.trim() && validGithubDestination(input.githubRepository));
  validateChecks(input);
  const revision = randomUUID();
  const keyFile = resolve(dirname(path), handle + '-' + revision + '.key');
  await writeFile(keyFile, randomBytes(32), { mode: 0o600, flag: 'wx' });
  created.push(keyFile);
  return { ...input, repository, worktrees, keyFile, revision };
}

async function persistGrants(path: string, config: Settings, changes: GrantChange[]) {
  const created: string[] = [];
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    for (const { handle, input } of changes) {
      guard(/^[A-Za-z0-9][\w-]{0,62}$/.test(handle));
      if (input) {
        guard(!Object.hasOwn(config.grants, handle));
        config.grants[handle] = await addGrant(path, handle, input, created);
      } else {
        guard(Object.hasOwn(config.grants, handle));
        delete config.grants[handle];
      }
    }
    await writeFile(tmp, JSON.stringify(config, null, 2), { mode: 0o600, flag: 'wx' });
    created.push(tmp);
    await rename(tmp, path);
  } catch (error) {
    await Promise.allSettled(created.map((file) => unlink(file)));
    throw error;
  }
}

/** Write one snapshot for the whole edit. Never overwrite a concurrent grant or revocation. */
export async function applyGrantChanges(path: string, before: Settings, changes: GrantChange[]) {
  if (changes.length === 0) return before.grants;
  return withLease(path + '.edit.lock', undefined, async () => {
    const config = await currentGrants(path);
    guard(isDeepStrictEqual(config, before));
    await persistGrants(path, config, changes);
    return config.grants;
  });
}

export async function configureCode(
  path: string,
  handle: string,
  input?: Omit<GrantInput, 'folder' | 'label'>,
) {
  guard(!input || (!Object.hasOwn(input, 'folder') && !Object.hasOwn(input, 'label')));
  const current = await currentGrants(path);
  const result = await applyGrantChanges(path, current, [{ handle, input }]);
  return result[handle]?.revision;
}
