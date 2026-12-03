import { EventEmitter } from 'node:events';
import type { PrivateGuiChild, PrivateGuiLaunch, PrivateGuiTimers } from '../PrivateGuiProcesses.js';

/** Controlled child events, not an OS process or native qualification. */
export class ControlledGuiChild extends EventEmitter implements PrivateGuiChild {
  readonly signals: NodeJS.Signals[] = [];
  closed = false;
  private reported = false;

  constructor(readonly file: string, readonly args: string[], private readonly result: (error: Error | null, bytes: Buffer) => void) { super(); }

  kill(signal: NodeJS.Signals): boolean {
    this.signals.push(signal);
    this.emit('termination', signal);
    return true;
  }

  waitForTermination(): Promise<void> {
    return this.signals.length ? Promise.resolve() : new Promise(resolve => this.once('termination', () => resolve()));
  }

  reportError(error = new Error('AbortError before close')): void {
    this.reportFailure(error);
    this.emit('error', error);
  }

  reportFailure(error = new Error('AbortError before close')): void {
    this.reported = true;
    this.result(error, Buffer.alloc(0));
  }

  reportOutput(bytes: Buffer): void {
    this.reported = true;
    this.result(null, bytes);
  }

  finish(code: number | null = 0, signal: NodeJS.Signals | null = null): void {
    this.closed = true;
    if (!this.reported) {
      this.result(null, Buffer.alloc(0));
    }
    this.emit('close', code, signal);
  }
}

export class ControlledGuiLauncher {
  readonly children: ControlledGuiChild[] = [];
  private readonly waiting = new Map<number, (child: ControlledGuiChild) => void>();
  private disposed = false;
  readonly launch: PrivateGuiLaunch = (file, args, _environment, result) => {
    const child = new ControlledGuiChild(file, [...args], result), index = this.children.length;
    this.children.push(child);
    this.waiting.get(index)?.(child);
    this.waiting.delete(index);
    if (this.disposed) queueMicrotask(() => child.finish(null, 'SIGKILL'));
    return child;
  };

  waitForChild(index: number): Promise<ControlledGuiChild> {
    return this.children[index] ? Promise.resolve(this.children[index]) : new Promise(resolve => this.waiting.set(index, resolve));
  }

  dispose(): void {
    this.disposed = true;
    for (const child of this.children) if (!child.closed) child.finish(null, 'SIGKILL');
  }
}

export class ControlledGuiClock implements PrivateGuiTimers {
  private next = 0;
  private readonly pending = new Map<number, { callback: () => void; milliseconds: number }>();

  schedule(callback: () => void, milliseconds: number): () => void {
    const id = this.next++;
    this.pending.set(id, { callback, milliseconds });
    return () => { this.pending.delete(id); };
  }

  fire(milliseconds: number): void {
    const entry = [...this.pending].find(([, value]) => value.milliseconds === milliseconds);
    if (!entry) throw new Error(`No pending controlled GUI timer at ${milliseconds}`);
    this.pending.delete(entry[0]);
    entry[1].callback();
  }
}

export const controlledDisplayEnvironment = () => ({ DISPLAY: ':99', XAUTHORITY: '/run/gaia-display/session-fixture/authority' });
