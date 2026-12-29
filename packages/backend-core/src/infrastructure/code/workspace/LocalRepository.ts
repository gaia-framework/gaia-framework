import { fileWindow, type FileWindow, type FilePage } from '@gaia-framework/action-executor-core/checkout';
import { DebugError, remoteBrowserFailure } from '@gaia-framework/action-executor-core/debug';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  CodeError,
  requireCode,
  type Grant,
  type Task,
  type Review,
  type Check,
} from '../../../modules/code/domain/Session.js';
import type { LocalAgentToolService } from '../../../core/infrastructure/ai/tools/implementations/localagent/LocalAgentToolService.js';

type Binding = Pick<
  Task,
  'id' | 'owner' | 'branch' | 'base' | 'expectedBase' | 'commitSha' | 'review' | 'lastTurn'
>;

export class LocalChannel<T extends Binding = Binding> {
  constructor(
    protected task: T,
    private readonly local: NonNullable<Grant['local']>,
    private readonly service: LocalAgentToolService,
    private readonly authorize: () => void,
  ) {}

  protected async send<T>(
    op: string,
    args: unknown[] = [],
    signal?: AbortSignal,
    checkpoint?: string,
  ): Promise<T> {
    const { deviceId, handle, revision, keyFile } = this.local,
      t = this.task;
    const nonce = randomUUID();
    const body = JSON.stringify({
      handle,
      revision,
      op,
      args,
      task: {
        id: t.id,
        owner: t.owner,
        branch: t.branch,
        base: t.base,
        expectedBase: t.expectedBase,
        commitSha: t.commitSha,
        review: t.review?.revision,
        start: t.lastTurn?.start,
        end: t.lastTurn?.end,
        checkpoint,
      },
      nonce,
      expires: Date.now() + 60000,
    });
    this.authorize();
    try {
      const key = await readFile(keyFile);
      requireCode(key.length === 32);
      const mac = createHmac('sha256', key).update(body).digest('hex');
      const edit = ['clone', 'edit', 'commit', 'stage', 'stageHunk'].includes(op) ? 'write' : 'read';
      const timeout = ['location', 'edit', 'file'].includes(op) ? 60000 : 180000;
      const response = await this.service.invoke<{ accepted: boolean; result: T; browserFailure?: unknown }>(
        t.owner,
        {
          action: 'local_agent_code_workspace',
          payload: { body, mac },
          requiredPermission: op === 'check' || op === 'debug' ? 'shell' : edit,
          deviceId,
          // Signed requests must still be accepted within one minute. Materializing
          // and checking a large worktree can take longer after admission.
          timeoutMs: ['check', 'commit'].includes(op) ? 420000 : timeout,
          signal,
          idempotencyKey: nonce,
        },
      );
      this.authorize();
      if (op === 'debug' && response?.accepted === false) {
        const failure = remoteBrowserFailure(response.browserFailure);
        if (failure) throw failure;
      }
      requireCode(
        response?.accepted === true,
        'Local Agent declined the operation. Check the grant and working tree.',
        409,
      );
      return response.result;
    } catch (err) {
      if (err instanceof CodeError || err instanceof DebugError) throw err;
      throw new CodeError(503, 'Local Agent unavailable. Reconnect it and verify the checkout.');
    }
  }

  inspect() {
    return this.send<{ base: string; changed: number; paths: string[]; check: boolean }>('inspect');
  }
}

export class LocalRepository extends LocalChannel<Task> {
  private observed?: string;

  debug(key: string, input: Record<string, unknown>) {
    return this.send('debug', [key, input]);
  }

  location() {
    return this.send<{ directory: string }>('location');
  }

  async clone(signal?: AbortSignal) {
    const data = await this.send<{ base: string; branch: string }>('clone', [], signal);
    requireCode(data.branch === 'gaia/' + this.task.id && /^[a-f0-9]{40,64}$/.test(data.base));
    this.task.base = data.base;
    this.task.branch = data.branch;
  }

  async page(input: FileWindow) {
    const result = await this.send<FilePage | Parameters<typeof fileWindow>[0]>('entries', [input]);
    return Array.isArray(result) ? fileWindow(result, input) : result;
  }

  entries() {
    return this.send<{ path: string; mode: string; hash: string }[]>('entries');
  }

  file(path: string, signal?: AbortSignal) {
    return this.send<{ path: string; content: string; revision: string }>('file', [path], signal);
  }

  edit(path: string, content: string, revision: string, remove = false) {
    return this.send<void>('edit', [path, content, revision, remove]);
  }

  async tree() {
    this.observed = await this.send<string>('tree');
    return this.observed;
  }

  async check(signal: AbortSignal) {
    return this.send<Check>('check', [this.observed ?? (await this.tree())], signal);
  }

  async review(checks: Check[] = []) {
    const result = await this.send<Review>('review');
    if (checks.length)
      requireCode(result.revision === this.observed, 'Files changed during checks. Run again.', 409);
    return { ...result, checks };
  }

  async scoped(scope: string) {
    requireCode(this.task.review, 'Review unavailable', 409);
    if (scope === 'branch') return this.task.review;
    requireCode(['committed', 'uncommitted', 'unstaged', 'staged', 'last'].includes(scope));
    return this.send<Review>(scope);
  }

  async stage(path: string, remove: boolean, selection?: string) {
    this.task.staged =
      selection === undefined
        ? await this.send<string>('stage', [path, remove])
        : await this.send<string>('stageHunk', [path, remove, selection]);
  }

  async previewRestore(checkpoint: string) {
    requireCode(this.task.checkpoints.includes(checkpoint));
    return this.send<Review>('preview', [], undefined, checkpoint);
  }

  async verifyRetainedReview() {
    await this.send<boolean>('verify');
  }

  async commit(message: string) {
    const sha = await this.send<string>('commit', [message]);
    requireCode(/^[a-f0-9]{40,64}$/.test(sha));
    this.task.commitSha = sha;
    this.task.commitRevision = this.task.review!.revision;
    this.task.staged = undefined;
  }

  execute(): Promise<never> {
    return Promise.reject(new CodeError(403, 'Use the approved local check.'));
  }

  push(): Promise<never> {
    return Promise.reject(new CodeError(403, 'Local publication is disabled.'));
  }

  restore(): Promise<never> {
    return Promise.reject(new CodeError(403, 'Restore is unavailable on local worktrees.'));
  }
}
