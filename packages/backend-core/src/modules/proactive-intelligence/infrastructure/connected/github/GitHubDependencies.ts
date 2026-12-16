import { z } from 'zod';
import type { Account } from '../../../application/Ports.js';
import { comparePassing, type Investigate } from './Comparison.js';
import { failureInvestigation } from './FailureInvestigation.js';
import { ConsumerDiscovery } from './ConsumerDiscovery.js';
import { repositoryProof } from './ReleaseChecks.js';
import type { Tracker, Proof } from '../../../domain/continuity/Tracking.js';
import { investigating } from '../../../application/continuity/GoalProgress.js';
import type { GitHubInteractiveCredentialProvider } from '../../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js';
import type { IntegrationAppService } from '../../../../integrations/application/services/integrations/IntegrationAppService.js';
import { iso, type Candidate } from '../../../domain/Insight.js';
import { responseError, SourceError } from '../SourceChecks.js';
import { pullReadiness, type Reading } from './GitHubReadiness.js';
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
  base: z.object({
    repo: repository,
    sha: z
      .string()
      .regex(/^[a-f0-9]{40}$/i)
      .optional(),
  }),
  updated_at: z.string().datetime().optional(),
  draft: z.boolean().optional(),
  mergeable: z.boolean().nullable().optional(),
  mergeable_state: z.string().optional(),
});
const checks = z.object({
  total_count: z.number().int().nonnegative(),
  check_runs: z.array(
    z.object({
      head_sha: z.string(),
      app: z.object({ id: z.number().int().positive() }).nullish(),
      id: z.number().int().positive().optional(),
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
  if (path.includes('/check-runs?') && response.headers.get('link')?.includes('rel="next"'))
    throw new SourceError('incomplete');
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
  investigate: boolean | Investigate = false,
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
  if (pr.state !== 'open' || pr.merged || pr.merged_at) return;
  const reading = await openEvidence(repo, pr, token, signal, investigate);
  if (!reading) return;
  const current = await github(path, token, pullRequest, signal);
  if (
    !matches(current, repo, number) ||
    current.head.sha !== head ||
    current.state !== 'open' ||
    current.merged ||
    current.merged_at ||
    current.base.sha !== pr.base.sha ||
    current.updated_at !== pr.updated_at ||
    current.draft !== pr.draft ||
    current.mergeable !== pr.mergeable ||
    current.mergeable_state !== pr.mergeable_state
  )
    return;
  return reading;
}

async function openEvidence(
  repo: Repo,
  pr: Pull,
  token: string,
  signal: AbortSignal,
  investigate: boolean | Investigate,
) {
  const root = '/repos/' + repo.full_name;
  const head = pr.head.sha;
  const runs = await github(
    root + '/commits/' + head + '/check-runs?filter=latest&per_page=100',
    token,
    checks,
    signal,
  );
  if (
    runs.total_count !== runs.check_runs.length ||
    runs.total_count > 100 ||
    runs.check_runs.some((check) => check.head_sha !== head)
  )
    throw new SourceError('incomplete');
  const failure = runs.check_runs.find(
    (check) =>
      check.head_sha === head &&
      check.status === 'completed' &&
      check.conclusion === 'failure' &&
      check.completed_at,
  );
  if (failure?.completed_at) {
    const at = Date.parse(failure.completed_at);
    const extra =
      typeof investigate === 'function' && failure.id && failure.app && at <= Date.now()
        ? await investigate(
            { head, name: failure.name, app: failure.app.id, at, id: failure.id },
            (bounded) =>
              comparePassing(
                root,
                { head, name: failure.name, app: failure.app!.id, at, id: failure.id! },
                token,
                bounded,
                github,
              ),
          ).catch(() => undefined)
        : undefined;
    return {
      title: 'Dependency check failed',
      ...(investigate &&
        failure.id && {
          investigation: [
            await failureInvestigation(root, pr.number, failure.id, token, signal, github),
            extra,
          ]
            .filter(Boolean)
            .join(' '),
        }),
      observed: Date.parse(failure.completed_at),
      excerpt: failure.name + ' failed · Head ' + head,
    };
  }
  if (!pr.base.sha) throw new SourceError('incomplete');
  return pullReadiness(
    {
      ...repo,
      number: pr.number,
      head,
      base: pr.base.sha,
      checksPassed:
        pr.draft === false &&
        pr.mergeable === true &&
        pr.mergeable_state === 'clean' &&
        runs.check_runs.every(
          (check) => check.status === 'completed' && check.conclusion === 'success' && !!check.completed_at,
        ),
    },
    token,
    signal,
  );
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

type Link = Pick<Linked, 'providerAccountId' | 'authType' | 'createdAt'>;

function bindingKey(account: Link) {
  return key(account.providerAccountId, account.authType, String(new Date(account.createdAt).getTime()));
}

export function gitHubGrant(account: Link, identityId: string, repositoryId: string, name: string) {
  return 'github:' + bindingKey(account) + ':' + key(identityId, repositoryId, name);
}

export class GitHubDependencies implements Connector {
  constructor(
    private readonly accounts: Pick<IntegrationAppService, 'listConnectedIntegrations'>,
    private readonly credentials: GitHubInteractiveCredentialProvider,
    private readonly investigation?: (a: Account, source: string, signal: AbortSignal) => Investigate,
  ) {}

  async bindings(userId: string, signal: AbortSignal, grants?: readonly string[]): Promise<Binding[]> {
    const account = await primary(this.accounts, userId);
    if (!account) return [];
    const prefix = 'github:' + bindingKey(account) + ':';
    if (grants && !grants.some((id) => id.startsWith(prefix))) return [];
    const access = await this.credentials.resolve({
      userId,
      operation: 'list',
      includeIdentity: true,
      ...(account.authType === 'app_installation' ? { installation: { id: account.providerAccountId } } : {}),
    });
    const identity = access.identity;
    if (!identity || !this.validIdentity(account, access.strategy, identity.id)) return [];
    const repos = await repositories(account, access.token, signal);
    return repos.map((repo) => {
      const id = gitHubGrant(account, identity.id, String(repo.id), repo.full_name);
      const label = identity.login + ' · ' + repo.full_name;
      const description =
        'Check linked pull requests, releases and milestones. With dependency discovery on, check package manifests and compatibility failures.';
      const selection = { account: { ...account }, identityId: identity.id, repo, id };
      return {
        source: { id, kind: 'github', label, description },
        repository: repo.full_name,
        repositoryId: String(repo.id),
        verify: (step: Tracker, abort: AbortSignal, owner?: Account) =>
          this.verify(userId, selection, step, abort, owner),
        consumers: async (targets, abort) => {
          const token = await this.readToken(userId, selection);
          const evidence = await new ConsumerDiscovery(repo, token, abort, github).inspect(id, targets);
          await this.verifyCurrent(userId, selection);
          return evidence;
        },
        read: (context, abort) => this.read(selection, context, abort),
      };
    });
  }

  private validIdentity(account: Linked, strategy: string, identityId: string) {
    if (account.authType === 'oauth') return strategy === 'oauth' && account.providerAccountId === identityId;
    return strategy === 'github_app_user';
  }

  private async verify(
    userId: string,
    selection: Selection,
    step: Tracker,
    signal: AbortSignal,
    owner?: Account,
  ): Promise<Proof> {
    if (step.kind === 'npm' || step.repo.toLowerCase() !== selection.repo.full_name.toLowerCase())
      throw new SourceError('blocked');
    const token = await this.readToken(userId, selection);
    let proof: Proof;
    if (step.kind === 'pr') {
      const result = await readEvidence(
        selection.repo,
        step.number,
        token,
        signal,
        owner ? (this.investigation?.(owner, selection.id, signal) ?? true) : true,
      );
      if (!result || !Number.isFinite(result.observed) || result.observed > Date.now())
        throw new SourceError('incomplete');
      proof = {
        done: result.title === 'Dependency merged',
        actionable: result.title !== 'Dependency merged',
        detail: [result.title, result.excerpt, result.investigation].filter(Boolean).join(' · '),
        url: 'https://github.com/' + selection.repo.full_name + '/pull/' + step.number,
      };
    } else proof = await repositoryProof(step, token, signal, github);
    await this.verifyCurrent(userId, selection);
    return { ...proof, source: selection.id };
  }

  private async verifyCurrent(userId: string, selection: Selection) {
    const current = await primary(this.accounts, userId);
    if (!current || bindingKey(current) !== bindingKey(selection.account)) throw new SourceError('blocked');
  }
  private async readToken(userId: string, { account, repo, identityId }: Selection) {
    const [owner, name] = repo.full_name.split('/');
    const access = await this.credentials.resolve({
      userId,
      operation: 'read',
      repository: { owner, name },
      ...(account.authType === 'app_installation'
        ? { installation: { id: account.providerAccountId, repositoryId: String(repo.id) } }
        : {}),
      includeIdentity: true,
    });
    if (access.identity?.id !== identityId || !this.validIdentity(account, access.strategy, identityId))
      throw new SourceError('blocked');
    return access.token;
  }
  private async read(selection: Selection, context: ReadContext, signal: AbortSignal) {
    const { account, repo } = selection;
    const userId = context.account.userId;
    if (!context.account.settings.sources.includes(selection.id)) return [];
    const linked = new Map<number, Candidate[]>();
    for (const item of commitments(context)) {
      if (!(Date.parse(item.expiresAt) > context.now)) continue;
      const number = dependencyNumber(item.summary, repo.full_name);
      if (
        !number ||
        !item.evidence.some(
          (e) =>
            (e.source === 'memory' || e.source === 'learned') &&
            dependencyNumber(e.excerpt, repo.full_name) === number,
        )
      )
        continue;
      const waiting = linked.get(number) ?? [];
      waiting.push(item);
      linked.set(number, waiting);
    }
    if (!linked.size) return [];
    if (linked.size > 5) context.failed?.(selection.id, new SourceError('incomplete'));
    const token = await this.readToken(userId, selection);
    const rows = await collectBounded(
      [...linked].slice(0, 5),
      async ([number, items]) => {
        const reading = await readEvidence(
          repo,
          number,
          token,
          signal,
          investigating(context.account) &&
            (this.investigation?.(context.account, selection.id, signal) ?? true),
        );
        if (!reading) return [];
        return items.flatMap((item) => dependency(context, selection, number, item, reading));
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
      originatingCommitment: item.key,
      kind: 'dependency',
      title: reading.title + ' · ' + label,
      ...(reading.investigation && { investigation: reading.investigation }),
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
