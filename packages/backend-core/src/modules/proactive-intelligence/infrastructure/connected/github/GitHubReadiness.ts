import { z } from 'zod';
import { responseError, SourceError } from '../SourceChecks.js';

// GitHub evaluates required contexts and review policy for this PR. No branch
// names, titles, comments, review bodies, diffs or owner text enter the query.
const query = `query DependencyReadiness($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    databaseId nameWithOwner
    pullRequest(number: $number) {
      number state isDraft headRefOid baseRefOid updatedAt mergeable mergeStateStatus reviewDecision
      latestReviews(first: 50) {
        totalCount pageInfo { hasNextPage }
        nodes { state submittedAt commit { oid } }
      }
      commits(last: 1) {
        nodes { commit {
          oid
          statusCheckRollup {
            state
            contexts(first: 100) {
              totalCount pageInfo { hasNextPage }
              nodes {
                __typename
                ... on CheckRun { isRequired(pullRequestNumber: $number) status conclusion completedAt }
                ... on StatusContext { isRequired(pullRequestNumber: $number) state createdAt }
              }
            }
          }
        } }
      }
    }
  }
}`;

const sha = z.string().regex(/^[a-f0-9]{40}$/i);
const timestamp = z.string().datetime();
const review = z.object({
  state: z.string(),
  submittedAt: timestamp.nullable(),
  commit: z.object({ oid: sha }).nullable(),
});
const check = z.discriminatedUnion('__typename', [
  z.object({
    __typename: z.literal('CheckRun'),
    isRequired: z.boolean(),
    status: z.string(),
    conclusion: z.string().nullable(),
    completedAt: timestamp.nullable(),
  }),
  z.object({
    __typename: z.literal('StatusContext'),
    isRequired: z.boolean(),
    state: z.string(),
    createdAt: timestamp,
  }),
]);

function page<T extends z.ZodTypeAny>(schema: T, maximum: number) {
  return z
    .object({
      totalCount: z.number().int().nonnegative(),
      pageInfo: z.object({ hasNextPage: z.literal(false) }),
      nodes: z.array(schema).max(maximum),
    })
    .refine((value) => value.totalCount === value.nodes.length);
}

const rollup = z.object({ state: z.string(), contexts: page(check, 100) });
const pull = z.object({
  number: z.number().int().positive(),
  state: z.string(),
  isDraft: z.boolean(),
  headRefOid: sha,
  baseRefOid: sha,
  updatedAt: timestamp,
  mergeable: z.string(),
  mergeStateStatus: z.string(),
  reviewDecision: z.string().nullable(),
  latestReviews: page(review, 50),
  commits: z.object({
    nodes: z
      .array(
        z.object({
          commit: z.object({ oid: sha, statusCheckRollup: rollup.nullable() }),
        }),
      )
      .length(1),
  }),
});
const result = z.object({
  data: z.object({
    repository: z.object({
      nameWithOwner: z.string(),
      databaseId: z.number().int().positive(),
      pullRequest: pull,
    }),
  }),
});
type Check = z.infer<typeof check>;
type Pull = z.infer<typeof pull>;
export type Reading = { title: string; observed: number; excerpt: string; investigation?: string };

interface Target {
  id: number;
  full_name: string;
  number: number;
  head: string;
  base: string;
  checksPassed: boolean;
}

function passing(check: Check) {
  return check.__typename === 'StatusContext'
    ? check.state === 'SUCCESS'
    : check.status === 'COMPLETED' && check.conclusion === 'SUCCESS' && !!check.completedAt;
}

function pending(check: Check) {
  return check.__typename === 'StatusContext'
    ? check.state === 'PENDING' || check.state === 'EXPECTED'
    : ['QUEUED', 'PENDING', 'IN_PROGRESS', 'WAITING', 'REQUESTED'].includes(check.status);
}

function checkTime(check: Check) {
  return Date.parse(check.__typename === 'StatusContext' ? check.createdAt : (check.completedAt ?? ''));
}

function evaluate(pr: Pull, target: Target): Reading | undefined {
  const commit = pr.commits.nodes[0].commit;
  if (
    pr.state !== 'OPEN' ||
    pr.number !== target.number ||
    pr.headRefOid !== target.head ||
    pr.baseRefOid !== target.base ||
    commit.oid !== target.head
  )
    throw new SourceError('incomplete');

  const observed = Date.parse(pr.updatedAt);
  const event = (title: string, detail: string, at = observed) => ({
    title,
    observed: at,
    excerpt: detail + ' · Head ' + target.head,
  });
  if (pr.mergeable === 'CONFLICTING' && pr.mergeStateStatus === 'DIRTY')
    return event('Dependency has merge conflicts', 'GitHub reports merge conflicts');

  const reviews = pr.latestReviews.nodes;
  const changes = reviews.find((r) => r.state === 'CHANGES_REQUESTED' && r.commit?.oid === target.head);
  if (pr.reviewDecision === 'CHANGES_REQUESTED' && changes?.submittedAt)
    return event(
      'Dependency needs changes',
      'Changes requested on this commit',
      Date.parse(changes.submittedAt),
    );

  const status = commit.statusCheckRollup;
  const contexts = status?.contexts.nodes ?? [];
  const required = contexts.filter((c) => c.isRequired);
  const failed = required.find(
    (c) => c.__typename === 'StatusContext' && ['ERROR', 'FAILURE'].includes(c.state),
  );
  if (failed) return event('Dependency status failed', 'A required status failed', checkTime(failed));
  if (required.some(pending)) return event('Dependency check pending', 'A required check is pending');
  if (pr.reviewDecision === 'REVIEW_REQUIRED' && !pr.isDraft)
    return event('Dependency needs review', 'GitHub requires review');

  // A successful build alone is not evidence of approval, protection compliance
  // or release readiness. Require current-head approval and a complete rollup.
  const approved = reviews.filter(
    (r) => r.state === 'APPROVED' && r.commit?.oid === target.head && r.submittedAt,
  );
  if (
    pr.isDraft ||
    !target.checksPassed ||
    !required.length ||
    status?.state !== 'SUCCESS' ||
    !contexts.every(passing) ||
    pr.reviewDecision !== 'APPROVED' ||
    !approved.length ||
    reviews.some((r) => r.state === 'CHANGES_REQUESTED') ||
    pr.mergeable !== 'MERGEABLE' ||
    pr.mergeStateStatus !== 'CLEAN'
  )
    return;
  return event(
    'Dependency checks and review passed',
    'Required checks passed: ' + required.length + ' · Approved on this commit · No merge conflicts',
    Math.max(...approved.map((r) => Date.parse(r.submittedAt!)), ...contexts.map(checkTime)),
  );
}

export async function pullReadiness(target: Target, token: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const [owner, repo] = target.full_name.split('/');
  const response = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    signal,
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      'User-Agent': 'GAIA-Insights',
    },
    body: JSON.stringify({ query, variables: { owner, repo, number: target.number } }),
  });
  if (!response.ok) throw responseError(response);
  const payload = await response.json();
  // GraphQL can return partial data and authorization errors together with HTTP 200.
  if (payload && typeof payload === 'object' && 'errors' in payload) {
    const errors = z.array(z.object({ type: z.string().optional() })).safeParse(payload.errors);
    if (errors.success && errors.data.some((e) => e.type === 'RATE_LIMITED'))
      throw new SourceError('rate_limited');
    if (errors.success && errors.data.some((e) => e.type === 'FORBIDDEN' || e.type === 'NOT_FOUND'))
      throw new SourceError('blocked');
    throw new SourceError('incomplete');
  }
  const { repository } = result.parse(payload).data;
  if (
    repository.databaseId !== target.id ||
    repository.nameWithOwner.toLowerCase() !== target.full_name.toLowerCase()
  )
    throw new SourceError('blocked');
  return evaluate(repository.pullRequest, target);
}
