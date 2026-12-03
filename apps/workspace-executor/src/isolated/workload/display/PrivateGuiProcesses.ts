import { execFile } from 'node:child_process';

export class PrivateGuiExitUnconfirmedError extends Error {
  constructor() { super('Private GUI process exit is unconfirmed'); }
}

export interface PrivateDisplayProcess {
  /** A normal rejection also certifies that the launched child has closed. */
  execute(file: string, args: string[], signal: AbortSignal): Promise<Buffer>;
}
export interface PrivateGuiChild {
  on(event: 'error', listener: (error: Error) => void): this;
  once(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  kill(signal: NodeJS.Signals): boolean;
}
export type PrivateGuiLaunch = (file: string, args: string[], environment: NodeJS.ProcessEnv,
  result: (error: Error | null, stdout: Buffer) => void) => PrivateGuiChild;
export interface PrivateGuiTimers { schedule(callback: () => void, milliseconds: number): () => void }

const timers: PrivateGuiTimers = {
  schedule(callback, milliseconds) {
    const timer = setTimeout(callback, milliseconds);
    return () => clearTimeout(timer);
  }
};
const launch: PrivateGuiLaunch = (file, args, env, result) => execFile(file, args,
  { env, maxBuffer: 4 * 1024 * 1024, encoding: 'buffer' }, (error, stdout) => result(error, stdout));

/** execFile's callback/error may precede exit. Only close can establish an ordinary result. */
export class PrivateGuiProcesses implements PrivateDisplayProcess {
  private unavailable = false;
  private active = false;

  constructor(private readonly launcher: PrivateGuiLaunch = launch, private readonly clock: PrivateGuiTimers = timers,
    private readonly environment: () => NodeJS.ProcessEnv = privateDisplayEnvironment) { }

  async execute(file: string, args: string[], signal: AbortSignal): Promise<Buffer> {
    signal.throwIfAborted();
    if (this.unavailable) throw new PrivateGuiExitUnconfirmedError();
    if (this.active) throw new Error('Private GUI process already active');
    const environment = this.environment();
    this.active = true;
    try {
      return await new ChildClosure(this.launcher, this.clock, () => { this.unavailable = true; })
        .execute(file, args, environment, signal);
    } finally { this.active = false; }
  }
}

class ChildClosure {
  private child?: PrivateGuiChild;
  private closed = false;
  private settled = false;
  private terminating = false;
  private resultError?: Error;
  private output?: Buffer;
  private readonly cancellations: Array<() => void> = [];

  constructor(private readonly launcher: PrivateGuiLaunch, private readonly clock: PrivateGuiTimers,
    private readonly unconfirmed: () => void) { }

  execute(file: string, args: string[], environment: NodeJS.ProcessEnv, signal: AbortSignal): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      // A synchronous launch throw creates no child. Spawn/error callbacks never settle this promise.
      this.child = this.launcher(file, args, environment, (error, stdout) => {
        this.resultError ??= error ?? undefined;
        this.output = stdout;
        if (error) this.terminate(reject);
      });
      this.child.on('error', error => this.fail(error, reject));
      this.child.once('close', (code, exitSignal) => this.confirmClose(code, exitSignal, resolve, reject));
      this.watchCancellation(signal, reject);
    });
  }

  private confirmClose(code: number | null, signal: NodeJS.Signals | null,
    resolve: (value: Buffer) => void, reject: (error: Error) => void): void {
    this.closed = true;
    this.clear();
    if (this.settled) return;
    this.settled = true;
    const error = this.resultError ?? closeError(code, signal, this.output);
    if (error) reject(error); else resolve(this.output!);
  }

  private watchCancellation(signal: AbortSignal, reject: (error: Error) => void): void {
    const abort = () => this.fail(new Error('Private GUI process cancelled'), reject);
    signal.addEventListener('abort', abort, { once: true });
    this.cancellations.push(() => signal.removeEventListener('abort', abort));
    this.cancellations.push(this.clock.schedule(() => this.fail(new Error('Private GUI process deadline exceeded'), reject), 15_000));
    if (signal.aborted) abort();
  }

  private fail(error: Error, reject: (error: Error) => void): void {
    this.resultError ??= error;
    this.terminate(reject);
  }

  private terminate(reject: (error: Error) => void): void {
    if (this.terminating || this.closed || this.settled) return;
    this.terminating = true;
    this.signal('SIGTERM');
    if (this.closed) return;
    this.cancellations.push(this.clock.schedule(() => {
      this.signal('SIGKILL');
      if (this.closed) return;
      this.cancellations.push(this.clock.schedule(() => this.refuseUnconfirmed(reject), 500));
    }, 500));
  }

  private refuseUnconfirmed(reject: (error: Error) => void): void {
    if (this.closed || this.settled) return;
    this.settled = true;
    this.clear();
    this.unconfirmed();
    reject(new PrivateGuiExitUnconfirmedError());
  }

  private signal(signal: NodeJS.Signals): void { try { this.child?.kill(signal); } catch { /* Only close establishes exit. */ } }

  private clear(): void { for (const cancel of this.cancellations.splice(0)) cancel(); }
}

function closeError(code: number | null, signal: NodeJS.Signals | null, output: Buffer | undefined): Error | undefined {
  if (code !== 0 || signal !== null || output === undefined) return new Error('Private GUI process failed');
  return undefined;
}

function privateDisplayEnvironment(): NodeJS.ProcessEnv {
  const authority = process.env.XAUTHORITY;
  if (process.env.DISPLAY !== ':99' || !authority || !/^\/run\/gaia-display\/session-[A-Za-z0-9]+\/authority$/.test(authority)) {
    throw new Error('Private display authority unavailable');
  }
  return { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', DISPLAY: ':99', XAUTHORITY: authority };
}
