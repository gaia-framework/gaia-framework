import { randomUUID } from 'node:crypto';
import { AgentWorktree, type AgentFile } from '../../../modules/code/infrastructure/repository/AgentWorktree.js';
import type { Repository } from '../../../modules/code/infrastructure/repository/Repository.js';
import { SharedFileIndex } from '../../../modules/code/infrastructure/repository/SharedFileIndex.js';
import type { LocalRepository } from '../workspace/LocalRepository.js';
import type { AgentActivity } from '../../../modules/code/domain/Activity.js';
import { CodeError, requireCode, type Task } from '../../../modules/code/domain/Session.js';

type Change = {
  file: AgentFile;
  state: NonNullable<AgentActivity['integration']>;
  receipt?: string;
};

type Workspace = {
  tree: Promise<AgentWorktree>;
  changes: Map<string, Change>;
  tail: Promise<void>;
};

type Draft = { action: string; path: string; content: string; revision: string };

// A job owns all worker checkouts. Distinct workers run concurrently, while
// each worker's own index and the lead index each have one serialized writer.
export class ParallelEdits {
  private readonly workers = new Map<string, Workspace>();
  private readonly shared = new Map<string, string>();
  private readonly originals = new Map<string, string>();
  private closed = false;

  constructor(
    private readonly task: Task,
    private readonly repository: Repository | LocalRepository,
    private readonly changed: () => void,
    private readonly local?: SharedFileIndex,
    private readonly lead: { workspaceTail?: Promise<void> } = {},
  ) {}

  static async start(
    task: Task,
    repo: Repository | LocalRepository,
    changed: () => void,
    directory: string,
    lead: { workspaceTail?: Promise<void> },
  ) {
    const local = 'root' in repo ? undefined : await SharedFileIndex.open(directory);
    return new ParallelEdits(task, repo, changed, local, lead);
  }

  async share(path: string, revision: string, content: string) {
    const hash = this.local ? await this.local.share(path, revision, content) : revision;
    if (this.local) this.originals.set(hash, revision);
    this.shared.set(path, hash);
  }

  private workspace(id: string) {
    requireCode(!this.closed, 'Worker checkout closed', 409);
    let workspace = this.workers.get(id);
    if (!workspace) {
      const source = this.local ?? this.repository;
      requireCode('root' in source, 'Worker index unavailable', 409);
      // git write-tree updates the shared index cache and takes index.lock.
      // Serialize only snapshot creation with lead operations. File edits
      // continue on independent linked indices as soon as each is ready.
      const tree = (this.lead.workspaceTail ?? Promise.resolve()).then(async () => {
        requireCode(!this.closed, 'Worker checkout closed', 409);
        return AgentWorktree.open(source, await source.tree());
      });
      this.lead.workspaceTail = tree.then(() => undefined, () => undefined);
      workspace = { tree, changes: new Map(), tail: Promise.resolve() };
      this.workers.set(id, workspace);
    }
    return workspace;
  }

  private async serialize<T>(workspace: Workspace, action: (tree: AgentWorktree) => Promise<T>) {
    const result = workspace.tail.then(async () => {
      const tree = await workspace.tree;
      requireCode(!this.closed, 'Worker checkout closed', 409);
      return action(tree);
    });
    workspace.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  draft(id: string, input: Draft) {
    const workspace = this.workspace(id);
    return this.serialize(workspace, async tree => {
      const { action, path, content, revision } = input;
      const approved = this.shared.get(path);
      if (action === 'read') return tree.read(path, approved);
      requireCode(action === 'write', 'Use read or write in an isolated checkout.');
      const previous = workspace.changes.get(path);
      requireCode(!previous || previous.state === 'pending', 'Already reviewed. Ask the lead to resolve this file.', 409);
      const file = await tree.write(path, content, revision, approved);
      if (file) workspace.changes.set(path, { file, state: 'pending' });
      else workspace.changes.delete(path);
      this.update(id);
      return {
        saved: true,
        scope: 'proposal',
        revision: file?.revision ?? approved,
        next: 'Report the path only. This revision is private to this worker. The lead must request code_agent_changes.',
      };
    });
  }

  // A worker can start before its creation event arrives on the lead bus.
  project() {
    for (const [id, workspace] of this.workers) {
      const agent = this.task.history.at(-1)?.activity?.agents?.find(item => item.id === id);
      if (!agent) continue;
      const changes = Array.from(workspace.changes.values());
      agent.workspace = 'isolated';
      agent.changes = changes.map(({ file: { path, additions, deletions }, state }) =>
        ({ path, additions, deletions, state }));
      agent.integration = (['conflict', 'pending', 'applied', 'discarded'] as const)
        .find(state => changes.some(change => change.state === state));
    }
  }

  private update(id: string) {
    if (this.closed || !this.workers.has(id)) return;
    this.project();
    this.changed();
  }

  async review(id: string) {
    const workspace = this.workers.get(id);
    if (!workspace) return { changes: [] };
    return this.serialize(workspace, async tree => {
      const changes = [];
      let remaining = 48_000;
      for (const change of workspace.changes.values()) {
        const { file, state } = change;
        const patch = state === 'pending' ? await tree.patch(file) : '';
        const truncated = patch.length > remaining;
        const diff = patch.slice(0, remaining);
        remaining -= diff.length;
        if (!truncated && state === 'pending') change.receipt ??= 'agent:' + randomUUID();
        changes.push({
          path: file.path, additions: file.additions, deletions: file.deletions, state, diff,
          truncated, applyRevision: state === 'pending' && !truncated ? change.receipt : undefined,
        });
      }
      return { changes };
    });
  }

  hasApplied(path: string) {
    for (const workspace of this.workers.values()) {
      if (workspace.changes.get(path)?.state === 'applied') return true;
    }
    return false;
  }

  pending(path: string) {
    return Array.from(this.workers, ([id, workspace]) => ({ id, item: workspace.changes.get(path) }))
      .filter(({ item }) => item?.state === 'pending');
  }

  // Import is a normal code_workspace write under the lead's existing approval.
  // Bind its one-use receipt to the reviewed path, bytes, base and this job.
  async apply(path: string, receipt: string, validate: () => Promise<void>) {
    for (const [id, workspace] of this.workers) {
      const item = workspace.changes.get(path);
      if (item?.receipt !== receipt) continue;
      return this.serialize(workspace, async tree => {
        requireCode(workspace.changes.get(path) === item && item.state === 'pending', 'Review this file again.', 409);
        const { file } = item;
        const proposed = await tree.read(path);
        requireCode(proposed.revision === file.revision, 'Worker revision changed.', 409);
        const base = this.local && file.base !== 'new' ? this.originals.get(file.base) : file.base;
        requireCode(base, 'Review the original file again.', 409);
        const current = base === 'new' ? undefined : await this.repository.file(path);
        if (current && current.revision !== base) {
          item.state = 'conflict';
          this.update(id);
          return { conflict: true } as const;
        }
        const before = current?.content ?? '';
        await validate();
        requireCode(!this.closed, 'Worker checkout closed', 409);
        try {
          await this.repository.edit(path, proposed.content, base);
        } catch (error) {
          const conflict = error instanceof CodeError && error.status === 409;
          item.state = conflict ? 'conflict' : 'discarded';
          this.update(id);
          if (conflict) return { conflict: true } as const;
          throw error;
        }
        item.state = 'applied';
        this.update(id);
        return { conflict: false, created: !current, before, after: proposed.content } as const;
      });
    }
    throw new Error('Review the latest worker changes before importing this file.');
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    for (const workspace of this.workers.values()) {
      await workspace.tail;
      for (const change of workspace.changes.values()) {
        if (change.state === 'pending') change.state = 'discarded';
      }
      try {
        await (await workspace.tree).close();
      } catch {
        console.warn('Could not release an isolated Code worker checkout.');
      }
    }
    this.project();
    this.workers.clear();
    this.shared.clear();
    this.originals.clear();
    await this.local?.close();
  }
}
