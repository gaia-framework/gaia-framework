import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, chmod, rm, writeFile, lstat, realpath, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const runtimeDirectory = '/run/gaia-display';

/** A workload-owned display. No network listener, management authority or host display. */
export class PrivateX11Display {
  private child?: ChildProcess;
  private directory?: string;
  private environment?: NodeJS.ProcessEnv;
  private closed?: Promise<void>;
  private stopPromise?: Promise<void>;
  private failed = false;
  private stopping = false;

  constructor(private readonly unexpectedExit: () => void) { }

  async start(): Promise<NodeJS.ProcessEnv> {
    if (this.directory || this.stopping) throw new Error('Private display is not startable');
    try {
      await this.prepareAuthority();
      this.launch();
      await this.waitUntilReady();
      return { DISPLAY: ':99', XAUTHORITY: join(this.directory!, 'authority'), GAIA_DISPLAY_BACKEND: 'x11' };
    } catch {
      await this.stop();
      throw new Error('Private workload display is unavailable');
    }
  }

  stop(): Promise<void> {
    this.stopPromise ??= this.stopDisplay();
    return this.stopPromise;
  }

  private async prepareAuthority(): Promise<void> {
    await verifyRuntimeDirectory();
    this.directory = await mkdtemp(join(runtimeDirectory, 'session-'));
    await chmod(this.directory, 0o700);
    const authority = join(this.directory, 'authority');
    await writeFile(authority, '', { flag: 'wx', mode: 0o600 });
    await execute('/usr/bin/xauth', ['-f', authority, 'add', ':99', 'MIT-MAGIC-COOKIE-1', randomBytes(16).toString('hex')],
      { timeout: 5000, maxBuffer: 4096 });
    this.environment = { ...process.env, DISPLAY: ':99', XAUTHORITY: authority };
  }

  private launch(): void {
    const child = spawn('/usr/bin/Xvfb', [':99', '-screen', '0', '1280x800x24', '-nolisten', 'tcp',
      '-auth', join(this.directory!, 'authority'), '-noreset'], { env: this.environment, stdio: 'ignore' });
    this.child = child;
    this.closed = new Promise<void>(resolve => {
      child.once('error', () => { this.failed = true; });
      child.once('close', () => {
        this.failed = true;
        resolve();
        if (!this.stopping) this.unexpectedExit();
      });
    });
  }

  private async waitUntilReady(): Promise<void> {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (this.failed || this.stopping) throw new Error('Private display stopped during startup');
      try {
        await execute('/usr/bin/xset', ['-display', ':99', 'q'], { env: this.environment, timeout: 500, maxBuffer: 16384 });
        if (this.failed || this.stopping) throw new Error('Private display stopped during readiness');
        return;
      } catch { await delay(50); }
    }
    throw new Error('Private display readiness timed out');
  }

  private async stopDisplay(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    let forced = false;
    if (child && this.closed) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      const timer = setTimeout(() => {
        forced = true;
        child.kill('SIGKILL');
      }, 5000);
      try { await this.closed; } finally { clearTimeout(timer); }
    }
    if (this.directory) await rm(this.directory, { recursive: true, force: true });
    if (forced) throw new Error('Private display did not stop normally');
  }
}

async function verifyRuntimeDirectory(): Promise<void> {
  const info = await lstat(runtimeDirectory);
  if (!info.isDirectory() || (info.mode & 0o777) !== 0o700 || typeof process.getuid !== 'function'
    || info.uid !== process.getuid() || await realpath(runtimeDirectory) !== runtimeDirectory
    || (await statfs(runtimeDirectory)).type !== 0x01021994) throw new Error('Private display requires its owned volatile mount');
}
