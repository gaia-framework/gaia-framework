import { linkedPatch } from '../domain/ReleaseOperation.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../../shared/types/errorTypes.js';
import type { GitHubInteractiveCredentialProvider } from '../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js';
import type { IntegrationAppService } from '../../integrations/application/services/integrations/IntegrationAppService.js';
import type { InsightService } from '../../proactive-intelligence/application/InsightService.js';
import {
  gitHubGrant,
  GitHubDependencies,
} from '../../proactive-intelligence/infrastructure/connected/github/GitHubDependencies.js';
import type { Assignment, Step, Scope } from '../domain/Assignment.js';
import { prepareDependency } from './preparation/DependencyPatch.js';
import { releaseEvidence } from './ReleaseEvidence.js';

const repository = z.string().regex(/^[\w-]{1,100}\/[a-z0-9_][\w.-]{0,99}$/i);
const ref = z
  .string()
  .regex(/^[\w-][\w./-]{0,90}$/)
  .refine((s) => !s.includes('..') && !s.endsWith('/') && !s.includes('//'));
const request = z.tuple([z.literal('draft-pr'), repository, ref, ref]);
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const branch = z.object({ name: z.string(), commit: z.object({ sha }) });
const metadata = z.object({
  id: z.int().positive(),
  full_name: z.string(),
  private: z.boolean(),
  archived: z.boolean(),
  permissions: z.object({ push: z.boolean() }).optional(),
});
const side = z.object({ sha, ref: z.string(), repo: z.object({ id: z.int() }) });
const pull = z.object({
  number: z.int().positive(),
  user: z.object({ id: z.int().positive() }).nullable(),
  head: side,
  base: side,
  draft: z.boolean(),
  state: z.string(),
  body: z.string().nullable(),
  title: z.string(),
});
const denied = () =>
  new AppError(403, 'Check GitHub access, the selected repository and investigation permissions.');
const invalid = () =>
  new AppError(400, 'Use draft-pr owner/repo source-branch target-branch with two different branches.');
function target(label: string) {
  const result = request.safeParse(label.split(' '));
  if (!result.success || result.data[2] === result.data[3]) throw invalid();
  const [, repo, head, base] = result.data;
  return { repo, head, base };
}
async function github<T>(path: string, token: string, schema: z.ZodType<T>, body?: object) {
  const response = await fetch('https://api.github.com/repos/' + path, {
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'GAIA-Activity',
    },
  });
  if (!response.ok || response.headers.get('link')?.includes('rel="next"')) throw denied();
  return schema.parse(await response.json());
}
function marker(a: Assignment, s: Step) {
  return (
    '<!-- GAIA review ' +
    createHash('sha256')
      .update(a.id + ':' + a.steps.indexOf(s))
      .digest('hex') +
    ' -->'
  );
}
const title = (head: string, base: string) => 'Review ' + head + ' for ' + base;

interface Reviewer {
  info: z.infer<typeof metadata>;
  login: string;
  authorId: string;
}

function description(reviewer: Reviewer, head: string, base: string, headSha: string, baseSha: string) {
  const { info, login, authorId } = reviewer;
  const visibility = info.private ? 'private' : 'PUBLIC';
  return (
    `Open a ${visibility} draft pull request in ${info.full_name} (repository ${info.id}) ` +
    `as ${login} (GitHub ID ${authorId}). Title “${title(head, base)}”. ` +
    `Compare ${head} @ ${headSha} into ${base} @ ${baseSha}. No merge or branch update.`
  );
}

function reviewedSource(patch: Step) {
  return (
    'the result of ' +
    patch.label +
    ' (diff SHA-256 ' +
    createHash('sha256')
      .update(patch.patch ?? '')
      .digest('hex') +
    ')'
  );
}
function sourceBefore(a: Assignment, label: string) {
  const index = a.steps.findIndex((s) => s.label === label);
  return linkedPatch(a.steps.slice(0, index), label);
}

function matchesDraft(
  p: z.infer<typeof pull>,
  reviewer: Reviewer,
  a: Assignment,
  s: Step,
  head: string,
  base: string,
) {
  if (!p.user || String(p.user.id) !== reviewer.authorId || !p.draft || p.state !== 'open') return false;
  if (p.head.repo.id !== reviewer.info.id || p.base.repo.id !== reviewer.info.id) return false;
  if (p.head.ref !== head || p.base.ref !== base) return false;
  const previous = sourceBefore(a, s.label);
  if (previous && p.head.sha !== previous.executionId) return false;
  return (
    p.body === marker(a, s) &&
    p.title === title(head, base) &&
    s.detail ===
      description(reviewer, head, base, previous ? reviewedSource(previous) : p.head.sha, p.base.sha)
  );
}

export class RepositoryAction {
  constructor(
    private readonly insights: InsightService,
    private readonly accounts: Pick<IntegrationAppService, 'listConnectedIntegrations'>,
    private readonly credentials: GitHubInteractiveCredentialProvider,
    private readonly enabled: boolean,
    private readonly resolverImage?: string,
  ) {}
  private async selectedBindings(owner: string, scope: Scope, repositories: string[]) {
    const grants = await this.insights.delegationRepositories(owner, scope);
    if (!this.enabled || !grants.length) throw denied();
    const bindings = await new GitHubDependencies(this.accounts, this.credentials).bindings(
      owner,
      AbortSignal.timeout(12000),
      grants,
    );
    // A repository can recur across catalog pages as the sort order changes.
    // A repeat cannot stand in for a missing repository or hide a changed identity.
    const requested = new Set(repositories.map((repo) => repo.toLowerCase()));
    const selected = new Map<string, (typeof bindings)[number]>();
    for (const binding of bindings) {
      const name = binding.repository?.toLowerCase();
      if (!name || !requested.has(name)) continue;
      const prior = selected.get(name);
      if (!binding.repositoryId || !grants.includes(binding.source.id)) throw denied();
      if (prior && prior.source.id !== binding.source.id) throw denied();
      selected.set(name, binding);
    }
    return [...requested].map((name) => {
      const binding = selected.get(name);
      if (!binding) throw denied();
      return binding;
    });
  }
  async selected(owner: string, scope: Scope, repositories: string[]) {
    const bindings = await this.selectedBindings(owner, scope, repositories);
    return bindings.map((binding) => binding.source.id);
  }
  async access(owner: string, scope: Scope, repo: string, write = false) {
    if (!this.enabled || !repository.safeParse(repo).success) throw denied();
    const [binding] = await this.selectedBindings(owner, scope, [repo]);
    if (!binding?.repositoryId) throw denied();
    const { integrations } = await this.accounts.listConnectedIntegrations(owner);
    const account = integrations.find(
      (row) =>
        row.provider === 'github' && row.isPrimary && ['oauth', 'app_installation'].includes(row.authType),
    );
    if (!account) throw denied();
    const [org, name] = repo.split('/');
    const app = account.authType === 'app_installation';
    const access = await this.credentials.resolve({
      userId: owner,
      operation: write ? 'write' : 'read',
      repository: { owner: org, name },
      includeIdentity: true,
      ...(app
        ? { installation: { id: account.providerAccountId, repositoryId: binding.repositoryId } }
        : {}),
    });
    if (
      !access.identity ||
      access.strategy !== (app ? 'github_app_user' : 'oauth') ||
      (!app && account.providerAccountId !== access.identity.id)
    )
      throw denied();
    const info = await github(repo, access.token, metadata);
    if (
      info.full_name.toLowerCase() !== repo.toLowerCase() ||
      info.archived ||
      (write && !info.permissions?.push)
    )
      throw denied();
    const grant = gitHubGrant(account, access.identity.id, String(info.id), info.full_name);
    if (grant !== binding.source.id) throw denied();
    return { token: access.token, info, login: access.identity.login, authorId: access.identity.id, grant };
  }
  async verify(owner: string, scope: Scope, label: string) {
    const repo = label.split(' ')[1].split('#')[0];
    const access = await this.access(owner, scope, repo);
    const result = label.startsWith('patch ')
      ? await prepareDependency(label, access.token, AbortSignal.timeout(120000), this.resolverImage)
      : await releaseEvidence(label, access.token, AbortSignal.timeout(15000));
    if (!(await this.insights.delegationRepositories(owner, scope)).includes(access.grant)) throw denied();
    return result;
  }
  async linkedDraft(owner: string, scope: Scope, label: string, previous: Step) {
    const { repo, head, base } = target(label);
    const access = await this.access(owner, scope, repo, true);
    const ref = await github(repo + '/branches/' + encodeURIComponent(base), access.token, branch);
    if (ref.name !== base || !previous.patch) throw invalid();
    return description(access, head, base, reviewedSource(previous), ref.commit.sha);
  }
  private async snapshot(owner: string, scope: Scope, label: string, write = false) {
    const { repo, head, base } = target(label);
    const access = await this.access(owner, scope, repo, write);
    const read = (r: string) => github(repo + '/branches/' + encodeURIComponent(r), access.token, branch);
    const [h, b] = await Promise.all([read(head), read(base)]);
    if (h.name !== head || b.name !== base || h.commit.sha === b.commit.sha) throw invalid();
    const previous = 'id' in scope && 'steps' in scope ? sourceBefore(scope as Assignment, label) : undefined;
    if (previous && (previous.status !== 'verified' || previous.executionId !== h.commit.sha)) throw denied();
    const detail = description(
      access,
      head,
      base,
      previous ? reviewedSource(previous) : h.commit.sha,
      b.commit.sha,
    );
    return { access, repo, head, base, detail };
  }
  async preview(owner: string, scope: Scope, label: string) {
    return (await this.snapshot(owner, scope, label)).detail;
  }
  async dispatch(owner: string, a: Assignment, s: Step, fence?: (grant: string) => Promise<void>) {
    const { repo, head, base, access, detail } = await this.snapshot(owner, a, s.label, true);
    const grants = await this.insights.delegationRepositories(owner, a);
    if (!grants.includes(access.grant) || detail !== s.detail || Date.now() >= Date.parse(a.expiresAt))
      throw denied();
    await fence?.(access.grant);
    const created = await github(repo + '/pulls', access.token, pull, {
      title: title(head, base),
      head,
      base,
      draft: true,
      body: marker(a, s),
    });
    if (!matchesDraft(created, access, a, s, head, base)) throw denied();
    return String(created.number);
  }
  async receipt(owner: string, a: Assignment, s: Step) {
    const { repo, head, base } = target(s.label);
    const access = await this.access(owner, a, repo);
    const query = new URLSearchParams({
      state: 'all',
      head: repo.split('/')[0] + ':' + head,
      base,
      per_page: '100',
    });
    const candidates = await github(repo + '/pulls?' + query, access.token, z.array(pull));
    const found = candidates.filter((candidate) => matchesDraft(candidate, access, a, s, head, base));
    if (!(await this.insights.delegationRepositories(owner, a)).includes(access.grant)) throw denied();
    return found.length === 1 ? String(found[0].number) : undefined;
  }
}
