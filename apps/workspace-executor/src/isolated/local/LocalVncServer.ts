import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

/** VNC sees the display socket and per-run viewer password, never the runner's environment. */
export class LocalVncServer {
  private child?: { process: ChildProcess; uid: number; gid: number };

  async start(password: string | undefined, signal: AbortSignal, failed: () => void): Promise<void> {
    if (!password || !/^[A-Za-z0-9_-]{1,64}$/.test(password)) throw new Error('Missing or invalid desktop password');
    const home = '/home/myuser';
    const { uid, gid } = await stat(home);
    if (!uid || !gid) throw new Error('Missing unprivileged desktop account');
    signal.throwIfAborted();
    const child = spawn('/usr/local/bin/start-x11vnc.sh', [], {
      uid, gid, stdio: ['ignore', 'pipe', 'inherit'], cwd: home,
      env: { PATH: '/usr/bin:/bin', HOME: home, USER: 'myuser', DISPLAY: ':99', VNC_PASSWORD: password }
    });
    this.child = { process: child, uid, gid };
    child.once('exit', () => { if (this.child?.process === child) failed(); });
    const ready = createInterface({ input: child.stdout });
    try {
      const deadline = AbortSignal.any([AbortSignal.timeout(15_000), signal]);
      await once(child, 'spawn');
      for (;;) {
        const [line] = await once(ready, 'line', { signal: deadline });
        if (String(line).trim() === 'PORT=5900') break;
      }
    } finally {
      ready.close();
      child.stdout.resume();
    }
  }

  stop(): void {
    const child = this.child;
    this.child = undefined;
    if (child?.process.pid && child.process.exitCode === null && !child.process.signalCode) {
      // Keep CAP_KILL dropped. Only the desktop account can signal its own process.
      spawnSync('/usr/bin/kill', ['-TERM', String(child.process.pid)], {
        uid: child.uid, gid: child.gid, cwd: '/', env: {}, stdio: 'ignore', timeout: 1000
      });
      // A stuck child must not prevent the container's PID 1 from exiting.
      child.process.stdout?.destroy();
      child.process.unref();
    }
  }
}
