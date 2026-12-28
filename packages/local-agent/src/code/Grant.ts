import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, realpath, writeFile, rename, lstat, stat } from 'node:fs/promises';
import { mkdtempSync, realpathSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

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
  debug?: boolean;
  image?: string;
  keyFile: string;
  revision: string;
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

export async function git(cwd: string, args: string[], index?: string, input?: string) {
  const running = promisify(execFile)(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.symlinks=false',
      '-c',
      'core.quotePath=false',
      '-c',
      'core.autocrlf=false',
      '-c',
      'submodule.recurse=false',
      ...args,
    ],
    {
      cwd,
      windowsHide: true,
      timeout: ['worktree', 'update-index', 'read-tree', 'hash-object'].includes(args[0]) ? 120000 : 25000,
      maxBuffer: 24000000,
      encoding: 'buffer',
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        ...commandTempEnv(),
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
        GIT_ALLOW_PROTOCOL: 'file',
        GIT_LITERAL_PATHSPECS: args[0] === 'check-ignore' ? undefined : '1',
        GIT_INDEX_FILE: index,
        GIT_AUTHOR_NAME: 'GAIA Code',
        GIT_AUTHOR_EMAIL: 'code@localhost',
        GIT_COMMITTER_NAME: 'GAIA Code',
        GIT_COMMITTER_EMAIL: 'code@localhost',
      },
    },
  );
  running.child.stdin?.on('error', () => {});
  running.child.stdin?.end(input);
  const { stdout } = await running;
  return stdout.toString();
}

export async function verify(root: string) {
  guard(await canonical(root));
  guard(relative(root, (await git(root, ['rev-parse', '--show-toplevel'])).trim()) === '');
  // Never run a repository-defined clean/smudge program or include inherited configuration.
  const names = (await git(root, ['config', '--local', '--no-includes', '--name-only', '--list'])).split(
    '\n',
  );
  guard(
    !names.some((n) =>
      /^(filter\.|include|core\.worktree|extensions\.worktreeconfig|core\.sparsecheckout|core\.sshcommand)/i.test(
        n,
      ),
    ),
  );
}

type Settings = { grants: Record<string, LocalGrant> };

export async function settings(path: string): Promise<Settings> {
  guard(isAbsolute(path));
  await canonical(dirname(path));
  const info = await lstat(path);
  guard(info.isFile() && info.nlink === 1 && (process.platform === 'win32' || (info.mode & 0o077) === 0));
  return JSON.parse(await readFile(path, 'utf8'));
}

export async function configureCode(
  path: string,
  handle: string,
  input?: Omit<LocalGrant, 'keyFile' | 'revision'>,
) {
  guard(/^[A-Za-z0-9][\w-]{0,62}$/.test(handle) && isAbsolute(path));
  const dir = await canonical(dirname(path));
  const config = await settings(path).catch((e) => {
    if (e.code !== 'ENOENT' || !input) throw e;
    return { grants: {} as Record<string, LocalGrant> };
  });
  if (!input) {
    guard(Object.hasOwn(config.grants, handle));
    delete config.grants[handle];
  } else {
    guard(!Object.hasOwn(config.grants, handle));
    const repository = await canonical(input.repository),
      worktrees = await canonical(input.worktrees);
    guard(
      !within(repository, worktrees) &&
        !within(worktrees, repository) &&
        !within(worktrees, path) &&
        !within(repository, path),
    );
    await verify(repository);
    guard(/^[\w][\w./-]*$/.test(input.branch));
    await git(repository, ['check-ref-format', '--branch', input.branch]);
    await git(repository, ['rev-parse', '--verify', 'refs/heads/' + input.branch + '^{commit}']);
    if (input.check)
      guard(input.check.length <= 4096 && /^[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64}$/.test(input.image ?? ''));
    const revision = randomUUID(),
      keyFile = resolve(dir, handle + '-' + revision + '.key');
    await writeFile(keyFile, randomBytes(32), { mode: 0o600, flag: 'wx' });
    config.grants[handle] = { ...input, repository, worktrees, keyFile, revision };
  }
  const tmp = path + '.' + randomUUID() + '.tmp';
  await writeFile(tmp, JSON.stringify(config, null, 2), { mode: 0o600, flag: 'wx' });
  await rename(tmp, path);
  return config.grants[handle]?.revision;
}
