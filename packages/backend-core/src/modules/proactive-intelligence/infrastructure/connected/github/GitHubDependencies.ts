import { z } from 'zod';
import type { GitHubInteractiveCredentialProvider } from '../../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js';
import type { IntegrationAppService } from '../../../../integrations/application/services/integrations/IntegrationAppService.js';
import { iso, type Candidate } from '../../../domain/Insight.js';
import { responseError, SourceError } from '../SourceChecks.js';
import {
  commitments,
  collectBounded,
  consentSince,
  key,
  type Binding,
  type Connector,
  type ReadContext,
} from '../Binding.js';

const repository = z.object({
  id: z.number().int().positive(),
  full_name: z.string().regex(/^[\w-]{1,100}\/[\w.-]{1,140}$/),
});
const pullRequest = z.object({
  number: z.number().int().positive(),
  state: z.enum(['open', 'closed']),
  merged: z.boolean(),
  merged_at: z.string().nullable(),
  head: z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/i) }),
  base: z.object({ repo: repository }),
});
const checks = z.object({
  total_count: z.number().int().nonnegative(),
  check_runs: z.array(
    z.object({
      head_sha: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
      name: z.string().max(256),
      completed_at: z.string().nullable(),
    }),
  ),
});

type Repo = z.infer<typeof repository>;
type Pull = z.infer<typeof pullRequest>;
type Linked = Awaited<ReturnType<IntegrationAppService['listConnectedIntegrations']>>['integrations'][number];
type Reading = { title: string; observed: number; excerpt: string };

interface Selection {
  account: Linked;
  identityId: string;
  repo: Repo;
  id: string;
}

const excludedLink =
  /\b(?:unrelated|regardless|not|never|no longer|workaround|already|previously|was blocked|hypothetical|example|said|won['’]t)\b|\?/i;
const dependencyPrefix =
  /\b(?:blocked by|depends on|waiting for|wait for|after|once|when|until)\s*(?:the\s+)?\(?$/i;
const dependencySuffix = /^\)?\s+(?:is (?:a |the )?blocker|blocks|is blocking)\b/i;
const namedReference =
  /(?:^|[\s(])([\w-]+\/[\w.-]+)(?:\s+(?:pr|pull request)\s*)?#([1-9]\d{0,8})(?=$|[\s),;]|\.(?!\d))/i;
const leadingNumber =
  /(?:^|[\s(])(?:pr|pull request)\s*#([1-9]\d{0,8})\s+(?:in|of|for)\s+([\w-]+\/[\w.-]+?)(?=$|[\s),;]|\.(?:\s|$))/i;
const pullURL =
  /(?:^|[\s(])https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/pull\/([1-9]\d{0,8})(?=$|[\s),;]|\.(?!\d))/i;

/** Require a single exact repository, number and nearby dependency phrase. */
export function dependencyNumber(text: string, repositoryName: string): number | undefined {
  if (excludedLink.test(text) || text.match(/#\d|\/pull\/\d/gi)?.length !== 1) return;
  const leading = leadingNumber.exec(text);
  const hit = leading ?? namedReference.exec(text) ?? pullURL.exec(text);
  if (!hit || hit[leading ? 2 : 1].toLowerCase() !== repositoryName.toLowerCase()) return;
  const before = text.slice(0, hit.index);
  const after = text.slice(hit.index + hit[0].length);
  if (!dependencyPrefix.test(before) && !dependencySuffix.test(after)) return;
  return Number(hit[leading ? 1 : 2]);
}

async function github<T>(path: string, token: string, schema: z.ZodType<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  const response = await fetch('https://api.github.com' + path, {
    signal,
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'GAIA-Insights',
    },
  });
  if (!response.ok) throw responseError(response);
  return schema.parse(await response.json());
}

async function repositories(account: Linked, token: string, signal: AbortSignal) {
  const result: Repo[] = [];
  const installation = account.authType === 'app_installation';
  if (installation && !/^\d+$/.test(account.providerAccountId)) return [];
  for (let page = 1; page <= 3; page++) {
    const suffix = 'per_page=100&page=' + page;
    const rows = installation
      ? (
          await github(
            '/user/installations/' + account.providerAccountId + '/repositories?' + suffix,
            token,
            z.object({ repositories: z.array(repository) }),
            signal,
          )
        ).repositories
      : await github('/user/repos?sort=pushed&' + suffix, token, z.array(repository), signal);
    result.push(...rows);
    if (rows.length < 100) break;
  }
  // Catalog only. Never use a missing row to infer a repository or pull request was deleted.
  return result;
}

function matches(pull: Pull, repo: Repo, number: number) {
  return (
    pull.number === number &&
    pull.base.repo.id === repo.id &&
    pull.base.repo.full_name.toLowerCase() === repo.full_name.toLowerCase()
  );
}

async function readEvidence(
  repo: Repo,
  number: number,
  token: string,
  signal: AbortSignal,
): Promise<Reading | undefined> {
  const root = '/repos/' + repo.full_name;
  const path = root + '/pulls/' + number;
  const pr = await github(path, token, pullRequest, signal);
  if (!matches(pr, repo, number)) return;
  const head = pr.head.sha;
  if (pr.merged && pr.merged_at && pr.state === 'closed') {
    return {
      title: 'Dependency merged',
      observed: Date.parse(pr.merged_at),
      excerpt: 'Merged · Head ' + head,
    };
  }
  if (pr.state !== 'open') return;
  return failedCheck(repo, pr, token, signal);
}

async function failedCheck(repo: Repo, pr: Pull, token: string, signal: AbortSignal) {
  const root = '/repos/' + repo.full_name;
  const path = root + '/pulls/' + pr.number;
  const head = pr.head.sha;
  const runs = await github(
    root + '/commits/' + head + '/check-runs?filter=latest&per_page=100',
    token,
    checks,
    signal,
  );
  if (runs.total_count !== runs.check_runs.length) throw new SourceError('incomplete');
  const failure = runs.check_runs.find(
    (check) =>
      check.head_sha === head &&
      check.status === 'completed' &&
      check.conclusion === 'failure' &&
      check.completed_at,
  );
  if (!failure?.completed_at) return;
  const current = await github(path, token, pullRequest, signal);
  if (!matches(current, repo, pr.number) || current.head.sha !== head || current.state !== 'open') return;
  return {
    title: 'Dependency check failed',
    observed: Date.parse(failure.completed_at),
    excerpt: failure.name + ' failed · Head ' + head,
  };
}

async function primary(service: Pick<IntegrationAppService, 'listConnectedIntegrations'>, userId: string) {
  const { integrations } = await service.listConnectedIntegrations(userId);
  return integrations.find(
    (row) =>
      row.provider === 'github' &&
      row.isPrimary &&
      (row.authType === 'oauth' || row.authType === 'app_installation'),
  );
}

function bindingKey(account: Linked) {
  return key(account.providerAccountId, account.authType, String(new Date(account.createdAt).getTime()));
}

export class GitHubDependencies implements Connector {
  constructor(
    private readonly accounts: Pick<IntegrationAppService, 'listConnectedIntegrations'>,
    private readonly credentials: GitHubInteractiveCredentialProvider,
  ) {}

  async bindings(userId: string, signal: AbortSignal, grants?: readonly string[]): Promise<Binding[]> {
    const account = await primary(this.accounts, userId);
    if (!account) return [];
    const prefix = 'github:' + bindingKey(account) + ':';
    if (grants && !grants.some((id) => id.startsWith(prefix))) return [];
    const access = await this.credentials.resolve({ userId, operation: 'list', includeIdentity: true });
    const identity = access.identity;
    if (!identity || !this.validIdentity(account, access.strategy, identity.id)) return [];
    const repos = await repositories(account, access.token, signal);
    return repos.map((repo) => {
      const id = prefix + key(identity.id, String(repo.id), repo.full_name);
      const label = identity.login + ' · ' + repo.full_name;
      const description = 'Verify PR references in commitments, including merged state and failed head checks.';
      const selection = { account, identityId: identity.id, repo, id };
      return {
        source: { id, kind: 'github', label, description },
        read: (context, abort) => this.read(selection, context, abort),
      };
    });
  }

  private validIdentity(account: Linked, strategy: string, identityId: string) {
    if (account.authType === 'oauth') return strategy === 'oauth' && account.providerAccountId === identityId;
    return strategy === 'github_app_user';
  }

  private async read(selection: Selection, context: ReadContext, signal: AbortSignal) {
    const { account, repo, identityId } = selection;
    const userId = context.account.userId;
    const linked = commitments(context).flatMap((item) => {
      const number = dependencyNumber(item.summary, repo.full_name);
      return number ? [{ number, item }] : [];
    });
    if (!linked.length) return [];
    if (linked.length > 5) context.failed?.(selection.id, new SourceError('incomplete'));
    const [owner, name] = repo.full_name.split('/');
    const access = await this.credentials.resolve({
      userId,
      operation: 'read',
      repository: { owner, name },
      includeIdentity: true,
    });
    if (access.identity?.id !== identityId || !this.validIdentity(account, access.strategy, identityId))
      throw new SourceError('blocked');
    const rows = await collectBounded(
      linked.slice(0, 5),
      async ({ number, item }) => {
        const reading = await readEvidence(repo, number, access.token, signal);
        if (!reading) return [];
        return dependency(context, selection, number, item, reading);
      },
      signal,
      (error) => context.failed?.(selection.id, error),
    );
    const current = await primary(this.accounts, userId);
    if (!current || bindingKey(current) !== bindingKey(account)) throw new SourceError('blocked');
    return rows;
  }
}

function dependency(
  context: ReadContext,
  selection: Selection,
  number: number,
  item: Candidate,
  reading: Reading,
): Candidate[] {
  const { now, scope, account } = context;
  const after = Math.max(
    consentSince(account, selection.id),
    ...item.evidence.map((e) => Date.parse(e.observedAt)),
  );
  if (!Number.isFinite(reading.observed) || reading.observed < after || reading.observed > now) return [];
  const label = selection.repo.full_name + '#' + number;
  return [
    {
      ...scope,
      key: key(item.key, selection.id, String(number)),
      kind: 'dependency',
      title: reading.title + ' · ' + label,
      summary: item.summary,
      urgent: false,
      classification: 'verified',
      why: 'You linked this pull request to a commitment. Other requirements and overall readiness are unverified.',
      verifiedAt: iso(now),
      expiresAt: item.expiresAt,
      actions: ['draft', 'investigate'],
      evidence: [
        ...item.evidence,
        {
          source: selection.id,
          label,
          excerpt: reading.excerpt,
          observedAt: iso(reading.observed),
          url: 'https://github.com/' + selection.repo.full_name + '/pull/' + number,
        },
      ],
    },
  ];
}
