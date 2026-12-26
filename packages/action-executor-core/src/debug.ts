import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Debugger } from './debug/Debugger.js';
import { browserViewport } from './debug/BrowserInput.js';
import { startInteractiveGuest } from './debug/InteractiveGuest.js';
import { catalog, launchSettings } from './debug/DebugAdapters.js';
import { docker, requireCode, CodeError } from './debug/Guard.js';
import { checkoutCapacity, transferCheckout, type CheckoutEntry } from './checkout.js';

export { Debugger, CodeError as DebugError };
export { remoteBrowserFailure } from './debug/Guard.js';
export { startInteractiveGuest, interactiveIdleSeconds } from './debug/InteractiveGuest.js';
export { Frames } from './debug/DapChannel.js';
export const adapters = () => catalog().map((item) => item.descriptor);

// Linux counts threads in the PID budget. A sandboxed Chromium, its
// renderers and the build worker can exceed 256 during navigation.
// Bound the Go bundler to the CPU quota even on high-core Docker hosts.
export const browserResources = ['--pids-limit=384', '--env=GOMAXPROCS=2'] as const;

export type DebugSource = {
  root: string;
  serviceScope?: import('./debug/BrowserServices.js').ServiceScope;
  revision: string;
  files: () => Promise<CheckoutEntry[]>;
  tree: () => Promise<string>;
  gitEnv: NodeJS.ProcessEnv;
  dockerEnv: NodeJS.ProcessEnv;
};

export async function browserPolicy() {
  const path = process.env.GAIA_CODE_DEBUG_BROWSER_SECCOMP;
  if (!path) return [];
  const expected = '9110988d0eb6cf45167cc6843532bc35b266226b0467bf96c3f6b7a44a44e91e';
  const contents = isAbsolute(path) && (await readFile(path).catch(() => null));
  requireCode(
    contents && createHash('sha256').update(contents).digest('hex') === expected,
    'Provision the browser seccomp profile on this host.',
    503,
  );
  return ['--security-opt', 'seccomp=' + path];
}

const active = new Set<string>();

// Each launch uses a fresh immutable revision, even after a restart or a terminal edit.
export class DebugSession {
  private current?: Debugger;
  private options?: Record<string, unknown>;
  private abort?: AbortController;
  private pending = false;
  private generation = 0;

  constructor(private readonly policy: { interactive?: boolean } = {}) {}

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
        if (runtime === 'browser' && (options.width !== undefined || options.height !== undefined)) {
          browserViewport(options);
        }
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
        let stopGuest: (() => void) | undefined;
        const cleanup = async () => {
          stopGuest?.();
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
          const sandbox = [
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
            ...(runtime === 'browser' ? await browserPolicy() : []),
            '--memory=' + (capacity + 1024) + 'm',
            '--cpus=2',
            ...(runtime === 'browser' ? browserResources : ['--pids-limit=256']),
            '--tmpfs',
            '/tmp:rw,size=512m',
            '--tmpfs',
            '/work:rw,uid=1000,gid=1000,size=' + capacity + 'm',
            ...(['go', 'rust', 'cpp'].includes(runtime)
              ? ['--tmpfs', '/build:rw,exec,nosuid,nodev,uid=1000,gid=1000,size=128m']
              : []),
            '-w',
            '/work',
          ];
          try {
            if (this.policy.interactive) {
              stopGuest = await startInteractiveGuest(sandbox, adapter.image, signal, () => {
                if (this.abort === abort) this.close();
              });
            } else {
              await docker(
                ['run', '--init', '-d', '--rm', ...sandbox, '--entrypoint', 'sleep', adapter.image, '300'],
                signal,
              );
            }
          } catch {
            signal.throwIfAborted();
            throw new CodeError(
              503,
              'The isolated debugger could not start. Verify Docker and the configured image digest on this host.',
            );
          }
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
          // Automated investigations retain their independent time budget.
          const timer = this.policy.interactive ? undefined : setTimeout(() => this.close(), 295000);
          timer?.unref();
          this.current = new Debugger(
            name,
            options,
            () => {
              clearTimeout(timer);
              void cleanup();
            },
            restart ? this.current : undefined,
            source.revision,
            source.serviceScope,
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
