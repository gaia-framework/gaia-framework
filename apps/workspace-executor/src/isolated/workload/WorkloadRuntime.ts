import { WorkloadActionServer } from './WorkloadActionServer.js';
import { GuiEgressRelay } from './GuiEgressRelay.js';
import { createWorkloadActions } from './createWorkloadActions.js';
import { DesktopCaptureServer } from './display/DesktopCaptureServer.js';
import { PrivateX11Display } from './display/PrivateX11Display.js';
import { PrivateFirefoxBrowser } from './browser/PrivateFirefoxBrowser.js';
import type { ActionBinding } from '../protocol/ActionFrames.js';

interface RuntimeService { start(): Promise<void>; stop(): Promise<void> }
interface RuntimeDisplay { start(): Promise<NodeJS.ProcessEnv>; stop(): Promise<void> }
export interface WorkloadRuntimeComponents { server: RuntimeService; display?: RuntimeDisplay; browser?: RuntimeService; relay?: RuntimeService; captures?: RuntimeService[] }
export interface WorkloadRuntimeFactory {
  create(binding: ActionBinding, gui: boolean, browser: boolean, unavailable: () => void): WorkloadRuntimeComponents;
  markFailed(): void;
}
const factory: WorkloadRuntimeFactory = {
  create(binding, gui, browser, unavailable) {
    return { server: new WorkloadActionServer('/run/gaia-action/action.sock', binding, '/workspace', createWorkloadActions(gui, unavailable), gui),
      ...(gui ? { display: new PrivateX11Display(unavailable), captures: ([12, 30, 60] as const).flatMap(fps => [new DesktopCaptureServer(fps), new DesktopCaptureServer(fps, true)]), relay: new GuiEgressRelay(binding, browser) } : {}),
      ...(browser ? { browser: new PrivateFirefoxBrowser(unavailable) } : {}) };
  },
  markFailed() { process.exitCode = 1; },
};

/** Start and drain the optional display together with its private action endpoint. */
export class WorkloadRuntime {
  private readonly server: RuntimeService;
  private readonly display?: RuntimeDisplay;
  private readonly captures: RuntimeService[];
  private readonly browser?: RuntimeService;
  private readonly relay?: RuntimeService;
  private startPromise?: Promise<void>;
  private stopPromise?: Promise<void>;
  private stopping = false;

  constructor(binding: ActionBinding, gui: boolean, browser = false, private readonly composition: WorkloadRuntimeFactory = factory) {
    if (browser && !gui) throw new Error('Private browser requires a GUI workload');
    const components = composition.create(binding, gui, browser, () => this.fail());
    this.captures = components.captures ?? [];
    this.server = components.server;
    this.display = components.display;
    this.browser = components.browser;
    this.relay = components.relay;
  }

  start(): Promise<void> {
    if (this.startPromise || this.stopping) throw new Error('Workload runtime is not startable');
    this.startPromise = this.startRuntime();
    return this.startPromise;
  }

  stop(): Promise<void> {
    this.stopping = true;
    this.stopPromise ??= this.stopRuntime();
    return this.stopPromise;
  }

  private async startRuntime(): Promise<void> {
    try {
      await this.relay?.start();
      if (this.stopping) return;
      if (this.display) Object.assign(process.env, await this.display.start());
      if (this.stopping) return;
      await this.browser?.start();
      if (this.stopping) return;
      for (const capture of this.captures) {
        await capture.start();
        if (this.stopping) return;
      }
      await this.server.start();
      if (!this.stopping) console.log('Isolated workload action service ready');
    } catch (error) {
      const cleanupErrors: unknown[] = [];
      try { await this.closeServices(); } catch (error_) { cleanupErrors.push(error_); }
      if (cleanupErrors.length) throw new AggregateError([error, ...cleanupErrors], 'Original workload startup and cleanup failed', { cause: error });
      throw error;
    }
  }

  private async stopRuntime(): Promise<void> {
    await this.startPromise?.catch(() => {});
    await this.closeServices();
  }

  private async closeServices(): Promise<void> {
    const errors: unknown[] = [];
    for (const service of [this.server, ...this.captures, this.browser, this.display, this.relay]) {
      try { await service?.stop(); } catch (error) { errors.push(error); }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, 'Original workload cleanup failed', { cause: errors[0] });
  }

  private fail(): void {
    if (this.stopping) return;
    this.composition.markFailed();
    // Never await this from an action handler: server.stop waits for that handler to return.
    void this.stop().catch(() => this.composition.markFailed());
  }
}
