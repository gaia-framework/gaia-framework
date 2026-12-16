import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { z } from 'zod';
import { PreparationBlocked } from './ManifestPatch.js';
import { RegistryBroker } from './RegistryBroker.js';

export type LockName = 'package-lock.json' | 'pnpm-lock.yaml' | 'yarn.lock';
export type SolverInput = { lock: LockName; files: Record<string, string> };
const failure = () =>
  new PreparationBlocked(
    'Isolated resolution failed. Check package conflicts, supported lockfile versions and resolver availability.',
  );
const message = z.union([
  z.strictObject({ id: z.int().positive(), path: z.string().max(512) }),
  z.strictObject({
    lock: z
      .string()
      .min(1)
      .max(4 * 1024 * 1024),
  }),
]);
const imageId = /^(?:[a-z0-9][a-z0-9./:_-]{0,240}@)?sha256:[a-f0-9]{64}$/;

export function dockerOptions(image: string) {
  if (!imageId.test(image))
    throw new PreparationBlocked('Configure the isolated resolver with an immutable image digest.');
  return [
    'run',
    '--pull=never',
    '--rm',
    '--interactive',
    '--init',
    '--network=none',
    '--read-only',
    '--security-opt=no-new-privileges',
    '--cap-drop=ALL',
    '--user=1000:1000',
    '--pids-limit=96',
    '--memory=768m',
    '--memory-swap=768m',
    '--cpus=1.5',
    '--log-driver=none',
    '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=256m,mode=0700,uid=1000,gid=1000',
    image,
  ];
}

/** Never search the working tree or the worker's PATH for a privileged container client. */
function dockerExecutable(): string {
  const candidates = process.platform === 'win32'
    ? [String.raw`C:\Program Files\Docker\Docker\resources\bin\docker.exe`]
    : ['/usr/bin/docker', '/usr/local/bin/docker', '/Applications/Docker.app/Contents/Resources/bin/docker'];
  const executable = candidates.find((file) => existsSync(file));
  if (!executable) throw failure();
  return executable;
}

/** Keep repo data off disk and out of process arguments. Docker receives no host mounts or environment. */
export async function solve(
  input: SolverInput,
  image: string,
  signal: AbortSignal,
  hashes = new Map<string, string>(),
): Promise<string> {
  signal.throwIfAborted();
  const broker = new RegistryBroker(hashes);
  const args = dockerOptions(image);
  const stop = new AbortController();
  const until = AbortSignal.any([signal, stop.signal]);
  const child = spawn(dockerExecutable(), args, {
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
    signal: until,
  });
  child.stdout.setEncoding('utf8');
  try {
    return await new Promise<string>((resolve, reject) => {
      let pending = '';
      let output = '';
      let total = 0;
      let active = 0;
      const fail = () => reject(failure());
      const send = (value: unknown) => child.stdin.write(JSON.stringify(value) + '\n');
      child.once('error', fail);
      child.stdin.once('error', fail);
      child.stdout.once('error', fail);
      child.stdout.on('data', (chunk: string) => {
        total += chunk.length;
        if (until.aborted || total > 9 * 1024 * 1024) return fail();
        const lines = (pending + chunk).split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) {
          const result = parse(line);
          if (!result || output) return fail();
          if ('lock' in result) output = result.lock;
          else {
            active++;
            broker
              .read(result.path, until)
              .then((answer) => {
                active--;
                if (!until.aborted) send({ id: result.id, ...answer });
              })
              .catch(reject);
          }
        }
      });
      child.once('close', (code) => {
        if (code !== 0 || !output || pending || active) return fail();
        resolve(output);
      });
      send(input);
    });
  } finally {
    stop.abort();
    signal.throwIfAborted();
  }
}

function parse(line: string) {
  try {
    return message.safeParse(JSON.parse(line)).data;
  } catch {
    return undefined;
  }
}
