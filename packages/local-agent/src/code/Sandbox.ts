import { checkoutCapacity, transferCheckout } from '@gaia-framework/action-executor-core/checkout';
import { commandTempEnv, guard, type LocalGrant } from './Grant.js';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';

export function runtimeEnv(program: string) {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    ...commandTempEnv(),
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

function command(
  program: string,
  args: string[],
  cwd: string,
  input: string | Buffer = '',
  signal?: AbortSignal,
) {
  const env = runtimeEnv(program);
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      program,
      args,
      {
        cwd,
        env,
        signal,
        windowsHide: true,
        timeout: program === 'git' ? 30000 : 42000,
        maxBuffer: 24 * 1024 * 1024,
        encoding: 'buffer',
      },
      (err, out) => (err ? reject(new Error(program + ' operation failed')) : resolve(out)),
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

/** Explicit system access only. Do not forward agent session tokens in the environment. */
export function systemCommand(cwd: string, input: unknown, signal?: AbortSignal) {
  guard(typeof input === 'string' && input.trim().length > 0 && input.length <= 8192 && !input.includes('\0'));
  const win = process.platform === 'win32';
  const program = win ? process.env.SystemRoot + String.raw`\System32\WindowsPowerShell\v1.0\powershell.exe` : '/bin/sh';
  const env = runtimeEnv(program);
  // PowerShell needs executable extensions to resolve commands such as git
  // in the restricted environment. Keep the agent's credentials out of it.
  if (win) env.PATHEXT = '.COM;.EXE;.BAT;.CMD';
  const args = win ? ['-NoProfile', '-NonInteractive', '-Command', input] : ['-c', input];
  return new Promise<{ exitCode: number; output: string }>((resolve, reject) => {
    const child = execFile(program, args, {
      cwd, signal, env, windowsHide: true, timeout: 60000, maxBuffer: 262144, encoding: 'utf8',
    }, (error, stdout, stderr) => {
      if (error && typeof error.code !== 'number') return reject(new Error('Command interrupted or unavailable.'));
      resolve({ exitCode: Number(error?.code ?? 0), output: (stdout + stderr).slice(-16000) });
    });
    child.stdin?.end();
  });
}

export async function runCheck(
  grant: LocalGrant,
  root: string,
  entries: { path: string; mode: string; hash: string }[],
  signal?: AbortSignal,
) {
  if (!grant.check || !grant.image)
    return { name: 'Local checks', output: 'No check authorized on this device.', status: 'failed' };
  const name = 'gaia-local-' + randomUUID();
  const isolation = [
    '--name',
    name,
    '--pull=never',
    '--user',
    '1000:1000',
    '--network',
    'none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--pids-limit=96',
    '--memory=' + (checkoutCapacity() + 384) + 'm',
    '--cpus=1',
    '--tmpfs',
    '/tmp:rw,size=96m',
    '--tmpfs',
    '/work:rw,uid=1000,gid=1000,size=' + checkoutCapacity() + 'm',
    '--workdir',
    '/work',
  ];

  try {
    const bytes = await transferCheckout({
      entries,
      docker: ['run', '--rm', '-i', ...isolation, '--entrypoint', 'node', grant.image],
      root,
      command: grant.check,
      checkHost: 'local',
      signal,
      gitEnv: runtimeEnv('git'),
      dockerEnv: runtimeEnv('docker'),
    });
    const result = JSON.parse(bytes.toString());
    guard(typeof result.output === 'string' && Number.isInteger(result.exitCode));
    return {
      output: result.output.slice(-16000),
      name: grant.check,
      status: result.exitCode === 0 ? 'passed' : 'failed',
    };
  } finally {
    await command('docker', ['rm', '-f', name], root).catch(() => {});
  }
}
