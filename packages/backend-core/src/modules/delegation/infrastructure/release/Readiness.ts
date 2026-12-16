import { z } from 'zod';
import type { ReleaseGate } from '../../domain/ReleaseGate.js';
import {
  responseError,
  SourceError,
} from '../../../proactive-intelligence/infrastructure/connected/SourceChecks.js';
import { type Read, type Result, sha, unsupported, unverified, verified } from './GitHub.js';

type Target = Extract<ReleaseGate, { kind: 'ready' }>;

// Query GitHub's effective policy for this PR. No review text, diff or comment is requested.
const query = `query DelegatedReadiness($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner databaseId
    pullRequest(number: $number) {
      number headRefOid baseRefOid baseRefName state isDraft mergeable mergeStateStatus reviewDecision
      reviewThreads(first: 100) { totalCount pageInfo { hasNextPage } nodes { isResolved } }
      latestReviews(first: 100) {
        totalCount pageInfo { hasNextPage } nodes { state submittedAt commit { oid } }
      }
      commits(last: 1) { nodes { commit {
        oid statusCheckRollup {
          state contexts(first: 100) {
            totalCount pageInfo { hasNextPage }
            nodes {
              __typename
              ... on CheckRun { isRequired(pullRequestNumber: $number) status conclusion completedAt }
              ... on StatusContext { isRequired(pullRequestNumber: $number) state }
            }
          }
        }
      } } }
    }
  }
}`;

function complete<T extends z.ZodType>(schema: T) {
  return z
    .object({
      totalCount: z.int().nonnegative(),
      pageInfo: z.object({ hasNextPage: z.literal(false) }),
      nodes: z.array(schema).max(100),
    })
    .refine((page) => page.totalCount === page.nodes.length);
}
const check = z.discriminatedUnion('__typename', [
  z.object({
    __typename: z.literal('CheckRun'),
    isRequired: z.boolean(),
    status: z.string(),
    conclusion: z.string().nullable(),
    completedAt: z.iso.datetime().nullable(),
  }),
  z.object({ __typename: z.literal('StatusContext'), isRequired: z.boolean(), state: z.string() }),
]);
const commit = z.object({
  oid: sha,
  statusCheckRollup: z.object({ state: z.string(), contexts: complete(check) }).nullable(),
});
const pull = z.object({
  number: z.int().positive(),
  headRefOid: sha,
  baseRefOid: sha,
  baseRefName: z.string(),
  state: z.string(),
  isDraft: z.boolean(),
  mergeable: z.string(),
  mergeStateStatus: z.string(),
  reviewDecision: z.string().nullable(),
  commits: z.object({ nodes: z.array(z.object({ commit })).length(1) }),
  reviewThreads: complete(z.object({ isResolved: z.boolean() })),
  latestReviews: complete(
    z.object({
      state: z.string(),
      submittedAt: z.iso.datetime().nullable(),
      commit: z.object({ oid: sha }).nullable(),
    }),
  ),
});
type Pull = z.infer<typeof pull>;
const responseShape = z.object({
  data: z.object({
    repository: z.object({ nameWithOwner: z.string(), databaseId: z.int().positive(), pullRequest: pull }),
  }),
});
const snapshot = z.object({
  number: z.int().positive(),
  state: z.string(),
  draft: z.boolean(),
  head: z.object({ sha }),
  base: z.object({ sha, ref: z.string(), repo: z.object({ id: z.int().positive(), full_name: z.string() }) }),
});

async function policy(target: Target, token: string, signal: AbortSignal) {
  const [owner, name] = target.repo.split('/');
  const response = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      'User-Agent': 'GAIA-Activity',
    },
    body: JSON.stringify({ query, variables: { owner, name, number: target.number } }),
  });
  if (!response.ok) throw responseError(response);
  const data = await response.json();
  if (data && typeof data === 'object' && 'errors' in data) {
    const errors = z.array(z.object({ type: z.string().optional() })).safeParse(data.errors);
    if (errors.success && errors.data.some((e) => e.type === 'RATE_LIMITED'))
      throw new SourceError('rate_limited');
    if (errors.success && errors.data.some((e) => ['FORBIDDEN', 'NOT_FOUND'].includes(e.type ?? '')))
      throw new SourceError('blocked');
    throw unsupported();
  }
  const parsed = responseShape.safeParse(data);
  if (!parsed.success) throw unsupported();
  return parsed.data.data.repository;
}

function reviewIssue(pr: Pull) {
  if (pr.reviewThreads.nodes.some((thread) => !thread.isResolved))
    return 'Resolve the outstanding review threads on GitHub.';
  const reviews = pr.latestReviews.nodes;
  if (reviews.some((r) => r.state === 'CHANGES_REQUESTED'))
    return 'Reviewers requested changes. Resolve them before proceeding.';
  const hasApproval = reviews.some(
    (r) => r.state === 'APPROVED' && r.submittedAt && r.commit?.oid === pr.headRefOid,
  );
  if (pr.reviewDecision !== 'APPROVED' || !hasApproval)
    return 'Require approval of this exact revision under the repository review policy.';
}

function passed(item: z.infer<typeof check>) {
  return item.__typename === 'StatusContext'
    ? item.state === 'SUCCESS'
    : item.status === 'COMPLETED' && item.conclusion === 'SUCCESS' && !!item.completedAt;
}

function blocker(pr: Pull, target: Target) {
  const latest = pr.commits.nodes[0].commit;
  if (
    pr.number !== target.number ||
    pr.headRefOid !== target.head ||
    pr.baseRefOid !== target.base ||
    latest.oid !== target.head
  )
    return 'The pull request head or base changed. Review the new commits.';
  if (pr.state !== 'OPEN' || pr.isDraft) return 'The pull request must be open and ready for review.';
  if (pr.mergeable !== 'MERGEABLE')
    return 'Resolve merge conflicts or wait for GitHub to check mergeability.';
  const issue = reviewIssue(pr);
  if (issue) return issue;
  const rollup = latest.statusCheckRollup;
  const required = rollup?.contexts.nodes.filter((c) => c.isRequired);
  if (!required?.length)
    return 'No complete required checks found. Use a named check for an unprotected branch.';
  if (!required.every(passed) || rollup?.state !== 'SUCCESS')
    return 'Wait for successful checks. Skipped, neutral or pending required checks do not qualify.';
  if (pr.mergeStateStatus !== 'CLEAN') return 'Resolve outstanding branch requirements on GitHub.';
}

export async function readiness(
  target: Target,
  read: Read,
  token: string,
  signal: AbortSignal,
): Promise<Result> {
  const repository = await policy(target, token, signal);
  if (repository.nameWithOwner.toLowerCase() !== target.repo.toLowerCase()) throw unsupported();
  const pr = repository.pullRequest;
  const issue = blocker(pr, target);
  if (issue) return unverified(issue);
  const current = await read('/pulls/' + target.number, snapshot);
  if (
    current.base.repo.id !== repository.databaseId ||
    current.base.repo.full_name.toLowerCase() !== target.repo.toLowerCase()
  )
    throw unsupported();
  if (
    current.number !== pr.number ||
    current.head.sha !== target.head ||
    current.base.sha !== target.base ||
    current.base.ref !== pr.baseRefName ||
    current.draft ||
    current.state !== 'open'
  )
    return unverified('The pull request changed during verification. Review its current head and base.');
  return verified(
    'Required checks passed, review approved and threads resolved for ' +
      target.head +
      ' against ' +
      target.base +
      '.',
  );
}
