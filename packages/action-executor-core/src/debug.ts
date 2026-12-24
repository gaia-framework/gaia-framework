import { randomUUID } from 'node:crypto';
import { Debugger } from './debug/Debugger.js';
import { catalog, launchSettings } from './debug/DebugAdapters.js';
import { docker, requireCode, CodeError } from './debug/Guard.js';
import { checkoutCapacity, transferCheckout, type CheckoutEntry } from './checkout.js';

export { Debugger, CodeError as DebugError };
export { Frames } from './debug/DapChannel.js';
export const adapters = () => catalog().map((item) => item.descriptor);

export type DebugSource = {
  root: string;
  revision: string;
  files: () => Promise<CheckoutEntry[]>;
  tree: () => Promise<string>;
  gitEnv: NodeJS.ProcessEnv;
  dockerEnv: NodeJS.ProcessEnv;
};

const active = new Set<string>();

// Each launch uses a fresh immutable revision, even after a restart or a terminal edit.
export class DebugSession {
  private current?: Debugger;
  private options?: Record<string, unknown>;
  private abort?: AbortController;
  private pending = false;
  private generation = 0;

  get snapshot() {
    return this.current?.snapshot;
  }

  close() {
    this.generation++;
    this.abort?.abort();
    this.current?.close();
  }

  async request(source: DebugSource, input: Record<string, unknown>) {
    requireCode(!this.pending, 'Debugger is busy', 409);
    this.pending = true;
    try {
      if (input.action === 'start' || input.action === 'restart') {
        const restart = input.action === 'restart';
        requireCode(
          restart ? this.options : !this.current || this.current.done,
          'Check current debugger state',
          409,
        );
        const options = restart ? this.options! : input;
        const { runtime } = launchSettings(options);
        const adapter = catalog().find((a) => a.descriptor.id === runtime);
        requireCode(adapter, 'Debugger unavailable', 403);
        const generation = this.generation;
        requireCode((await source.tree()) === source.revision, 'Checkout changed. Reopen the shell.', 409);
        requireCode(this.generation === generation, 'Debugger lease closed', 409);
        this.close();
        requireCode(active.size < 4, 'All debugger slots are occupied', 429);
        const name = 'gaia-debug-' + randomUUID();
        active.add(name);
        const abort = new AbortController();
        this.abort = abort;
        const signal = abort.signal;
        const cleanup = async () => {
          active.delete(name);
          await docker(['rm', '-f', name]).catch(() => undefined);
        };
        try {
          const entries = await source.files();
          requireCode(
            entries.some((entry) => entry.path === options.path) && (await source.tree()) === source.revision,
            'Missing script or stale revision',
            409,
          );
          const capacity = checkoutCapacity();
          await docker(
            [
              'run',
              '--name',
              name,
              '--pull=never',
              '--init',
              '-d',
              '--rm',
              '--user',
              '1000:1000',
              '--network',
              'none',
              '--read-only',
              '--cap-drop=ALL',
              '--security-opt=no-new-privileges',
              '--memory=' + (capacity + 1024) + 'm',
              '--cpus=2',
              '--pids-limit=256',
              '--tmpfs',
              '/tmp:rw,size=512m',
              '--tmpfs',
              '/work:rw,uid=1000,gid=1000,size=' + capacity + 'm',
              ...(['go', 'rust', 'cpp'].includes(runtime)
                ? ['--tmpfs', '/build:rw,exec,nosuid,nodev,uid=1000,gid=1000,size=128m']
                : []),
              '-w',
              '/work',
              '--entrypoint',
              'sleep',
              adapter.image,
              '300',
            ],
            signal,
          ).catch(() => {
            signal.throwIfAborted();
            throw new CodeError(
              503,
              'The isolated debugger could not start. Verify Docker and the configured image digest on this host.',
            );
          });
          await transferCheckout({
            entries,
            root: source.root,
            gitEnv: source.gitEnv,
            dockerEnv: source.dockerEnv,
            signal,
            docker: ['exec', '-i', name, 'node'],
          });
          signal.throwIfAborted();
          this.options = options;
          const timer = setTimeout(() => this.close(), 295000);
          timer.unref();
          this.current = new Debugger(
            name,
            options,
            () => {
              clearTimeout(timer);
              void cleanup();
            },
            restart ? this.current : undefined,
          );
        } catch (error) {
          await cleanup();
          throw error;
        }
      } else {
        requireCode(this.current, 'Start the debugger first', 409);
        await this.current.act(input);
      }
      return this.snapshot;
    } finally {
      this.pending = false;
    }
  }
}
