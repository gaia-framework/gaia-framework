import { strict as assert } from 'node:assert';
import sinon from 'sinon';
import { defaults, iso, personal, day } from '../../../domain/Insight.js';
import { memoryRules } from '../../../domain/MemoryRules.js';
import { GitHubDependencies } from './GitHubDependencies.js';
import type { ReadContext } from '../Binding.js';
import { SourceError } from '../SourceChecks.js';

const now = Date.parse('2026-12-12T14:00:00Z');
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const newer = 'c'.repeat(40);
const at = iso(now - 500);
const repo = { full_name: 'org/component', id: 73 };
const number = 23;
const owner = 'owner';
const signal = new AbortController().signal;

function commitment(id = 'release') {
  const quote = 'I will publish the release tomorrow. PR #23 in org/component is the blocker.';
  return memoryRules([{ id, observed: now - 2000, basis: 'saved', quote }], personal, now, 'UTC')[0];
}

async function fixture(installation = false) {
  const authType = installation ? 'app_installation' : 'oauth';
  const providerAccountId = installation ? '123' : '42';
  const account = {
    isPrimary: true,
    provider: 'github',
    createdAt: new Date(0),
    authType,
    providerAccountId,
    providerAccountUsername: 'account',
  };
  const listConnectedIntegrations = sinon.stub().resolves({ integrations: [account] });
  const resolve = sinon.stub().resolves({
    strategy: installation ? 'github_app_user' : 'oauth',
    token: 'test-only',
    identity: { id: '42', login: 'account' },
  });
  const connector = new GitHubDependencies({ listConnectedIntegrations }, { resolve });
  const pull = {
    number,
    head: { sha: head },
    base: { sha: base, repo },
    state: 'open',
    merged: false,
    merged_at: null,
    updated_at: at,
    draft: false,
    mergeable: true,
    mergeable_state: 'clean',
  };
  const rest = {
    total_count: 1,
    check_runs: [
      { name: 'CI', head_sha: head, status: 'completed', conclusion: 'success', completed_at: at },
    ],
  };
  const checks = {
    totalCount: 2,
    pageInfo: { hasNextPage: false },
    nodes: [
      {
        __typename: 'CheckRun',
        isRequired: true,
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        completedAt: at,
      },
      { __typename: 'StatusContext', isRequired: true, state: 'SUCCESS', createdAt: at },
    ],
  };
  const reviews = {
    totalCount: 1,
    pageInfo: { hasNextPage: false },
    nodes: [{ state: 'APPROVED', submittedAt: at, commit: { oid: head } }],
  };
  const rollup = { state: 'SUCCESS', contexts: checks };
  const pr = {
    number,
    state: 'OPEN',
    isDraft: false,
    headRefOid: head,
    baseRefOid: base,
    updatedAt: at,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: 'APPROVED',
    latestReviews: reviews,
    commits: { nodes: [{ commit: { oid: head, statusCheckRollup: rollup } }] },
  };
  const snapshot = {
    data: { repository: { databaseId: repo.id, nameWithOwner: repo.full_name, pullRequest: pr } },
    errors: undefined as { type: string }[] | undefined,
  };
  let afterRead = () => {};
  const requests: string[] = [];
  const graph: string[] = [];
  sinon.stub(globalThis, 'fetch').callsFake(async (path, init) => {
    assert.equal(init?.redirect, 'error');
    const url = new URL(String(path));
    assert.equal(url.origin, 'https://api.github.com');
    requests.push(url.pathname);
    if (url.pathname === '/graphql') {
      assert.equal(init?.method, 'POST');
      const { query, variables } = JSON.parse(String(init?.body));
      assert.deepEqual(variables, { owner: 'org', repo: 'component', number });
      assert.match(query, /^query DependencyReadiness/);
      assert.ok(!query.includes('mutation'));
      graph.push(query);
      const response = Response.json(snapshot);
      afterRead();
      return response;
    }
    assert.equal(init?.method ?? 'GET', 'GET');
    if (url.pathname === '/user/repos') return Response.json([repo]);
    if (url.pathname === '/user/installations/123/repositories')
      return Response.json({ repositories: [repo] });
    if (url.pathname === '/repos/org/component/pulls/23') return Response.json(pull);
    if (url.pathname === '/repos/org/component/commits/' + head + '/check-runs') return Response.json(rest);
    throw new Error('Unexpected request');
  });
  const [binding] = await connector.bindings(owner, signal);
  const source = binding.source.id;
  const failures: unknown[] = [];
  const context: ReadContext = {
    account: {
      userId: owner,
      since: now - day,
      revision: 1,
      due: now,
      settings: { ...defaults(), enabled: true, sources: ['memory', source] },
    },
    scope: personal,
    now,
    base: [commitment()],
    failed: (_, error) => failures.push(error),
  };
  return {
    read: () => binding.read(context, signal),
    resolve,
    requests,
    graph,
    source,
    failures,
    snapshot,
    checks,
    reviews,
    rest,
    context,
    pr,
    pull,
    account,
    rollup,
    onSnapshot: (callback: () => void) => {
      afterRead = callback;
    },
  };
}

describe('GitHub dependency evidence', () => {
  afterEach(() => sinon.restore());

  it('pins the installation and repo, reads one PR once for two supported dependencies and never asserts release readiness', async () => {
    const f = await fixture(true);
    f.context.base.push(commitment('another'));
    const rows = await f.read();
    assert.equal(rows.length, 2);
    assert.equal(f.graph.length, 1);
    assert.deepEqual(f.resolve.lastCall.args[0].installation, { id: '123', repositoryId: '73' });
    assert.equal(f.resolve.lastCall.args[0].operation, 'read');
    assert.notEqual(rows[0].key, rows[1].key);
    for (const row of rows) {
      assert.match(row.title, /checks and review passed/);
      assert.match(row.why, /readiness are unverified/);
      assert.ok(row.evidence.at(-1)?.excerpt.includes(head));
      assert.match(row.evidence.at(-1)!.excerpt, /Required checks passed: 2/);
      assert.equal(row.evidence.at(-1)?.url, 'https://github.com/org/component/pull/23');
    }
  });

  it('never reads a PR for an expired, unrelated, unsupported or ungranted commitment', async () => {
    const f = await fixture();
    const item = commitment();
    f.context.base = [
      { ...item, expiresAt: iso(now) },
      { ...item, assistantId: 'different' },
      { ...item, evidence: [{ ...item.evidence[0], excerpt: 'An unrelated statement' }] },
      { ...item, summary: 'I am not blocked by org/component#23.' },
    ];
    assert.deepEqual(await f.read(), []);
    f.context.base = [item];
    f.context.account.settings.sources = ['memory'];
    assert.deepEqual(await f.read(), []);
    assert.equal(f.requests.length, 1);
    assert.equal(f.resolve.callCount, 1);
  });

  it('distinguishes pending, failed, changes requested and conflicts from approval', async () => {
    const f = await fixture();
    const title = async () => (await f.read())[0]?.title;
    f.checks.nodes[1].state = 'PENDING';
    assert.match(await title(), /pending/);
    f.checks.nodes[1].state = 'FAILURE';
    assert.match(await title(), /status failed/);
    f.checks.nodes[1].state = 'SUCCESS';
    f.pr.reviewDecision = 'REVIEW_REQUIRED';
    f.reviews.nodes[0].state = 'DISMISSED';
    assert.match(await title(), /needs review/);
    f.pr.reviewDecision = 'CHANGES_REQUESTED';
    f.reviews.nodes[0].state = 'CHANGES_REQUESTED';
    assert.match(await title(), /needs changes/);
    f.pr.mergeable = 'CONFLICTING';
    f.pr.mergeStateStatus = 'DIRTY';
    assert.match(await title(), /conflicts/);
  });

  it('withdraws on a dismissed or stale approval, draft, missing required checks or uncertain merge status', async () => {
    const f = await fixture();
    assert.equal((await f.read()).length, 1);
    f.reviews.nodes[0].state = 'DISMISSED';
    assert.deepEqual(await f.read(), []);
    f.reviews.nodes[0].state = 'APPROVED';
    f.reviews.nodes[0].commit.oid = base;
    assert.deepEqual(await f.read(), []);
    f.reviews.nodes[0].commit.oid = head;
    f.pr.isDraft = true;
    assert.deepEqual(await f.read(), []);
    f.pr.isDraft = false;
    f.pr.mergeable = 'UNKNOWN';
    assert.deepEqual(await f.read(), []);
    f.pr.mergeable = 'MERGEABLE';
    f.checks.nodes.forEach((c) => (c.isRequired = false));
    assert.deepEqual(await f.read(), []);
  });

  it('withholds mixed-head, partial and permission-limited results instead of trusting partial successes', async () => {
    const f = await fixture();
    f.snapshot.errors = [{ type: 'FORBIDDEN' }];
    assert.deepEqual(await f.read(), []);
    assert.equal((f.failures.at(-1) as SourceError).status, 'blocked');
    f.snapshot.errors = undefined;
    f.reviews.pageInfo.hasNextPage = true;
    assert.deepEqual(await f.read(), []);
    f.reviews.pageInfo.hasNextPage = false;
    f.checks.totalCount++;
    assert.deepEqual(await f.read(), []);
    f.checks.totalCount--;
    f.pr.commits.nodes[0].commit.oid = newer;
    assert.deepEqual(await f.read(), []);
    f.pr.commits.nodes[0].commit.oid = head;
    f.rest.check_runs[0].head_sha = newer;
    assert.deepEqual(await f.read(), []);
    assert.equal(f.failures.length, 5);
  });

  it('withholds a readiness result on a push during reads or for observations before a source grant', async () => {
    const f = await fixture();
    f.context.account.grantedAt = { [f.source]: now - 100 };
    assert.deepEqual(await f.read(), []);
    f.context.account.grantedAt = { [f.source]: now - 1000 };
    f.onSnapshot(() => {
      f.pull.head.sha = newer;
    });
    assert.deepEqual(await f.read(), []);
  });

  it('rejects an account replacement during a read', async () => {
    const f = await fixture();
    f.onSnapshot(() => {
      f.account.providerAccountId = 'other';
    });
    await assert.rejects(f.read(), (error) => error instanceof SourceError && error.status === 'blocked');
  });
});
