import { randomUUID } from 'node:crypto';
import { formatPatch, structuredPatch } from 'diff';
import type { AgentActivity } from '../../../modules/code/domain/Activity.js';
import { allowedPath, CodeError, requireCode, type Task } from '../../../modules/code/domain/Session.js';
import type { Repository } from '../../../modules/code/infrastructure/repository/Repository.js';
import type { LocalRepository } from '../workspace/LocalRepository.js';
import type { WorkspaceCall } from '../CodeWorker.js';

type Change = {
  path: string;
  additions: number;
  deletions: number;
  state: NonNullable<AgentActivity['integration']>;
  pending?: { base: string; content: string; diff: string; revision: string; receipt?: string };
};

type Queue = { workspaceTail?: Promise<void> };

// Shared workers run on the lead's actual repository. Only unapproved proposals
// need temporary bytes. Always serialize comparisons and writes with lead tools.
export class SharedEdits {
  private readonly approved = new Map<string, string>();
  private readonly workers = new Map<string, Map<string, Change>>();
  private closed = false;

  constructor(
    private readonly task: Task,
    private readonly repository: Repository | LocalRepository,
    private readonly changed: () => void,
    private readonly lead: Queue,
    private readonly direct: () => Promise<boolean>,
    private readonly applied: (path: string, before: string, after: string, created: boolean) => void,
  ) {}

  share(path: string, revision: string, _content: string) {
    this.approved.set(path, revision);
  }

  private enqueue<T>(action: () => Promise<T>) {
    const result = (this.lead.workspaceTail ?? Promise.resolve()).then(async () => {
      requireCode(!this.closed, 'Worker checkout closed', 409);
      return action();
    });
    this.lead.workspaceTail = result.then(() => undefined, () => undefined);
    return result;
  }

  private refresh() {
    this.project();
    this.changed();
  }

  project() {
    for (const agent of this.task.history.at(-1)?.activity?.agents ?? []) {
      agent.workspace = 'shared';
      const files = this.workers.get(agent.id);
      if (!files) continue;
      agent.changes = Array.from(files.values(), ({ path, additions, deletions, state }) =>
        ({ path, additions, deletions, state }));
      agent.integration = (['conflict', 'pending', 'applied', 'discarded'] as const)
        .find(state => agent.changes?.some(change => change.state === state));
    }
  }

  draft(id: string, { action, path, content, revision }: WorkspaceCall['args']) {
    return this.enqueue(async () => {
      requireCode(allowedPath(path) && (action === 'read' || action === 'write'));
      const files = this.workers.get(id) ?? new Map<string, Change>();
      const previous = files.get(path)?.pending;
      if (action === 'read' && previous) {
        return { path, content: previous.content, revision: previous.revision };
      }

      const base = previous?.base ?? revision;
      const create = action === 'write' && base === 'new';
      if (!create) requireCode(this.approved.has(path), 'Ask the lead to read this file first.', 403);
      const current = create ? undefined : await this.repository.file(path);
      requireCode(!current || current.revision === this.approved.get(path), 'Ask the lead to reread this file.', 409);
      if (action === 'read') return current!;

      requireCode(typeof content === 'string' && !content.includes('\0') &&
        Buffer.byteLength(content) <= 256 * 1024 && Buffer.from(content).toString() === content);
      requireCode(!previous || previous.revision === revision, 'Read your latest proposal.', 409);
      requireCode(files.has(path) || files.size < 100, 'Worker review is full.', 422);

      const before = current?.content ?? '';
      const patch = structuredPatch(create ? '/dev/null' : 'a/' + path, 'b/' + path,
        before, content, '', '', { context: 3, timeout: 100, maxEditLength: 4000 });
      requireCode(patch, 'Split large changes into smaller edits.', 422);
      const change = this.summarize(path, patch.hunks);

      const direct = await this.direct();
      const diff = direct ? '' : formatPatch(patch);
      requireCode(diff.length <= 48_000, 'Split large changes for review.', 422);
      this.workers.set(id, files);
      files.set(path, change);
      if (current && base !== current.revision) return this.conflict(change);
      if (direct) {
        const result = await this.save(change, content, base, before);
        if (result.conflict) return result;
        this.applied(path, before, content, create);
        return { saved: true, scope: 'shared', revision: this.approved.get(path) };
      }

      change.pending = { base, content, diff, revision: 'proposal:' + randomUUID() };
      this.refresh();
      return { saved: true, scope: 'proposal', revision: change.pending.revision,
        next: 'Report the path only. The lead must call code_agent_changes before requesting approval.' };
    });
  }

  private summarize(path: string, hunks: { lines: string[] }[]): Change {
    const change: Change = { path, additions: 0, deletions: 0, state: 'pending' };
    for (const hunk of hunks) {
      for (const line of hunk.lines) {
        if (line.startsWith('+')) change.additions++;
        if (line.startsWith('-')) change.deletions++;
      }
    }
    return change;
  }

  private conflict(change: Change) {
    change.state = 'conflict';
    change.pending = undefined;
    this.refresh();
    return { conflict: true, saved: false, next: 'Preserve the existing file. Report the conflict to the lead.' } as const;
  }

  private async save(change: Change, content: string, base: string, before: string) {
    requireCode(!this.closed, 'Worker checkout closed', 409);
    try {
      await this.repository.edit(change.path, content, base);
    } catch (error) {
      if (error instanceof CodeError && error.status === 409) return this.conflict(change);
      change.state = 'discarded';
      change.pending = undefined;
      this.refresh();
      throw error;
    }

    change.state = 'applied';
    change.pending = undefined;
    this.approved.delete(change.path);
    this.refresh();
    // A transport failure reading the new revision must never trigger a second write.
    const latest = await this.repository.file(change.path).catch(() => undefined);
    if (latest?.content === content) this.approved.set(change.path, latest.revision);
    return { conflict: false, created: base === 'new', before, after: content } as const;
  }

  hasApplied(path: string) {
    for (const files of this.workers.values()) {
      if (files.get(path)?.state === 'applied') return true;
    }
    return false;
  }

  pending(path: string) {
    return Array.from(this.workers, ([id, files]) => ({ id, item: files.get(path)?.pending }))
      .filter(({ item }) => !!item);
  }

  review(id: string) {
    const files = this.workers.get(id);
    if (!files) return Promise.resolve({ changes: [] });
    const changes = [];
    let remaining = 48_000;
    for (const { path, additions, deletions, state, pending } of files.values()) {
      const diff = pending?.diff ?? '';
      const truncated = diff.length > remaining;
      if (pending && !truncated) pending.receipt ??= 'agent:' + randomUUID();
      changes.push({ path, additions, deletions, state, diff: diff.slice(0, remaining),
        truncated, applyRevision: truncated ? undefined : pending?.receipt });
      remaining = Math.max(0, remaining - diff.length);
    }
    return Promise.resolve({ changes });
  }

  // Called from a lead code_workspace write, already on the job queue.
  async apply(path: string, receipt: string, validate: () => Promise<void>) {
    for (const files of this.workers.values()) {
      const change = files.get(path);
      const pending = change?.pending;
      if (!change || !pending?.receipt || pending.receipt !== receipt) continue;
      const current = pending.base === 'new' ? undefined : await this.repository.file(path);
      if (current && current.revision !== pending.base) return this.conflict(change);
      await validate();
      return this.save(change, pending.content, pending.base, current?.content ?? '');
    }
    throw new CodeError(409, 'Review the latest worker changes before importing this file.');
  }

  async close() {
    this.closed = true;
    await this.lead.workspaceTail;
    for (const files of this.workers.values()) {
      for (const change of files.values()) {
        if (change.state === 'pending') change.state = 'discarded';
        change.pending = undefined;
      }
    }
    this.project();
    this.workers.clear();
    this.approved.clear();
  }
}
