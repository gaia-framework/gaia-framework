import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import { once } from 'node:events';
import { releaseGate } from '../../domain/ReleaseGate.js';
import { releaseEvidence } from '../ReleaseEvidence.js';

const api = '/repos/org/project';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const merge = 'c'.repeat(40);
const later = 'd'.repeat(40);
const at = '2026-01-15T14:00:00Z';
const ready = 'ready org/project#42 ' + head + ' ' + base;
const merged = 'merged org/project#42 ' + head + ' main ' + merge;
const published = 'published org/project v1.2.3 ' + merge;
const build = 'build org/project ' + merge + ' Test builds';
const sync = 'sync org/project ' + merge + ' main';
const run = (label: string) => releaseEvidence(label, 'local-fixture', AbortSignal.timeout(5000));

function page(...nodes: unknown[]) {
  return { totalCount: nodes.length, nodes, pageInfo: { hasNextPage: false } };
}
const required = {
  __typename: 'CheckRun',
  status: 'COMPLETED',
  conclusion: 'SUCCESS',
  isRequired: true,
  completedAt: at,
};
const review = { state: 'APPROVED', commit: { oid: head }, submittedAt: at };
const threads = page({ isResolved: true });
const policy = {
  number: 42,
  state: 'OPEN',
  isDraft: false,
  headRefOid: head,
  baseRefOid: base,
  baseRefName: 'main',
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  reviewDecision: 'APPROVED',
  latestReviews: page(review),
  reviewThreads: threads,
};
function graphql(patch: object, contexts = page(required)) {
  const commit = { oid: head, statusCheckRollup: { state: 'SUCCESS', contexts } };
  const pullRequest = { ...policy, commits: { nodes: [{ commit }] }, ...patch };
  return { data: { repository: { nameWithOwner: 'org/project', databaseId: 1, pullRequest } } };
}
const pull = {
  number: 42,
  state: 'open',
  draft: false,
  head: { sha: head },
  base: { sha: base, ref: 'main', repo: { id: 1, full_name: 'org/project' } },
};
const closed = { ...pull, state: 'closed', merged: true, merged_at: at, merge_commit_sha: merge };
const commit = { sha: merge, parents: [{ sha: base }, { sha: head }] };
const tip = (sha: string) => ({ name: 'main', commit: { sha } });
const comparison = {
  status: 'ahead',
  ahead_by: 2,
  behind_by: 0,
  base_commit: { sha: merge },
  merge_base_commit: { sha: merge },
};
const release = {
  id: 1,
  html_url: 'https://github.com/org/project/releases/tag/v1.2.3',
  draft: false,
  tag_name: 'v1.2.3',
  published_at: at,
};
const tag = { ref: 'refs/tags/v1.2.3', object: { type: 'commit', sha: merge } };
const job = {
  id: 42,
  name: 'Test builds',
  head_sha: merge,
  app: { slug: 'github-actions' },
  status: 'completed',
  conclusion: 'success',
  completed_at: at,
};
const jobs = (...runs: unknown[]) => ({ total_count: runs.length, check_runs: runs });

type Reply = { status?: number; body: unknown };
function fixture() {
  const replies = new Map<string, Reply[]>();
  const requests: string[] = [];
  const original = globalThis.fetch;
  const server = createServer(async (request, response) => {
    const url = request.url ?? '';
    requests.push(url);
    if (url === '/graphql') await consumeGraphQuery(request);
    const reply = replies.get(url)?.shift();
    response.writeHead(reply?.status ?? (reply ? 200 : 500), { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(reply?.body ?? {}));
  });

  async function consumeGraphQuery(request: IncomingMessage) {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const { variables, query } = JSON.parse(raw);
    assert.deepEqual(variables, { owner: 'org', name: 'project', number: 42 });
    assert.match(query, /^query DelegatedReadiness/);
    assert.match(query, /reviewThreads/);
  }
  return {
    requests,
    async start() {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const local = server.address();
      assert.ok(local && typeof local !== 'string');
      globalThis.fetch = async (input, init) => {
        const url = new URL(String(input));
        assert.equal(url.origin, 'https://api.github.com');
        assert.equal(init?.redirect, 'error');
        assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer local-fixture');
        assert.equal(init?.method ?? 'GET', url.pathname === '/graphql' ? 'POST' : 'GET');
        return original('http://127.0.0.1:' + local.port + url.pathname + url.search, {
          ...init,
          headers: { 'Content-Type': 'application/json' },
        });
      };
    },
    reset() {
      replies.clear();
      requests.length = 0;
    },
    data(path: string, ...values: unknown[]) {
      replies.set(
        path === '/graphql' ? path : api + path,
        values.map((body) => ({ body })),
      );
    },
    deny(path: string, status: number) {
      replies.set(api + path, [{ status, body: 'private failure text' }]);
    },
    async close() {
      globalThis.fetch = original;
      server.close();
      await once(server, 'close');
    },
  };
}

describe('Read-only release checks through a local GitHub provider', () => {
  const service = fixture();
  before(async () => service.start());
  beforeEach(() => service.reset());
  after(async () => service.close());

  it('rejects malformed and path-traversing labels before contacting GitHub', () => {
    assert.equal(releaseGate('Review the notes'), undefined);
    for (const label of [
      ready.replace(head, '1234'),
      merged.replace('main', '../main'),
      sync + '?ref=other',
      published.replace('v1.2.3', '../v1'),
      build.replace('org/project', 'org/../project'),
      'sync org/project ' + head + ' /pulls',
      'dependency org/project ' + head + ' ../x sdk@1.0.0',
      'dependency org/project ' + head + ' . pkg@latest',
      ready + ' suffix',
      build + '\ncommand',
    ])
      assert.throws(() => releaseGate(label), RangeError);
    assert.deepEqual(service.requests, []);
  });

  it('verifies a complete current-head review and required checks, then reads the latest base and head', async () => {
    const status = { __typename: 'StatusContext', state: 'SUCCESS', isRequired: true };
    service.data('/graphql', graphql({}, page(required, status)), graphql({}), graphql({}));
    service.data(
      '/pulls/42',
      pull,
      { ...pull, base: { ...pull.base, sha: later } },
      { ...pull, head: { sha: later } },
    );
    assert.equal((await run(ready)).done, true);
    assert.equal((await run(ready)).done, false);
    assert.equal((await run(ready)).done, false);
    assert.equal(service.requests.length, 6);
  });

  it('rejects unresolved threads, stale approvals, unknown or conflicting revisions and partial GraphQL reads', async () => {
    const outcomes = [
      { headRefOid: later },
      { baseRefOid: later },
      { mergeable: 'CONFLICTING' },
      { mergeStateStatus: 'BLOCKED' },
      { reviewDecision: 'REVIEW_REQUIRED' },
      { latestReviews: page({ ...review, commit: { oid: later } }) },
      { latestReviews: page(review, { ...review, state: 'CHANGES_REQUESTED' }) },
      { reviewThreads: page({ isResolved: false }) },
      { reviewThreads: { ...threads, totalCount: 4 } },
      { reviewThreads: { ...threads, pageInfo: { hasNextPage: true } } },
      { isDraft: true },
    ];
    for (const patch of outcomes) {
      service.data('/graphql', graphql(patch));
      assert.equal((await run(ready)).done, false);
    }
    service.data('/graphql', {
      ...graphql({}),
      errors: [{ type: 'FORBIDDEN', message: 'private failure text' }],
    });
    assert.match((await run(ready)).detail, /permits reading/);
    assert.ok(service.requests.every((path) => path === '/graphql'));
  });

  it('requires positive evidence for required contexts even when GitHub rollup is successful', async () => {
    for (const contexts of [
      page(),
      page({ ...required, isRequired: false }),
      page({ ...required, conclusion: 'SKIPPED' }),
      page({ ...required, status: 'PENDING' }),
      page({ ...required, conclusion: 'NEUTRAL' }),
      page(required, { __typename: 'StatusContext', state: 'ERROR', isRequired: true }),
    ]) {
      service.data('/graphql', graphql({}, contexts));
      assert.equal((await run(ready)).done, false);
    }
  });

  it('requires a two-parent merge with the pinned head on the exact branch', async () => {
    service.data(
      '/pulls/42',
      closed,
      { ...closed, merged: false },
      { ...closed, merge_commit_sha: later },
      closed,
      closed,
    );
    service.data(
      '/git/commits/' + merge,
      commit,
      { ...commit, parents: [{ sha: base }] },
      { ...commit, parents: [{ sha: base }, { sha: later }] },
    );
    service.data('/branches/main', tip(merge));
    assert.equal((await run(merged)).done, true);
    for (let i = 0; i < 4; i++) assert.equal((await run(merged)).done, false);
  });

  it('checks branch ancestry against immutable commits and detects branch movement during readback', async () => {
    service.data('/branches/main', tip(later), tip(later), tip(later), tip(head), tip(later), tip(later));
    service.data(
      '/compare/' + merge + '...' + later + '?per_page=1',
      comparison,
      comparison,
      { ...comparison, status: 'diverged' },
      { ...comparison, merge_base_commit: { sha: base } },
    );
    assert.equal((await run(sync)).done, true);
    for (let i = 0; i < 3; i++) assert.equal((await run(sync)).done, false);
  });

  it('binds both lightweight and annotated tags to actual commits and rejects retagging or republishing', async () => {
    const annotated = { ...tag, object: { type: 'tag', sha: later } };
    service.data(
      '/releases/tags/v1.2.3',
      release,
      release,
      release,
      release,
      release,
      release,
      release,
      { ...release, id: 2 },
      { ...release, draft: true },
    );
    service.data('/git/ref/tags/v1.2.3', tag, tag, annotated, annotated, tag, annotated, tag, tag);
    service.data('/git/tags/' + later, { sha: later, tag: 'v1.2.3', object: tag.object });
    assert.equal((await run(published)).done, true);
    assert.equal((await run(published)).done, true);
    for (let i = 0; i < 3; i++) assert.equal((await run(published)).done, false);
  });

  it('pins a unique GitHub Actions job to a commit and rejects reruns, spoofed apps, ambiguous or skipped checks', async () => {
    const value = jobs(job);
    const path = '/commits/' + merge + '/check-runs?filter=latest&per_page=100&check_name=Test%20builds';
    service.data(
      path,
      value,
      value,
      value,
      jobs({ ...job, id: 43 }),
      jobs(job, job),
      jobs({ ...job, app: { slug: 'other' } }),
      jobs({ ...job, head_sha: head }),
      jobs({ ...job, conclusion: 'skipped' }),
      { ...value, total_count: 2 },
    );
    assert.equal((await run(build)).done, true);
    for (let i = 0; i < 6; i++) assert.equal((await run(build)).done, false);
  });

  it('provides a manual handoff on denied scopes, redacts error bodies and preserves cooldown hints', async () => {
    service.deny('/branches/main', 403);
    const result = await run(sync);
    assert.equal(result.done, false);
    assert.match(result.detail, /contents read access/);
    assert.doesNotMatch(result.detail, /private/);
    service.deny('/branches/main', 429);
    await assert.rejects(run(sync), { message: 'rate_limited' });
  });
});
