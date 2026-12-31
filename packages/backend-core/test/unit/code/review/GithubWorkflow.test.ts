import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { projectSummary } from '../../../../src/modules/code/domain/Session.js';
import { githubActions, withGithubActions } from '../../../../src/modules/code/domain/GithubActions.js';
import { GithubPublication } from '../../../../src/modules/code/infrastructure/repository/GithubPublication.js';
import { taskBranch } from '../../../../src/modules/code/infrastructure/repository/TaskBranch.js';
import { inspectGithub, reviewWithCheck, type GithubFollowUp } from '../../../../src/infrastructure/code/workspace/GithubFollowUp.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('GitHub review workflow', () => {
  const base = 'a'.repeat(40);
  const head = 'b'.repeat(40);
  const merged = 'c'.repeat(40);
  const branch = 'feature/week-view';
  const credential = 'GAIA_CODE_GITHUB_WORKFLOW_TEST';
  const config = {
    id: 'demo', name: 'Demo', branch: 'main', users: ['alice'], test: 'fixed',
    github: { repository: 'sample/calendar', credential, allowMerge: true },
  };
  const prior = process.env[credential];

  before(() => { process.env[credential] = 'test-only'; });
  after(() => {
    if (prior === undefined) delete process.env[credential];
    else process.env[credential] = prior;
  });

  it('keeps the default and validates task refs on both hosts', () => {
    const task = { id: 'sample' };
    assert.equal(taskBranch(task, 'main'), 'gaia/sample');
    for (const branchName of [branch, 'fix-221', 'gaia/a.b_c', 'topic/25/mobile'])
      assert.equal(taskBranch({ ...task, branchName }, 'main'), branchName);
    for (const branchName of ['', 'MAIN', 'refs/heads/main', 'HEAD', 'foo.lock', 'a..b', 'a//b',
      'test/COM1', 'foo/.bar', 'a:b', 'x~2', '-f', 'a b', 'z'.repeat(129), head])
      assert.throws(() => taskBranch({ ...task, branchName }, 'main'));
  });

  it('acknowledges the requested branch while checkout is still starting', () => {
    const { row } = fixture();
    row.branch = 'main';
    row.state = 'running';
    assert.equal(projectSummary(row).branch, branch);
    assert.equal(row.branch, 'main');
  });

  it('keeps pairing and merging separate opt-ins', () => {
    assert.deepEqual(githubActions(config, true), []);
    const paired = { ...config, github: { ...config.github, paired: true, allowMerge: false } };
    assert.deepEqual(githubActions(paired, true), ['push', 'draft', 'ready']);
    const session = { github: true, state: 'review', targetId: 'demo' };
    assert.deepEqual(withGithubActions(session, [config], false), {
      ...session, githubActions: ['push', 'draft', 'ready', 'merge'],
    });
    assert.deepEqual(withGithubActions(session, [config], true), { ...session, githubActions: [] });
    assert.deepEqual(withGithubActions({ session, output: 'ok' }, [paired], true), {
      session: { ...session, githubActions: ['push', 'draft', 'ready'] }, output: 'ok',
    });
    const done = { ...session, mergedSha: merged };
    assert.deepEqual(withGithubActions(done, [config], false), { ...done, githubActions: [] });
  });

  function fixture() {
    const { row, dir } = managedSession();
    rmSync(dir, { recursive: true, force: true });
    Object.assign(row, {
      branchName: branch, branch, base, pushed: head, commitSha: head, commitRevision: 'tree',
      review: { revision: 'tree' }, pullRequest: 'https://github.com/sample/calendar/pull/8',
    });
    const repo = { full_name: 'sample/calendar' };
    const pr = {
      number: 8, state: 'open', merged: false, draft: true, node_id: 'PR_8',
      head: { ref: branch, sha: head, repo }, base: { ref: 'main', sha: base, repo },
      mergeable: true, mergeable_state: 'clean', merge_commit_sha: merged,
    };
    const writes: string[] = [];
    const proof = { staleReads: 0, conclusion: 'success', parents: [{ sha: base }, { sha: head }] };
    const request: typeof fetch = async (url, init) => {
      const path = new URL(String(url)).pathname;
      const method = init?.method;
      if (method !== 'GET') writes.push(method + ' ' + path);
      if (path.endsWith('/pulls/8')) {
        if (proof.staleReads > 0) {
          proof.staleReads--;
          return Response.json({ ...pr, head: { ...pr.head, sha: base } });
        }
        return Response.json(pr);
      }
      if (path === '/graphql') {
        assert.equal(JSON.parse(String(init?.body)).variables.id, 'PR_8');
        pr.draft = false;
        return Response.json({ data: {} });
      }
      if (path.endsWith('/merge')) {
        assert.equal(method, 'PUT');
        assert.deepEqual(JSON.parse(String(init?.body)), { sha: head, merge_method: 'merge' });
        pr.merged = true;
        pr.state = 'closed';
        return Response.json({ merged: true, sha: merged });
      }
      if (path.endsWith('/check-runs')) return Response.json({
        total_count: 1, check_runs: [{ head_sha: head, name: 'lint', status: 'completed', conclusion: proof.conclusion }],
      });
      if (path.endsWith('/status')) return Response.json({ total_count: 0, statuses: [], sha: head });
      if (path.endsWith('/commits/' + merged)) return Response.json({ sha: merged, parents: proof.parents });
      assert.ok(path.endsWith('/git/ref/heads/' + branch));
      return Response.json({ ref: 'refs/heads/' + branch, object: { type: 'commit', sha: head } });
    };
    const publisher = new GithubPublication(config, row, request);
    const confirm = async () => { writes.push('confirm'); };
    return { publisher, confirm, pr, proof, row, writes };
  }

  it('answers hosted CI and PR questions without exposing labels, invoking a write or changing the PR', async () => {
    const { publisher, row, writes, pr, proof } = fixture();
    row.github = true;
    const review = { ...row.review!, checks: [{ name: 'test', status: 'passed' as const, output: '' }] };
    const context = { review, paired: false, revalidate: async () => {} };
    const inspect = () => inspectGithub('github_review', row, config, context, publisher);
    const status = () => inspectGithub('github_status', row, config, context, publisher);
    assert.deepEqual(await status(), {
      source: 'GitHub', sha: head, state: 'passed', total: 1, counts: { passed: 1 }, truncated: false,
    });
    proof.conclusion = 'failure';
    assert.deepEqual((await status()).state, 'failed');
    assert.partialDeepStrictEqual(await inspect(), { state: 'draft', number: 8, changed: false });
    assert.equal(row.pullRequestReady, undefined);
    pr.draft = false;
    assert.partialDeepStrictEqual(await inspect(), { state: 'ready', number: 8, sha: head, changed: false });
    pr.base.sha = head;
    await assert.rejects(inspect(), /base or head changed/);
    row.pushed = base;
    await assert.rejects(status(), /matching publication/);
    assert.deepEqual(writes, []);
  });

  it('uses fresh workspace evidence and paired permissions for the next step in chat', async () => {
    const { publisher, row, writes } = fixture();
    row.github = true;
    const check = { name: 'test', output: '', status: 'passed' as const };
    const review = { ...row.review!, checks: [check] };
    const context: GithubFollowUp = { review, paired: true, revalidate: async () => {} };
    const next = async () => {
      const result = await inspectGithub('github_review', row, config, context, publisher);
      return 'nextStep' in result ? result.nextStep ?? '' : '';
    };
    assert.match(await next(), /cannot publish/);
    context.paired = false;
    assert.match(await next(), /requires explicit publication access/);
    const failed = { ...check, status: 'failed' as const };
    assert.equal(reviewWithCheck(review, { revision: 'other', check: failed }), review);
    context.review = reviewWithCheck(review, { revision: review.revision, check: failed });
    assert.match(await next(), /pass workspace checks/);
    assert.equal(review.checks[0].status, 'passed');
    assert.deepEqual(writes, []);
  });

  it('marks ready, pins the merge to the exact head and recovers without repeating the write', async () => {
    const { publisher, confirm, row, writes } = fixture();
    await publisher.ready(confirm);
    assert.equal(row.pullRequestReady, true);
    await publisher.merge(branch, confirm);
    assert.equal(row.mergedSha, merged);
    row.mergedSha = undefined;
    row.pendingPublication = { op: 'pending', sha: head, action: 'merge' };
    await publisher.reconcile();
    assert.equal(row.mergedSha, merged);
    assert.deepEqual(writes, ['confirm', 'POST /graphql', 'confirm', 'PUT /repos/sample/calendar/pulls/8/merge']);
  });

  it('waits for a recently pushed PR head without repeating a write', async () => {
    const { publisher, confirm, proof, row, writes } = fixture();
    proof.staleReads = 1;
    await publisher.ready(confirm);
    assert.equal(row.pullRequestReady, true);
    assert.deepEqual(writes, ['confirm', 'POST /graphql']);
  });

  it('refuses to mark a PR ready when its head stays stale through every retry', async function () {
    // Reading the same ref after a push includes 250, 750 and 1500 ms of backoff.
    this.timeout(6000);
    const { publisher, confirm, proof, writes } = fixture();
    proof.staleReads = 4;
    await assert.rejects(publisher.ready(confirm), /base or head changed/);
    assert.equal(proof.staleReads, 0);
    assert.deepEqual(writes, []);
  });

  it('rejects changed refs, draft PRs, failed checks, wrong confirmation and unmergeable PRs before a write', async () => {
    const { publisher, confirm, row, pr, proof, writes } = fixture();
    await assert.rejects(publisher.merge(branch, confirm));
    row.pullRequestReady = true;
    await assert.rejects(publisher.merge(branch, confirm));
    pr.draft = false;
    await assert.rejects(publisher.merge('main', confirm));
    pr.base.sha = head;
    await assert.rejects(publisher.merge(branch, confirm));
    pr.base.sha = base;
    pr.mergeable = false;
    await assert.rejects(publisher.merge(branch, confirm));
    pr.mergeable = true;
    proof.conclusion = 'failure';
    await assert.rejects(publisher.merge(branch, confirm));
    assert.deepEqual(writes, []);
  });

  it('never claims a merge if GitHub returns a different first parent', async () => {
    const { publisher, confirm, row, pr, proof } = fixture();
    row.pullRequestReady = true;
    pr.draft = false;
    proof.parents[0].sha = 'd'.repeat(40);
    await assert.rejects(publisher.merge(branch, confirm));
    assert.equal(row.mergedSha, undefined);
  });
});
