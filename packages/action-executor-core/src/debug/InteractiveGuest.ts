import { spawn } from 'node:child_process';
import { hostExecutable } from '../runtime/HostExecutable.js';
import { CodeError, runtimeEnv } from './Guard.js';

export const interactiveIdleSeconds = 30 * 60;

// Keep the foreground container tied to the lease owner. EOF handles normal shutdown.
// The guest also exits if the Docker client survives a backend crash or a broken pipe.
const guard = String.raw`
  const deadline = setTimeout(() => process.exit(0), 90_000);
  process.stdin.on('data', () => deadline.refresh());
  process.stdin.on('end', () => process.exit(0));
  process.stdin.on('error', () => process.exit(0));
  process.stdout.write('ready\n');
`;

export function startInteractiveGuest(
  sandbox: string[],
  image: string,
  signal: AbortSignal | undefined,
  onLost: () => void,
): Promise<() => void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(
      hostExecutable('docker'),
      ['run', '--init', '--rm', '-i', ...sandbox, '--entrypoint', 'node', image, '-e', guard],
      { windowsHide: true, env: runtimeEnv() },
    );
    let ready = false;
    let closed = false;
    let heartbeat: NodeJS.Timeout | undefined;
    const launch = setTimeout(lost, 42_000);

    function stop() {
      if (closed) return;
      closed = true;
      clearTimeout(launch);
      clearInterval(heartbeat);
      signal?.removeEventListener('abort', stop);
      child.stdin.end();
      if (!ready) {
        child.kill();
        reject(signal?.reason ?? new CodeError(503, 'The interactive guest could not start.'));
      }
    }

    function lost() {
      if (closed) return;
      stop();
      if (ready) onLost();
    }

    signal?.addEventListener('abort', stop, { once: true });
    child.on('error', lost);
    child.on('exit', lost);
    child.stdin.on('error', lost);
    child.stderr.resume();
    let banner = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (closed || ready) return;
      banner += chunk;
      if (!'ready\n'.startsWith(banner)) return lost();
      if (banner !== 'ready\n') return;
      ready = true;
      clearTimeout(launch);
      heartbeat = setInterval(() => {
        if (!child.stdin.writable || child.stdin.writableLength) return lost();
        child.stdin.write('.');
      }, 20_000);
      heartbeat.unref();
      resolve(stop);
    });
  });
}
