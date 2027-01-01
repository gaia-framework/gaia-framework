import { validGithubDestination } from '@gaia-framework/action-executor-core/checkout';
import type { GitHubInteractiveCredentialProvider } from '../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js';
import type { GitHubInstallationTokenProvider } from '../../../../shared/integrations/github/GitHubInstallationTokenProvider.js';
import { requireCode, type Grant, type Task } from '../../domain/Session.js';
import { executeOperation, operationPermissions, parseOperation } from './GithubOperations.js';
import { taskBranch } from './TaskBranch.js';
import { GithubPullRequest, type GitHubApi } from './GithubPullRequest.js';
import { GithubSyncError, withGithubSyncSource, type GithubSyncSource } from './GithubSync.js';

type Permissions = Readonly<Record<string, 'read' | 'write'>>;

function validId(id: string) {
  return typeof id === 'string' && /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
}

function validCredential({ credential, app, account }: NonNullable<Grant['github']>) {
  if (account === true) return credential === undefined && app === undefined;
  if (app === undefined)
    return typeof credential === 'string' && /^GAIA_CODE_GITHUB_[A-Z0-9_]+$/.test(credential);
  return (
    credential === undefined &&
    app != null &&
    typeof app.appProfile === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(app.appProfile) &&
    validId(app.repositoryId) &&
    validId(app.installationId)
  );
}

/** Only administrator-configured repositories and server-owned credentials are accepted. */
export function githubRepository(grant: Grant) {
  const config = grant.github;
  requireCode(
    config && !grant.publish && grant.users.length === 1 && validCredential(config),
    'Invalid GitHub configuration',
    403,
  );
  requireCode(
    validGithubDestination(config.repository),
    'Invalid destination',
    403,
  );
  return config.repository;
}

function checkStatus(status: string, conclusion: string) {
  if (status !== 'completed')
    return ['queued', 'in_progress', 'pending', 'requested', 'waiting'].includes(status) ? 'pending' : 'unknown';
  if (conclusion === 'success') return 'passed';
  if (['skipped', 'neutral'].includes(conclusion)) return 'skipped';
  const failed = ['failure', 'timed_out', 'action_required', 'cancelled', 'startup_failure', 'stale'];
  return failed.includes(conclusion) ? 'failed' : 'unknown';
}

function commitStatus(state: string) {
  if (state === 'success') return 'passed';
  if (state === 'pending') return 'pending';
  return ['error', 'failure'].includes(state) ? 'failed' : 'unknown';
}

export class GithubRepositoryReader {
  protected readonly repository: string;

  constructor(
    protected readonly grant: Grant,
    protected readonly task: Task,
    protected readonly request: typeof fetch = fetch,
    private readonly tokens?: GitHubInstallationTokenProvider | GitHubInteractiveCredentialProvider,
  ) {
    this.repository = githubRepository(grant);
    requireCode(task.owner === grant.users[0], 'Invalid owner.', 403);
  }

  protected async access(permissions: Permissions) {
    const { app, credential, access } = this.grant.github!;
    requireCode(access !== 'read' || !Object.values(permissions).includes('write'), 'GitHub is read-only.', 403);
    let token = credential ? process.env[credential] : undefined;
    if (this.grant.github!.account) {
      requireCode(this.tokens && 'resolve' in this.tokens, 'Connect GitHub in GAIA integrations.', 403);
      const [owner, name] = this.repository.split('/');
      const issued = await this.tokens.resolve({ userId: this.task.owner, repository: { owner, name },
        operation: Object.values(permissions).includes('write') ? 'write' : 'read' }).catch(() => undefined);
      requireCode(issued && (!issued.expiresAt || issued.expiresAt.getTime() > Date.now() + 30000),
        'Reconnect GitHub or review access to this repository in GAIA integrations.', 403);
      token = issued.token;
    }
    if (app) {
      requireCode(this.tokens && 'createToken' in this.tokens, 'GitHub App unavailable', 403);
      const { appProfile, installationId, repositoryId } = app;
      const issued = await this.tokens
        .createToken({
          appProfile,
          installationId,
          repositoryIds: [repositoryId],
          permissions,
        })
        .catch(() => undefined);
      requireCode(
        issued && issued.expiresAt.getTime() > Date.now() + 30000,
        'GitHub App access unavailable',
        403,
      );
      token = issued.token;
    }
    // Installation tokens can contain punctuation and padding (RFC 6750 b64token).
    requireCode(token && /^[A-Za-z0-9._~+/-]+=*$/.test(token), 'Missing publication credential', 403);
    const authorization = token;
    const api: GitHubApi = (path, body, method) => this.api(authorization, path, body, method);
    let repositoryId: string | undefined;
    if (app || this.grant.github!.account) {
      const info = await api('');
      requireCode(
        (!app || info.id === Number(app.repositoryId)) &&
          (!this.grant.managedRepositoryId || info.id === Number(this.grant.managedRepositoryId)) &&
          typeof info.full_name === 'string' &&
          info.full_name.toLowerCase() === this.repository.toLowerCase() &&
          info.archived === false &&
          info.disabled === false,
        'GitHub repository unavailable or changed',
        409,
      );
      repositoryId = String(info.id);
    }
    return { api, authorization, repositoryId };
  }

  private async api(token: string, path: string, body?: object, method?: 'PUT' | 'PATCH') {
    const endpoint = path === 'graphql' ? 'graphql' : 'repos/' + this.repository + path;
    const response = await this.request('https://api.github.com/' + endpoint, {
      method: method ?? (body ? 'POST' : 'GET'),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      if (body) throw new Error('Confirm the publication status on GitHub before continuing');
      requireCode(false, 'GitHub verification failed', 409);
    }
    if (response.status === 204 || response.status === 202 && response.headers.get('content-length') === '0') return {};
    return response.json() as Promise<Record<string, unknown>>;
  }

  protected async branchHead(api: GitHubApi, branch: string) {
    // A tag and a branch can have the same short name. Resolve only a full head ref.
    const components = branch.split('/');
    requireCode(components.every(part => part && part !== '.' && part !== '..'), 'Invalid branch', 409);
    const remote = await api('/git/ref/heads/' + components.map(encodeURIComponent).join('/'));
    const object = remote.object as { sha?: string; type?: string } | undefined;
    requireCode(remote.ref === 'refs/heads/' + branch && object?.type === 'commit' && typeof object.sha === 'string',
      'Remote changed. Review the current base and head.', 409);
    return object.sha;
  }

  async startingCommit() {
    const { api } = await this.access({ contents: 'read' });
    const head = await this.branchHead(api, this.grant.branch);
    requireCode(/^[0-9a-f]{40}$/.test(head), 'Invalid GitHub commit.', 409);
    return head;
  }

  private async forwardRange(api: GitHubApi, head: string) {
    const base = this.task.base;
    if (!base || base === head || ![base, head].every(id => /^[a-f0-9]{40}$/.test(id))) return;
    // Page two omits the file patches. Only ask for the common ancestor,
    // even when the update spans thousands of commits. For repositories
    // GitHub cannot compare, use the native Git ancestry check instead.
    const info = await api('/compare/' + base + '...' + head + '?per_page=1&page=2').catch(() => undefined);
    if (!info) return;
    const common = info.merge_base_commit as { sha?: string } | undefined;
    const original = info.base_commit as { sha?: string } | undefined;
    if (original?.sha !== base || common?.sha !== base || info.status !== 'ahead') {
      throw new GithubSyncError('history-diverged');
    }
    return { base, request: this.request, confirm: () => this.branchHead(api, this.grant.branch) };
  }

  async withSyncSource<T>(
    expectedHead: string,
    callback: (source: GithubSyncSource) => Promise<T>,
    signal?: AbortSignal,
    managed?: { directory: string; base: string },
  ) {
    signal?.throwIfAborted();
    const branch = this.grant.branch;
    const { api, authorization, repositoryId } = await this.access({ contents: 'read' });
    const local = this.grant.local && {
      owner: this.task.owner, grant: this.grant.id, revision: this.grant.local.revision, repositoryId,
    };
    const range = local && !managed ? await this.forwardRange(api, expectedHead) : undefined;
    return withGithubSyncSource({ repository: this.repository, branch, expectedHead, authorization, managed, local, range },
      callback, signal);
  }

  async checkout(number: number, head: string) {
    const { importPull } = await import('./ImportPull.js');
    const { api } = await this.access({ contents: 'read', pull_requests: 'read' });
    return importPull(api, this.task, this.grant, number, head);
  }

  async issues(kind: string) {
    requireCode(kind === 'issues' || kind === 'pulls');
    const { api } = await this.access(kind === 'pulls' ? { pull_requests: 'read' } : { issues: 'read' });
    const rows = await api('/' + kind + '?state=open&per_page=50');
    requireCode(Array.isArray(rows), 'Invalid GitHub response.', 502);
    return rows.filter(item => kind === 'pulls' || !item.pull_request)
      .map(item => ({ number: item.number, title: String(item.title).slice(0, 240), draft: item.draft }));
  }
}

export class GithubPublication extends GithubRepositoryReader {
  constructor(grant: Grant, task: Task, request: typeof fetch = fetch,
    tokens?: GitHubInstallationTokenProvider | GitHubInteractiveCredentialProvider) {
    super(grant, task, request, tokens);
    requireCode(task.branch === taskBranch(task, grant.branch) && task.commitSha && task.commitRevision === task.review?.revision,
      'Unreviewed publication', 409);
  }

  async reviewStatus() {
    const { api } = await this.access({ contents: 'read', pull_requests: 'read' });
    return new GithubPullRequest(this.repository, this.grant, this.task, api).status();
  }

  private async jobLogs(token: string, id: number) {
    const response = await this.request('https://api.github.com/repos/' + this.repository + '/actions/jobs/' + id + '/logs', {
      headers: { Authorization: 'Bearer ' + token }, redirect: 'manual', signal: AbortSignal.timeout(15000),
    });
    const target = URL.parse(response.headers.get('location') ?? '');
    requireCode(response.status === 302 && target?.protocol === 'https:' && !target.username &&
      !target.password && !target.port &&
      ['.blob.core.windows.net', '.actions.githubusercontent.com', '.actions.github.com'].some(end => target.hostname.endsWith(end)),
      'Job logs unavailable.', 409);
    // Fetch the short-lived signed download without the GitHub authorization header.
    const result = await this.request(target, { redirect: 'error', signal: AbortSignal.timeout(15000) });
    requireCode(result.ok && result.body, 'Job logs unavailable.', 409);
    const reader = result.body.getReader();
    let text = '';
    try {
      while (text.length <= 16000) {
        const { done, value } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
      }
    } finally { await reader.cancel(); }
    return text.replaceAll(token, '[redacted]').slice(0, 16000);
  }

  async operate(json: string, revalidate: () => Promise<void>, approve: (detail: string) => Promise<void>) {
    const { op, input } = parseOperation(json);
    const policy = this.grant.github?.automation;
    const { task } = this;
    requireCode(policy && task.pushed && task.pushed === task.commitSha && !task.mergedSha && !task.pendingPublication,
      'GitHub automation unavailable for this revision.', 403);
    const permissions = operationPermissions(op);
    if (['approve_deployment', 'tag', 'release'].includes(op))
      requireCode(this.grant.github?.access === 'maintain' || !this.grant.github?.account, 'Requires maintain access.', 403);
    if (op === 'approve_deployment') requireCode(this.grant.github?.account === true, 'Use your GAIA GitHub account.', 403);
    const { api, authorization } = await this.access(permissions);
    const verify = async () => {
      await this.check(api, task.branch, task.pushed);
      await revalidate();
    };
    await verify();
    const pull = async () => (await new GithubPullRequest(this.repository, this.grant, task, api).status()).number;
    const result = await executeOperation({ task, repository: this.repository, policy, api, verify, approve,
      pull, logs: id => this.jobLogs(authorization, id) }, op, input);
    await revalidate();
    return result;
  }

  async ci() {
    const sha = this.task.pushed;
    requireCode(
      sha && sha === this.task.commitSha && /^[0-9a-f]{40}$/.test(sha),
      'No matching publication',
      409,
    );
    const { api } = await this.access({ contents: 'read', checks: 'read', statuses: 'read' });
    await this.check(api, this.task.branch, sha);
    const [runs, statuses] = await Promise.all([
      api('/commits/' + sha + '/check-runs?filter=latest&per_page=100'),
      api('/commits/' + sha + '/status?per_page=100'),
    ]);
    requireCode(
      Array.isArray(runs.check_runs) && Array.isArray(statuses.statuses) && statuses.sha === sha,
      'Unable to confirm checks',
      502,
    );
    const truncated =
      runs.total_count !== runs.check_runs.length || statuses.total_count !== statuses.statuses.length;
    const checks = [
      ...runs.check_runs.map((r) => {
        requireCode(r.head_sha === sha && typeof r.name === 'string', 'Unexpected check revision', 502);
        const status = checkStatus(r.status, r.conclusion);
        return { name: r.name.slice(0, 160), status };
      }),
      ...statuses.statuses.map((s) => {
        requireCode(typeof s.context === 'string', 'Unexpected commit status', 502);
        return {
          name: s.context.slice(0, 160),
          status: commitStatus(s.state),
        };
      }),
    ];
    await this.check(api, this.task.branch, sha);
    const includes = (state: string) => checks.some((c) => c.status === state);
    let state = 'passed';
    if (includes('failed')) state = 'failed';
    else if (includes('pending')) state = 'pending';
    else if (truncated || includes('unknown') || !includes('passed')) state = 'unknown';
    return { sha, checks, state, truncated };
  }

  private async check(api: GitHubApi, branch: string, sha?: string) {
    requireCode(sha && await this.branchHead(api, branch) === sha,
      'Remote changed. Review the current base and head.', 409);
  }

  async push(send: (url: string, auth: string) => Promise<unknown>, confirm?: () => Promise<void>,
      prepare?: (url: string, auth: string) => Promise<void>) {
    const { api, authorization } = await this.access({ contents: 'write' });
    await this.check(api, this.grant.branch, this.task.base);
    const auth = 'Basic ' + Buffer.from('x-access-token:' + authorization).toString('base64');
    const url = 'https://github.com/' + this.repository + '.git';
    if (prepare) {
      await prepare(url, auth);
      await this.check(api, this.grant.branch, this.task.base);
    }
    await confirm?.();
    try {
      await send(url, auth);
    } catch {
      // A transport failure after Git accepted the ref is ambiguous. Only read it back.
    }
    try {
      await this.check(api, this.task.branch, this.task.commitSha);
    } catch {
      throw new Error('Push needs manual confirmation');
    }
  }

  private confirmedDraft(value: unknown, title: string, standard = false) {
    const pr = value as Record<string, unknown> | undefined;
    const matches = (side: unknown, ref: string, sha?: string) => {
      const branch = side as { sha?: string; ref?: string; repo?: { full_name?: string } } | undefined;
      return (
        branch?.ref === ref &&
        branch.sha === sha &&
        branch.repo?.full_name?.toLowerCase() === this.repository.toLowerCase()
      );
    };
    if (
      !pr ||
      !Number.isSafeInteger(pr.number) ||
      Number(pr.number) < 1 ||
      pr.draft !== !standard ||
      pr.state !== 'open' ||
      pr.title !== title ||
      !matches(pr.head, this.task.branch, this.task.commitSha) ||
      !matches(pr.base, this.grant.branch, this.task.base)
    )
      throw new Error('Unconfirmed draft response');
    return 'https://github.com/' + this.repository + '/pull/' + pr.number;
  }

  private async findDraft(api: GitHubApi, title: string, standard = false) {
    const query = new URLSearchParams({
      state: 'open',
      head: this.repository.split('/')[0] + ':' + this.task.branch,
      base: this.grant.branch,
      per_page: '2',
    });
    const list = await api('/pulls?' + query);
    if (!Array.isArray(list) || list.length > 1) throw new Error('Ambiguous draft response');
    return list.length ? this.confirmedDraft(list[0], title, standard) : undefined;
  }

  private async verifyInterruptedTurn(head: string) {
    const task = this.task;
    requireCode(task.github && task.commitSha === head && task.pushed === head &&
      task.review && task.review.revision === task.commitRevision && !task.mergedSha,
      'Verify the interrupted checkout before continuing', 409);
    const { api } = await this.access(task.pullRequest ? { contents: 'read', pull_requests: 'read' } : { contents: 'read' });
    await this.check(api, this.grant.branch, task.base);
    await this.check(api, task.branch, head);
    if (task.pullRequest) {
      const status = await new GithubPullRequest(this.repository, this.grant, task, api).status();
      task.pullRequestReady = !status.draft || undefined;
    }
  }

  // Read-only reconciliation after a crash or a lost acknowledgement. Missing or
  // ambiguous evidence is never treated as permission to retry the write.
  async reconcile() {
    if (this.task.interruptedGithubHead && !this.task.pendingPublication) {
      return this.verifyInterruptedTurn(this.task.interruptedGithubHead);
    }
    const pending = this.task.pendingPublication;
    requireCode(pending && pending.sha === this.task.commitSha, 'Publication needs manual review', 409);
    const { api } = await this.access(
      pending.action !== 'push' ? { contents: 'read', pull_requests: 'read' } : { contents: 'read' },
    );
    if (pending.action === 'merge' || pending.action === 'ready') {
      const pull = new GithubPullRequest(this.repository, this.grant, this.task, api);
      return pending.action === 'ready' ? pull.confirmReady() : pull.confirmMerge();
    }
    await this.check(api, this.grant.branch, this.task.base);
    await this.check(api, this.task.branch, pending.sha);
    if (pending.action === 'draft') {
      requireCode(pending.title && this.task.pushed === pending.sha, 'Draft needs manual review', 409);
      const draft = await this.findDraft(api, pending.title, pending.standard);
      if (draft && pending.standard) this.task.pullRequestReady = true;
      requireCode(draft, 'Draft needs manual review', 409);
      this.task.pullRequest = draft;
    } else this.task.pushed = pending.sha;
  }

  async ready(confirm: () => Promise<void>) {
    const { api } = await this.access({ contents: 'read', pull_requests: 'write' });
    await new GithubPullRequest(this.repository, this.grant, this.task, api).ready(confirm);
  }

  async merge(branch: string, confirm: () => Promise<void>) {
    requireCode(this.grant.github?.allowMerge === true && branch === this.task.branch &&
      this.task.pullRequestReady && this.task.pullRequest && !this.task.mergedSha, 'Confirm the exact task branch', 409);
    const ci = await this.ci();
    requireCode(ci.state === 'passed' && !ci.truncated && ci.checks.every(c => c.status === 'passed' || c.status === 'skipped'),
      'Current GitHub checks must pass before merging', 409);
    const { api } = await this.access({ contents: 'write', pull_requests: 'read' });
    await new GithubPullRequest(this.repository, this.grant, this.task, api).merge(confirm);
  }

  async draft(title: string, confirm?: () => Promise<void>, standard = false) {
    requireCode(!standard || this.grant.github?.allowChatReady === true && this.grant.github?.allowChatDraft === true,
      'Opening a standard PR is disabled.', 403);
    const t = this.task;
    requireCode(
      !t.pullRequest && t.pushed === t.commitSha && title.trim() && !/[\r\n]/.test(title),
      'Review the pushed commit first',
      409,
    );
    const { api } = await this.access({ contents: 'read', pull_requests: 'write' });
    await this.check(api, this.grant.branch, t.base);
    await this.check(api, t.branch, t.commitSha);
    const existing = await this.findDraft(api, title, standard);
    if (existing) return existing;
    await confirm?.();
    let response;
    try {
      response = await api('/pulls', { head: t.branch, base: this.grant.branch, title, draft: !standard });
    } catch {
      // Never retry a write blindly. The response may have been lost after creation.
      try {
        const found = await this.findDraft(api, title, standard);
        if (found) return found;
      } catch {
        /* Leave the operation blocked for manual reconciliation. */
      }
      throw new Error('Check GitHub for a draft before continuing');
    }
    return this.confirmedDraft(response, title, standard);
  }
}
