import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export interface AutonomousObservation {
  kind: string;
  ordinal?: number;
  count?: number;
  arguments?: unknown;
  stage?: string;
  elapsedMs?: number;
  role?: string;
  workspaceId?: string;
  generation?: number;
  expiresAt?: string;
  observedAt?: string;
}

export interface AutonomousBackendProcessOptions {
  entrypoint?: URL;
  startupTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  environment?: NodeJS.ProcessEnv;
}

type ControlMessage = string | { kind: string; conversationId?: string; ordinal?: number };

export function waitForModelRelease(releases: Map<number, () => void>, ordinal: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const clear = () => {
      releases.delete(ordinal);
      signal?.removeEventListener('abort', abort);
    };
    const abort = () => {
      clear();
      reject(signal?.reason ?? new Error('Model request was aborted'));
    };
    releases.set(ordinal, () => {
      clear();
      resolve();
    });
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}

export class AutonomousBackendProcess {
  readonly observations: AutonomousObservation[] = [];
  termination?: { deliberateCrash: boolean; forced: boolean; exitCode: number | null; signal: NodeJS.Signals | null; startupFailed?: boolean };
  private readonly child: ChildProcess;
  private readonly options: AutonomousBackendProcessOptions;
  private stopping?: Promise<void>;
  private processError?: Error;
  private startupFailed = false;

  constructor(barriers: number[], options: AutonomousBackendProcessOptions = {}) {
    this.options = options;
    this.child = fork(fileURLToPath(options.entrypoint ?? new URL('./AutonomousWorkspaceBackend.ts', import.meta.url)), [], {
      execPath: process.execPath, execArgv: [], windowsHide: true,
      env: { ...process.env, ...options.environment, GAIA_AUTONOMOUS_BARRIERS: barriers.join(',') },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    this.child.on('message', value => {
      if (value && typeof value === 'object' && 'kind' in value && typeof value.kind === 'string') {
        this.observations.push(value as AutonomousObservation);
      }
    });
    this.child.on('error', error => { this.processError = error; });
  }

  async ready(): Promise<void> {
    try {
      await this.waitFor('ready', this.options.startupTimeoutMs ?? 120_000);
    } catch (error) {
      this.startupFailed = true;
      try {
        await this.stop(true);
      } catch (stopError) {
        throw new AggregateError([error, stopError], 'Isolated backend startup failed and its child could not be stopped', { cause: stopError });
      }
      throw error;
    }
  }

  async waitFor(kind: string, timeoutMs = 120_000): Promise<AutonomousObservation> {
    return this.observe(kind, timeoutMs);
  }

  private observe(kind: string, timeoutMs: number, message?: ControlMessage): Promise<AutonomousObservation> {
    if (this.processError) return Promise.reject(this.processError);
    if (this.exited() || !this.child.connected || this.stopping) {
      return Promise.reject(new Error(`Isolated backend is unavailable while waiting for ${kind}`));
    }
    const previous = this.observations.find(item => item.kind === kind);
    if (previous) return Promise.resolve(previous);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const stage = this.observations.filter(item => item.kind === 'qualification-boot-progress').at(-1)?.stage;
        finish(new Error(`Isolated backend timed out waiting for ${kind}${stage ? ` (last boot stage: ${stage})` : ''}`));
      }, timeoutMs);
      const finish = (error?: Error, value?: AutonomousObservation) => {
        clearTimeout(timer);
        this.child.off('message', listener);
        this.child.off('exit', exited);
        this.child.off('disconnect', disconnected);
        this.child.off('error', failed);
        if (error) reject(error);
        else resolve(value!);
      };
      const listener = (value: unknown) => {
        const failureKind = kind === 'seeded' ? 'seed-failed' : kind === 'reconciled' ? 'reconcile-failed'
          : kind === 'paid-budget-drained' ? 'paid-budget-drain-failed' : undefined;
        if (failureKind && value && typeof value === 'object' && 'kind' in value && value.kind === failureKind) {
          finish(new Error(`Isolated backend failed while waiting for ${kind}`));
          return;
        }
        if (value && typeof value === 'object' && 'kind' in value && value.kind === kind) {
          finish(undefined, value as AutonomousObservation);
        }
      };
      const exited = () => finish(new Error('Isolated backend exited before the requested observation'));
      const disconnected = () => finish(new Error('Isolated backend disconnected before the requested observation'));
      const failed = (error: Error) => finish(error);
      this.child.on('message', listener);
      this.child.once('exit', exited);
      this.child.once('disconnect', disconnected);
      this.child.once('error', failed);
      if (message !== undefined) {
        try {
          this.child.send(message, error => { if (error) finish(error); });
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)));
        }
      }
    });
  }

  release(ordinal: number): void {
    if (this.processError) throw this.processError;
    if (!this.child.connected) throw new Error('Isolated backend control channel is closed');
    this.child.send({ kind: 'release', ordinal }, error => { if (error) this.processError = error; });
  }

  async seedHistory(conversationId: string): Promise<void> {
    await this.requestObservation('seeded', { kind: 'seed', conversationId });
  }

  async reconcile(): Promise<void> {
    await this.requestObservation('reconciled', { kind: 'reconcile' });
  }

  async clearBarriers(): Promise<void> {
    await this.requestObservation('barriers-cleared', { kind: 'clear-barriers' });
  }

  async drainPaidBudget(): Promise<void> {
    await this.requestObservation('paid-budget-drained', 'drain-paid-budget');
  }

  private async requestObservation(kind: string, message: ControlMessage): Promise<void> {
    this.observations.splice(0, this.observations.length, ...this.observations.filter(item => item.kind !== kind));
    await this.observe(kind, 120_000, message);
  }

  stop(crash = false): Promise<void> {
    this.stopping ??= this.stopChild(crash);
    return this.stopping;
  }

  private async stopChild(crash: boolean): Promise<void> {
    let forced = crash;
    let crashSignalled = false;
    if (this.exited()) {
      this.recordTermination(crash, forced);
      return;
    }
    const graceMs = this.options.shutdownTimeoutMs ?? 20_000;
    const exited = this.waitForExit(crash ? 5_000 : graceMs + 5_000);
    const timeout = setTimeout(() => {
      forced = true;
      this.child.kill('SIGKILL');
    }, graceMs);
    try {
      if (crash) crashSignalled = this.child.kill('SIGKILL');
      else if (this.child.connected) this.child.send('shutdown', error => {
        if (error) {
          this.processError = error;
          forced = true;
          this.child.kill('SIGKILL');
        }
      });
      else {
        forced = true;
        this.child.kill('SIGKILL');
      }
      await exited;
      if (crash && !this.startupFailed) assert(crashSignalled, 'The deliberate backend crash must send SIGKILL');
      if (!crash && (forced || this.child.exitCode !== 0)) throw new Error('Isolated backend did not shut down gracefully');
    } finally {
      clearTimeout(timeout);
      this.recordTermination(crash, forced);
    }
  }

  private exited(): boolean {
    return this.child.exitCode !== null || this.child.signalCode !== null;
  }

  private waitForExit(timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const exited = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.child.off('exit', exited);
        reject(new Error(`Isolated backend child ${this.child.pid} did not exit after termination`));
      }, timeoutMs);
      this.child.once('exit', exited);
    });
  }

  private recordTermination(deliberateCrash: boolean, forced: boolean): void {
    this.termination = { deliberateCrash, forced, exitCode: this.child.exitCode, signal: this.child.signalCode,
      ...(this.startupFailed ? { startupFailed: true } : {}) };
  }
}
