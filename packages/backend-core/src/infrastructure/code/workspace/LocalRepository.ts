import { type GithubPublication, githubRepository } from '../../../modules/code/infrastructure/repository/GithubPublication.js';
import { pushGithub } from '../../../modules/code/infrastructure/repository/GithubPush.js';
import type { GithubSyncTarget } from '../../../modules/code/infrastructure/repository/Repository.js';
import { taskBranch } from '../../../modules/code/infrastructure/repository/TaskBranch.js';
import {
  fileWindow, gitTransferTimeoutMs, type FileWindow, type FilePage, type GitManifest,
} from '@gaia-framework/action-executor-core/checkout';
import { DebugError, remoteBrowserFailure } from '@gaia-framework/action-executor-core/debug';
import { folderRegistry } from './FolderRegistry.js';
import type { GitTransfers } from './GitTransfers.js';
import { type Part, readWorkspaceResult } from './GithubTransfer.js';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  CodeError, CheckNotStarted,
  requireCode,
  type Grant,
  type Task,
  type Review,
  type Check,
} from '../../../modules/code/domain/Session.js';
import type { LocalAgentToolService } from '../../../core/infrastructure/ai/tools/implementations/localagent/LocalAgentToolService.js';

type Binding = Pick<
  Task,
  'id' | 'owner' | 'accessMode' | 'systemLease' | 'branch' | 'branchName' | 'baseBranch' | 'base' | 'expectedBase' | 'commitSha' | 'review' | 'lastTurn'
>;

function workspacePermission(op: string) {
  if (['systemCommand', 'check', 'debug'].includes(op)) return 'shell';
  if (['sync', 'syncGithub', 'syncGithubStream', 'clone', 'nameBranch', 'edit', 'commit', 'stage', 'stageHunk', 'publicationStream'].includes(op)) return 'write';
  return 'read';
}

const chunkedReads = new Set(['review', 'preview', 'committed', 'uncommitted', 'staged', 'unstaged', 'last', 'file', 'entries', 'branches']);
type Reply<T> = {
  accepted: boolean; result: T; browserFailure?: unknown; fileUnavailable?: boolean; checkNotStarted?: boolean;
  fileNotText?: boolean; transferInterrupted?: boolean; chunk?: Part;
};

// Signed requests must still be accepted within one minute. Materializing
// and checking a large worktree can take longer after admission.
function workspaceTimeout(op: string) {
  if (op === 'syncGithubStream' || op === 'publicationStream') return gitTransferTimeoutMs;
  if (['check', 'commit'].includes(op)) return 420000;
  return ['location', 'edit', 'file'].includes(op) ? 60000 : 180000;
}

function requireAcceptedReply(op: string, response: Reply<unknown>) {
  if (op === 'check' && response?.accepted === false && response.checkNotStarted === true) throw new CheckNotStarted();
  if (op === 'syncGithubStream' && response?.accepted === false && response.transferInterrupted === true) {
    throw new CodeError(503, 'Git transfer interrupted. Retry to resume the download.');
  }
  if (op === 'file' && response?.accepted === false && response.fileUnavailable === true) {
    throw new CodeError(404, 'File unavailable');
  }
  if (op === 'file' && response?.accepted === false && response.fileNotText === true) {
    throw new CodeError(422, 'Binary or large file');
  }
  if (op === 'debug' && response?.accepted === false) {
    const failure = remoteBrowserFailure(response.browserFailure);
    if (failure) throw failure;
  }
  requireCode(
    response?.accepted === true,
    'Local Agent declined the operation. Check the grant and working tree.',
    409,
  );
}

export class LocalChannel<T extends Binding = Binding> {
  constructor(
    protected task: T,
    private readonly local: NonNullable<Grant['local']>,
    private readonly service: LocalAgentToolService,
    protected readonly authorize: () => void,
  ) {}

  protected async connection() {
    const binding = this.local.registeredFolder
      ? folderRegistry(this.service)?.binding(this.task.owner, this.local)
      : undefined;
    const key = this.local.registeredFolder ? binding?.key : await readFile(this.local.keyFile!);
    requireCode(key?.length === 32);
    return { key, binding };
  }

  protected async send<T>(
    op: string,
    args: unknown[] = [],
    signal?: AbortSignal,
    checkpoint?: string,
    syncReview?: string,
  ): Promise<T> {
    const { deviceId, handle, revision } = this.local,
      t = this.task;
    const nonce = randomUUID();
    const chunkedReply = chunkedReads.has(op) || undefined;
    const body = JSON.stringify({
      chunkedReply,
      registeredFolder: this.local.registeredFolder,
      handle,
      revision,
      op,
      args,
      task: {
        id: t.id,
        owner: t.owner,
        accessMode: t.accessMode,
        systemLease: t.systemLease,
        branch: t.branchName ?? t.branch,
        branchName: t.branchName,
        baseBranch: t.baseBranch ?? (op === 'clone' && t.branchName ? t.branch : undefined),
        base: t.base,
        expectedBase: t.expectedBase,
        commitSha: t.commitSha,
        review: op === 'syncGithub' ? syncReview : syncReview ?? t.review?.revision,
        start: t.lastTurn?.start,
        end: t.lastTurn?.end,
        checkpoint,
      },
      nonce,
      expires: Date.now() + 60000,
    });
    this.authorize();
    try {
      const { binding, key } = await this.connection();
      const mac = createHmac('sha256', key).update(body).digest('hex');
      const response = await this.service.invoke<Reply<T>>(
        t.owner,
        {
          action: 'local_agent_code_workspace',
          payload: { body, mac },
          requiredPermission: workspacePermission(op),
          ...(binding ? { sessionId: binding.sessionId } : { deviceId }),
          timeoutMs: workspaceTimeout(op),
          signal,
          idempotencyKey: nonce,
        },
      );
      this.authorize();
      requireAcceptedReply(op, response);
      if (!response.chunk) return response.result;
      requireCode(chunkedReply && response.result === undefined, 'Unexpected workspace reply.', 409);
      return await readWorkspaceResult<T>(response.chunk, index =>
        this.send<Part>('readChunk', [op, nonce, index], signal, checkpoint, syncReview));
    } catch (err) {
      if (err instanceof CodeError || err instanceof DebugError) throw err;
      throw new CodeError(503, 'Local Agent unavailable. Reconnect it and verify the checkout.');
    }
  }

  branches() {
    return this.send<{ branches: string[]; truncated: boolean }>('branches');
  }

  inspect() {
    return this.send<{ base: string; changed: number; paths: string[]; check: boolean }>('inspect');
  }
}

type SyncResult = { status: string; base: string; source: string; head: string; revision: string; conflicts: string[] };

export class LocalRepository extends LocalChannel<Task> {
  private observed?: string;

  constructor(task: Task, local: NonNullable<Grant['local']>, service: LocalAgentToolService,
              authorize: () => void,
              private readonly publication?: { grant: Grant; publisher: () => GithubPublication; transfers: GitTransfers }) {
    super(task, local, service, authorize);
  }

  debug(key: string, input: Record<string, unknown>) {
    return this.send('debug', [key, input]);
  }

  location() {
    return this.send<{ directory: string }>('location');
  }

  async nameBranch(branch: string) {
    requireCode(await this.send('nameBranch', [branch]) === branch, 'Branch name not confirmed.', 409);
  }

  async clone(signal?: AbortSignal) {
    const branch = taskBranch(this.task, this.task.branch);
    const github = this.publication && githubRepository(this.publication.grant);
    const data = await this.send<{ base: string; branch: string; systemLease?: string; exportAllowed?: boolean }>(
      'clone', github ? [github] : [], signal,
    );
    requireCode(data.branch === branch && /^[a-f0-9]{40,64}$/.test(data.base));
    if (this.task.accessMode === 'full') {
      requireCode(data.systemLease && /^[a-f0-9-]{36}$/.test(data.systemLease), 'Approve full access on the computer.', 403);
      this.task.systemLease = data.systemLease;
    }
    this.task.base = data.base;
    this.task.branch = data.branch;
    if (this.publication && data.exportAllowed === true) {
      const { grant } = this.publication;
      this.task.github = true;
      this.task.destination = 'github.com/' + github + ' / ' + data.branch + ' → ' + grant.branch;
    }
  }

  private async syncGithub(github: GithubSyncTarget, request: Record<string, unknown>, current: string | undefined,
    verify: () => Promise<void>) {
    const { head, reader, signal } = github;
    const grant = this.publication?.grant;
    const base = this.task.base;
    requireCode(grant?.github?.paired && this.task.github && base && /^[a-f0-9]{40}$/.test(head),
      'GitHub synchronization unavailable.', 403);
    const ref = { repository: githubRepository(grant), branch: grant.branch, source: head };
    // Separate operation names make older agents fail closed. Do not forward
    // user-selected remotes, credentials or Git commands across the bridge.
    const run = (revision?: string) => this.send<SyncResult>('syncGithub', [{ ...request, ...ref }], signal, undefined, revision);
    let result = await run(current);
    if (result.status === 'needs-pack') {
      const { revision } = result;
      requireCode(/^[a-f0-9]{40}$/.test(revision) && (!current || current === revision) && base !== head,
        'Unexpected checkout revision.', 409);
      await reader.withSyncSource(head, async source => {
        const path = await source.pack(base);
        await verify();
        await this.exchange(path, 'pull', (id, manifest) =>
          this.send('syncGithubStream', [{ ...ref, id, ...manifest }], signal, undefined, revision), signal);
      }, signal);
      await verify();
      result = await run(revision);
    }
    requireCode(result.source === head && /^[a-f0-9]{40}$/.test(result.revision),
      'Unexpected GitHub synchronization source.', 409);
    if (result.status !== 'applied') this.observed = result.revision;
    return result;
  }

  async sync(operation: 'fetch' | 'pull' | 'merge' | 'rebase', input: Record<string, unknown>, verify: () => Promise<void>,
    github?: GithubSyncTarget) {
    const task = this.task;
    requireCode(!task.pushed && !task.pullRequest && !task.pendingPublication && !task.staged, 'Use a clean unpublished task.', 409);
    // The signed GitHub operation already checks the actual HEAD, index and
    // working files together. Bind any subsequent stream to that observation.
    const current = github ? task.commitRevision : await this.tree();
    if (task.commitSha) requireCode(current && task.commitRevision === current, 'Commit workspace edits first.', 409);
    await verify();
    const request = { operation, expectedBase: input.expectedBase, apply: input.apply === true, resolutions: input.resolutions };
    const result = github
      ? await this.syncGithub(github, request, current, verify)
      : await this.send<SyncResult>('sync', [request], undefined, undefined, current);
    if (result.status === 'applied') {
      requireCode(input.apply === true && result.base === input.expectedBase &&
        [result.base, result.head, result.revision].every(id => /^[a-f0-9]{40,64}$/.test(id)), 'Invalid synchronization result.', 409);
      task.base = result.base;
      task.commitSha = result.head === result.base ? undefined : result.head;
      task.commitRevision = task.commitSha ? result.revision : undefined;
      task.lastTurn = undefined;
      this.observed = result.revision;
    }
    return result;
  }

  async systemCommand(command: string, signal: AbortSignal) {
    requireCode(this.task.accessMode === 'full' && this.task.systemLease, 'Full access unavailable.', 403);
    return this.send<{ output: string; exitCode: number }>('systemCommand', [command], signal);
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

  async edit(path: string, content: string, revision: string, remove = false) {
    await this.send<void>('edit', [path, content, revision, remove]);
    // Re-read the worktree before checking this edit. Keep the agent's revision guard.
    this.observed = undefined;
  }

  async tree() {
    this.observed = await this.send<string>('tree');
    return this.observed;
  }

  async check(signal: AbortSignal) {
    const check = await this.send<Check>('check', [this.observed ?? (await this.tree())], signal);
    requireCode(check && ['passed', 'failed'].includes(check.status) &&
      typeof check.name === 'string' && typeof check.output === 'string', 'Check result could not be verified.', 502);
    return check;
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
    if (this.task.pendingPublication || this.task.interruptedGithubHead) {
      requireCode(this.publication, 'Verify GitHub access before continuing', 409);
      await this.publication.publisher().reconcile();
    }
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

  private async exchange(path: string, direction: 'pull' | 'push',
    start: (id: string, manifest?: GitManifest) => Promise<GitManifest>, signal?: AbortSignal) {
    requireCode(this.publication, 'Local GitHub access unavailable.', 403);
    const { key } = await this.connection();
    await this.publication.transfers.exchange(path, direction, { start, signal, key, authorize: this.authorize });
  }

  async push(confirm?: () => Promise<void>, signal?: AbortSignal) {
    requireCode(this.publication && this.task.github, 'Local publication is disabled.', 403);
    const { grant, publisher } = this.publication;
    const receive = (path: string) => this.exchange(path, 'push', id =>
      this.send('publicationStream', [githubRepository(grant), { id }], signal), signal);
    await pushGithub(this.task, publisher(), { baseBranch: grant.branch, receive }, confirm, signal);
  }

  restore(): Promise<never> {
    return Promise.reject(new CodeError(403, 'Restore is unavailable on local worktrees.'));
  }
}
