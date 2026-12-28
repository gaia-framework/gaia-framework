import { setTimeout as delay } from 'node:timers/promises';
import { DebugSession } from '@gaia-framework/action-executor-core/debug';
import { allowedPath, requireCode, type Task } from '../../../../modules/code/domain/Session.js';
import { Repository, runtimeEnv } from '../../../../modules/code/infrastructure/repository/Repository.js';
import type { LocalRepository } from '../../workspace/LocalRepository.js';
import { pageActions, type BrowserDriver, type Command, type Size } from '../Protocol.js';

type LocalState = { id: string; sequence: number; debug?: DebugSession['snapshot'] };

// Reuse the interactive snapshot lifecycle. Each browser owns a distinct
// debugger, leaving human terminal buffers and breakpoint sessions intact.
export class Workspace implements BrowserDriver {
  readonly actions = pageActions;
  private readonly debug = new DebugSession({ interactive: true });
  private local?: LocalState;
  private stopped = false;

  constructor(
    private readonly task: Task,
    private readonly repository: Repository | LocalRepository,
    private readonly key: string,
    readonly entry: string,
    private readonly dimensions: Size,
  ) {}

  async open() {
    requireCode(
      allowedPath(this.entry) && /\.(html?|[cm]?[jt]sx?)$/i.test(this.entry),
      'Choose a saved web entry.',
    );
    if (!(this.repository instanceof Repository)) {
      requireCode(this.task.review && this.task.state === 'review', 'Finish the current turn first.', 409);
      this.revision = this.task.review.revision;
      this.local = (await this.repository.debug(this.key, {
        op: 'open',
        version: this.task.version,
      })) as LocalState;
    }
    let result = await this.send({
      action: 'start',
      mode: 'run',
      runtime: 'browser',
      path: this.entry,
      lines: [],
      ...this.dimensions,
    });
    // The adapter allows 15 seconds to initialize, then 45 to launch Chromium.
    // Keep one launch alive through both stages. Only poll remote agents for state.
    const deadline = performance.now() + 60_000;
    let interval = 100;
    while (result?.state === 'starting') {
      const remaining = deadline - performance.now();
      requireCode(remaining > 0, 'The workspace browser took too long to start. Try opening it again.', 503);
      await delay(Math.min(interval, remaining));
      requireCode(!this.stopped, 'Browser closed.', 410);
      if (this.repository instanceof Repository) {
        result = this.debug.snapshot;
      } else {
        result = await this.send({ action: 'read' });
        interval = Math.min(interval * 2, 1000);
      }
    }
    requireCode(result?.state === 'running', 'Could not start the reviewed web entry.', 503);
  }

  private revision?: string;

  // A preview stays on its launch snapshot even after the lead edits the task.
  get workspaceRevision() {
    return this.revision;
  }

  private async send(input: Record<string, unknown>) {
    requireCode(!this.stopped, 'Browser closed.', 410);
    const repo = this.repository;
    if (repo instanceof Repository) {
      this.revision ??= await repo.tree();
      await this.debug.request(
        {
          root: repo.root,
          revision: this.revision,
          files: () => repo.entries(),
          tree: () => repo.tree(),
          gitEnv: runtimeEnv('git'),
          dockerEnv: runtimeEnv('docker'),
        },
        input,
      );
      return this.debug.snapshot;
    }
    const current = this.local!;
    this.local = (await repo.debug(this.key, {
      op: input.action === 'read' ? 'read' : 'debug',
      id: current.id,
      sequence: current.sequence,
      ...input,
    })) as LocalState;
    return this.local.debug;
  }

  async perform({ op, ...params }: Command) {
    const frame = await this.send(
      op === 'read'
        ? { action: 'capture' }
        : op === 'click'
          ? { action: 'click', ...params }
          : { action: 'browserInput', operation: op, ...params },
    );
    requireCode(frame?.screenshot && frame.state === 'running', 'Preview ended. Reopen the saved app.', 410);
    return {
      address: this.entry,
      jpeg: frame.screenshot,
      page: frame.page,
      elements: frame.elements,
      width: frame.viewportWidth ?? 1280,
      height: frame.viewportHeight ?? 720,
    };
  }

  async close() {
    this.stopped = true;
    this.debug.close();
    if (this.local && !(this.repository instanceof Repository)) {
      await this.repository.debug(this.key, { op: 'close', id: this.local.id });
    }
  }
}
