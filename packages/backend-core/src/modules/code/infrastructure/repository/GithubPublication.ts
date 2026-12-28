import type { GitHubInstallationTokenProvider } from '../../../../shared/integrations/github/GitHubInstallationTokenProvider.js';
import { requireCode, type Grant, type Task } from '../../domain/Session.js';

type Permissions = Readonly<Record<string, 'read' | 'write'>>;

type GitHubApi = (path: string, body?: object) => Promise<Record<string, unknown>>;

function validId(id: string) {
  return typeof id === 'string' && /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
}

function validCredential({ credential, app }: NonNullable<Grant['github']>) {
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
    /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(config.repository) &&
      !config.repository.endsWith('.git'),
    'Invalid destination',
    403,
  );
  return config.repository;
}

export class GithubPublication {
  private readonly repository: string;

  constructor(
    private grant: Grant,
    private task: Task,
    private request: typeof fetch = fetch,
    private readonly tokens?: GitHubInstallationTokenProvider,
  ) {
    this.repository = githubRepository(grant);
    requireCode(
      task.owner === grant.users[0] &&
        task.branch === 'gaia/' + task.id &&
        task.commitSha &&
        task.commitRevision === task.review?.revision,
      'Unreviewed publication',
      409,
    );
  }

  private async access(permissions: Permissions) {
    const { app, credential } = this.grant.github!;
    let token = credential ? process.env[credential] : undefined;
    if (app) {
      requireCode(this.tokens, 'GitHub App unavailable', 403);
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
    const api: GitHubApi = (path, body) => this.api(authorization, path, body);
    if (app) {
      const info = await api('');
      requireCode(
        info.id === Number(app.repositoryId) &&
          typeof info.full_name === 'string' &&
          info.full_name.toLowerCase() === this.repository.toLowerCase() &&
          info.archived === false &&
          info.disabled === false,
        'GitHub repository unavailable or changed',
        409,
      );
    }
    return { api, authorization };
  }

  private async api(token: string, path: string, body?: object) {
    const response = await this.request('https://api.github.com/repos/' + this.repository + path, {
      method: body ? 'POST' : 'GET',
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
      if (body) throw Error('Confirm draft status with GitHub before continuing');
      requireCode(false, 'GitHub verification failed', 409);
    }
    return response.json() as Promise<Record<string, unknown>>;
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
        const status =
          r.status !== 'completed'
            ? ['queued', 'in_progress', 'pending', 'requested', 'waiting'].includes(r.status)
              ? 'pending'
              : 'unknown'
            : r.conclusion === 'success'
              ? 'passed'
              : ['skipped', 'neutral'].includes(r.conclusion)
                ? 'skipped'
                : [
                      'failure',
                      'timed_out',
                      'action_required',
                      'cancelled',
                      'startup_failure',
                      'stale',
                    ].includes(r.conclusion)
                  ? 'failed'
                  : 'unknown';
        return { name: r.name.slice(0, 160), status };
      }),
      ...statuses.statuses.map((s) => {
        requireCode(typeof s.context === 'string', 'Unexpected commit status', 502);
        return {
          name: s.context.slice(0, 160),
          status:
            s.state === 'success'
              ? 'passed'
              : s.state === 'pending'
                ? 'pending'
                : ['error', 'failure'].includes(s.state)
                  ? 'failed'
                  : 'unknown',
        };
      }),
    ];
    await this.check(api, this.task.branch, sha);
    const includes = (state: string) => checks.some((c) => c.status === state);
    const state = includes('failed')
      ? 'failed'
      : includes('pending')
        ? 'pending'
        : truncated || includes('unknown') || !includes('passed')
          ? 'unknown'
          : 'passed';
    return { sha, checks, state, truncated };
  }

  private async check(api: GitHubApi, branch: string, sha?: string) {
    const remote = await api('/commits/' + encodeURIComponent(branch));
    requireCode(sha && remote.sha === sha, 'Remote changed. Review the current base and head.', 409);
  }

  async push(send: (url: string, auth: string) => Promise<unknown>, confirm?: () => Promise<void>) {
    const { api, authorization } = await this.access({ contents: 'write' });
    await this.check(api, this.grant.branch, this.task.base);
    await confirm?.();
    const auth = 'Basic ' + Buffer.from('x-access-token:' + authorization).toString('base64');
    try {
      await send('https://github.com/' + this.repository + '.git', auth);
    } catch {
      // A transport failure after Git accepted the ref is ambiguous. Only read it back.
    }
    try {
      await this.check(api, this.task.branch, this.task.commitSha);
    } catch {
      throw Error('Push needs manual confirmation');
    }
  }

  private confirmedDraft(value: unknown, title: string) {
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
      pr.draft !== true ||
      pr.state !== 'open' ||
      pr.title !== title ||
      !matches(pr.head, this.task.branch, this.task.commitSha) ||
      !matches(pr.base, this.grant.branch, this.task.base)
    )
      throw Error('Unconfirmed draft response');
    return 'https://github.com/' + this.repository + '/pull/' + pr.number;
  }

  private async findDraft(api: GitHubApi, title: string) {
    const query = new URLSearchParams({
      state: 'open',
      head: this.repository.split('/')[0] + ':' + this.task.branch,
      base: this.grant.branch,
      per_page: '2',
    });
    const list = await api('/pulls?' + query);
    if (!Array.isArray(list) || list.length > 1) throw Error('Ambiguous draft response');
    return list.length ? this.confirmedDraft(list[0], title) : undefined;
  }

  // Read-only reconciliation after a crash or a lost acknowledgement. Missing or
  // ambiguous evidence is never treated as permission to retry the write.
  async reconcile() {
    const pending = this.task.pendingPublication;
    requireCode(pending && pending.sha === this.task.commitSha, 'Publication needs manual review', 409);
    const { api } = await this.access(
      pending.action === 'draft' ? { contents: 'read', pull_requests: 'read' } : { contents: 'read' },
    );
    await this.check(api, this.grant.branch, this.task.base);
    await this.check(api, this.task.branch, pending.sha);
    if (pending.action === 'draft') {
      requireCode(pending.title && this.task.pushed === pending.sha, 'Draft needs manual review', 409);
      const draft = await this.findDraft(api, pending.title);
      requireCode(draft, 'Draft needs manual review', 409);
      this.task.pullRequest = draft;
    } else this.task.pushed = pending.sha;
  }

  async draft(title: string, confirm?: () => Promise<void>) {
    const t = this.task;
    requireCode(
      !t.pullRequest && t.pushed === t.commitSha && title.trim() && !/[\r\n]/.test(title),
      'Review the pushed commit first',
      409,
    );
    const { api } = await this.access({ contents: 'read', pull_requests: 'write' });
    await this.check(api, this.grant.branch, t.base);
    await this.check(api, t.branch, t.commitSha);
    const existing = await this.findDraft(api, title);
    if (existing) return existing;
    await confirm?.();
    let response;
    try {
      response = await api('/pulls', { head: t.branch, base: this.grant.branch, title, draft: true });
    } catch {
      // Never retry a write blindly. The response may have been lost after creation.
      try {
        const found = await this.findDraft(api, title);
        if (found) return found;
      } catch {
        /* Leave the operation blocked for manual reconciliation. */
      }
      throw Error('Check GitHub for a draft before continuing');
    }
    return this.confirmedDraft(response, title);
  }
}
