import { gitTransferTimeoutMs, hostExecutable } from '@gaia-framework/action-executor-core/checkout';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { isAbsolute } from 'node:path';
import { setImmediate as yieldToIO } from 'node:timers/promises';

export function runtimeEnv(program: string) {
  const temp = tmpdir();
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    ...(isAbsolute(temp) && { TEMP: temp, TMP: temp }),
    LANG: 'C.UTF-8',
  };
  if (program === 'git')
    Object.assign(env, {
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ALLOW_PROTOCOL: 'file',
      GIT_AUTHOR_NAME: 'GAIA Code',
      GIT_AUTHOR_EMAIL: 'code@localhost',
      GIT_COMMITTER_NAME: 'GAIA Code',
      GIT_COMMITTER_EMAIL: 'code@localhost',
    });
  else
    Object.assign(env, {
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
      APPDATA: process.env.APPDATA,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
    });
  return env;
}

// Windows starts the child synchronously even with execFile. Spread bursts
// over event-loop turns so Stop and status requests can run between launches.
// Only the starts are paced. Already launched commands still run in parallel.
let nextLaunch = Promise.resolve();

export async function command(
  program: 'git' | 'docker',
  args: string[],
  cwd: string,
  input: string | Buffer = '',
  signal?: AbortSignal,
  indexFile?: string,
  { githubAuth, allowConflict = false, githubSync }: {
    githubAuth?: string; allowConflict?: boolean; githubSync?: 'download' | 'pack';
  } = {},
) {
  signal?.throwIfAborted();
  if (process.platform === 'win32') {
    const ready = nextLaunch;
    nextLaunch = ready.then(() => yieldToIO());
    await ready;
    signal?.throwIfAborted();
  }
  const env = runtimeEnv(program);
  if (indexFile) env.GIT_INDEX_FILE = indexFile;
  if (githubAuth && program === 'git') {
    env.GIT_ALLOW_PROTOCOL = 'https';
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraHeader';
    env.GIT_CONFIG_VALUE_0 = 'Authorization: ' + githubAuth;
  }
  // A local metadata command can name a file "fetch" or "push" after --.
  const names = args.includes('--') ? args.slice(0, args.indexOf('--')) : args;
  const bulk = githubSync || names.some(arg => arg === 'clone' || arg === 'fetch' || arg === 'push');
  const gitTimeout = bulk ? gitTransferTimeoutMs : 30_000;
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      hostExecutable(program, cwd),
      args,
      {
        cwd,
        env,
        signal,
        windowsHide: true,
        timeout: program === 'git' ? gitTimeout : 42000,
        maxBuffer: 24 * 1024 * 1024,
        encoding: 'buffer',
      },
      (err, out) => {
        if (err && !(allowConflict && err.code === 1 && args.includes('merge-tree')))
          return reject(new Error(program + ' operation failed'));
        resolve(out);
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}
