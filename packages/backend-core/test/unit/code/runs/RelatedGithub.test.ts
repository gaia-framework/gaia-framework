import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { RepositoryAccess } from '../../../../src/infrastructure/code/workspace/RelatedRepositories.js';
import type { Grant, Task } from '../../../../src/modules/code/domain/Session.js';
import { digest } from '../../../../src/modules/code/infrastructure/persistence/Journal.js';
import { GithubPublication } from '../../../../src/modules/code/infrastructure/repository/GithubPublication.js';
import { managedSession } from '../fixtures/ManagedSession.js';

const repository = 'example/mobile';
const branch = 'feature/mobile';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const merged = 'c'.repeat(40);
const pr = 'https://github.com/' + repository + '/pull/37';

function simulatedGithub() {
  const remote = {
    draft: true, merged: false, conclusion: 'success', branch, beforeRead: () => {}, requests: [] as string[], writes: [] as string[],
  };
  const request: typeof fetch = async (url, options) => {
    const path = new URL(String(url)).pathname;
    const root = '/repos/' + repository;
    remote.requests.push(path);
    if (options?.method !== 'GET') {
      remote.writes.push(path);
      if (path === '/graphql') {
        assert.equal(JSON.parse(String(options?.body)).variables.id, 'PR37');
        remote.draft = false;
      } else {
        assert.equal(path, root + '/pulls/37/merge');
        assert.equal(options?.method, 'PUT');
        assert.deepEqual(JSON.parse(String(options?.body)), { sha: head, merge_method: 'merge' });
        remote.merged = true;
      }
      return Response.json({ merged: remote.merged, sha: merged });
    }
    remote.beforeRead();
    const repo = { full_name: repository };
    switch (path) {
      case root: return Response.json({ ...repo, archived: false, disabled: false });
      case root + '/pulls/37': return Response.json({
        number: 37, state: remote.merged ? 'closed' : 'open', draft: remote.draft, merged: remote.merged, node_id: 'PR37',
        head: { ref: remote.branch, sha: head, repo }, base: { ref: 'main', sha: base, repo },
        mergeable: true, mergeable_state: 'clean', merge_commit_sha: merged,
      });
      case root + '/git/ref/heads/' + branch:
        return Response.json({ ref: 'refs/heads/' + remote.branch, object: { type: 'commit', sha: head } });
      case root + '/commits/' + merged: return Response.json({ sha: merged, parents: [{ sha: base }, { sha: head }] });
      case root + '/commits/' + head + '/check-runs': return Response.json({
        total_count: 1, check_runs: [{
          head_sha: head, name: 'mobile', status: remote.conclusion ? 'completed' : 'in_progress', conclusion: remote.conclusion,
        }],
      });
      case root + '/commits/' + head + '/status': return Response.json({ total_count: 0, statuses: [], sha: head });
      default: throw new Error('Unexpected GitHub request ' + path);
    }
  };
  return { remote, request };
}

function linkedFixture() {
  const { dir, row, groupFixture } = managedSession();
  const { host, job } = groupFixture();
  const config = host.config();
  const parent: Grant = { ...config.targets[0], repositoryGroup: 'apps' };
  const target: Grant = {
    ...parent, id: 'mobile', name: 'Mobile',
    github: { repository, account: true, paired: true, access: 'maintain', allowChatReady: true, allowMerge: true, allowChatMerge: true },
  };
  const policy = (grant: Grant) => digest(JSON.stringify([config.model, config.image, grant]));
  row.policy = policy(parent);
  host.journal.save(row);
  const child: Task = {
    ...row, id: 'child', targetId: target.id, parentTaskId: row.id, repository: target.name, policy: policy(target),
    history: [], state: 'review', base, branch, branchName: branch, github: true, pullRequest: pr, commitSha: head,
    pushed: head, commitRevision: 'tree', review: {
      revision: 'tree', base, diff: '', files: [], truncated: false, checks: [{ name: 'unit', output: 'private', status: 'passed' }],
    },
  };
  const configure = () => writeFileSync(join(dir, 'settings.json'), JSON.stringify({ ...config, targets: [parent, target] }));
  configure();
  const { version } = host.githubSettings(row.owner);
  host.githubSettings(row.owner, { version, level: 'maintain', repositories: {} });
  child.policy = policy(host.grant(row.owner, target.id));
  host.journal.save(child);
  const { remote, request } = simulatedGithub();
  const credentials = { resolve: async () => ({ strategy: 'oauth' as const, token: 'fixture-only' }) };
  host['installationTokens'] = () => credentials;
  host.publisher = task => new GithubPublication(host.authorize(task), task, request, credentials);
  const getRepo = host.repository.bind(host);
  host.repository = task => {
    const repo = getRepo(task);
    repo.tree = async () => 'tree';
    return repo;
  };
  const access: RepositoryAccess = { verify: async () => {}, paired: true, deviceKey: 'tablet' };
  Object.assign(job, { repositories: access });
  const call = (content: string, revision = head, path = target.id) => host['executeWorkspace']({
    actor: 'agent', runId: 'run', conversation: 'conversation', args: { action: 'repository_github', path, content, revision },
  });
  const answer = (answer: string, deviceKey = 'tablet') =>
    host.updateConversation(row.owner, row.id, 'answer', { questionId: row.question!.id, answer }, deviceKey);
  const requestApproval = async (operation: 'ready' | 'merge') => {
    const result = call(operation);
    const early = result.then(() => { throw new Error('Missing approval'); });
    for (let i = 0; i < 100 && !row.question; i++) await Promise.race([early, delay(5)]);
    assert.ok(row.question);
    assert.match(row.question.text, operation === 'ready' ? /Mark ready/ : /Merge pull request/);
    for (const value of [pr, repository, branch, head]) assert.ok(row.question.text.includes(value));
    assert.deepEqual(row.question.options, ['Approve this operation', 'Cancel']);
    return { result };
  };
  const close = () => {
    job.abort.abort();
    host.journal.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { row, child, host, target, access, configure, remote, call, answer, requestApproval, close, abort: job.abort };
}

describe('GitHub actions on a linked checkout', () => {
  let f: ReturnType<typeof linkedFixture>;
  beforeEach(() => { f = linkedFixture(); });
  afterEach(() => f.close());

  it('reads the linked PR and hosted checks without authorizing any change', async () => {
    assert.deepEqual(await f.call('review'), { number: 37, draft: true });
    assert.deepEqual(await f.call('checks'), {
      sha: head, checks: [{ name: 'mobile', status: 'passed' }], state: 'passed', truncated: false,
    });
    await assert.rejects(f.call('monitor'), /Monitoring unavailable/);
    assert.equal(f.row.question, undefined);
    assert.deepEqual(f.remote.writes, []);
  });

  it('monitors only the child commit and stops on a changed account', async () => {
    let authority = 'active';
    Object.assign(f.host, { accountAuthority: async () => authority });
    f.remote.conclusion = '';
    assert.deepEqual(await f.call('monitor'), { sha: head, status: 'watching', state: 'pending' });
    const monitor = f.host['monitor'];
    assert.equal(monitor.status(f.child)?.status, 'watching');
    assert.equal(monitor.status({ ...f.row, pushed: head }), undefined);
    authority = 'replacement';
    await assert.rejects(f.call('monitor'), /permissions changed/);
    f.host.journal.db.prepare('UPDATE code_check_watch SET due=0 WHERE task=?').run(f.child.id);
    const previousRequests = f.remote.requests.length;
    await f.host['pollChecks']();
    assert.equal(monitor.status(f.child)?.status, 'revoked');
    assert.equal(f.remote.requests.length, previousRequests);
  });

  it('does not expose another target, a stale SHA, a new task or unrecognized actions', async () => {
    await assert.rejects(f.call('review', head, 'other'));
    for (const revision of ['', 'tree', base]) await assert.rejects(f.call('checks', revision), /current linked/);
    await assert.rejects(f.call('merge'), /unavailable/);
    await assert.rejects(f.call('draft'), /unavailable/);
    f.access.canRename = true;
    await assert.rejects(f.call('ready'), /direct follow-up/);
    f.access.canRename = false;
    f.row.additionalTargetIds = [];
    await assert.rejects(f.call('review'));
    assert.equal(f.row.question, undefined);
    assert.deepEqual(f.remote.requests, []);
  });

  it('binds each approval to its exact device, action, PR and checkout', async () => {
    const ready = await f.requestApproval('ready');
    assert.throws(() => f.answer('Approve this operation', 'other'), /device/);
    assert.deepEqual(f.remote.writes, []);
    f.answer('Approve this operation');
    assert.equal((await ready.result as Task).pullRequestReady, true);
    assert.deepEqual(f.remote.writes, ['/graphql']);
    await assert.rejects(f.call('ready'), /unavailable/);
    const merge = await f.requestApproval('merge');
    f.answer('Approve this operation');
    assert.equal((await merge.result as Task).mergedSha, merged);
    assert.deepEqual(f.remote.writes, ['/graphql', '/repos/example/mobile/pulls/37/merge']);
    assert.equal(f.row.mergedSha, undefined);
    assert.equal(f.host.read(f.row.owner, f.child.id).mergedSha, merged);
    await assert.rejects(f.call('merge'), /current linked/);
  });

  it('rejects cancellation and unrelated messages without a GitHub request', async () => {
    for (const answer of ['Cancel', 'yes']) {
      const { result } = await f.requestApproval('ready');
      f.answer(answer);
      await assert.rejects(result, /declined/);
      assert.equal(f.row.question, undefined);
    }
    assert.deepEqual(f.remote.requests, []);
  });

  it('clears a pending approval when the parent is stopped before answering', async () => {
    const { result } = await f.requestApproval('ready');
    f.abort.abort();
    await assert.rejects(result, { name: 'AbortError' });
    assert.equal(f.row.question, undefined);
    assert.deepEqual(f.remote.requests, []);
  });

  it('rejects a pending publication or a review that no longer matches the commit', async () => {
    f.child.pendingPublication = { action: 'ready', sha: head, op: 'unknown' };
    f.host.journal.save(f.child);
    await assert.rejects(f.call('ready'), /current linked/);
    f.child.pendingPublication = undefined;
    f.child.commitRevision = 'previous';
    f.host.journal.save(f.child);
    await assert.rejects(f.call('ready'), /current linked/);
    assert.equal(f.row.question, undefined);
    assert.deepEqual(f.remote.requests, []);
  });

  it('blocks an approved ready action when the remote PR now points to another branch', async () => {
    const { result } = await f.requestApproval('ready');
    f.remote.branch = 'other';
    f.answer('Approve this operation');
    await assert.rejects(result, /base or head changed/);
    assert.deepEqual(f.remote.writes, []);
    assert.equal(f.host.read(f.row.owner, f.child.id).pendingPublication, undefined);
  });

  it('blocks an approved merge when hosted checks have failed', async () => {
    f.child.pullRequestReady = true;
    f.host.journal.save(f.child);
    f.remote.draft = false;
    f.remote.conclusion = 'failure';
    const { result } = await f.requestApproval('merge');
    f.answer('Approve this operation');
    await assert.rejects(result, /GitHub checks must pass/);
    assert.deepEqual(f.remote.writes, []);
  });

  it('denies a stale session after approval even when its commit is unchanged', async () => {
    const { result } = await f.requestApproval('ready');
    f.host.journal.save(f.child);
    f.answer('Approve this operation');
    await assert.rejects(result, /checkout changed/);
    assert.deepEqual(f.remote.requests, []);
  });

  it('rechecks the child grant before any write after approval', async () => {
    const { result } = await f.requestApproval('ready');
    f.target.github!.allowChatReady = false;
    f.configure();
    f.answer('Approve this operation');
    await assert.rejects(result, /access changed|grant changed/);
    assert.deepEqual(f.remote.requests, []);
  });

  it('rejects parent revocation during GitHub preflight', async () => {
    const { result } = await f.requestApproval('ready');
    f.remote.beforeRead = () => { f.access.verify = async () => { throw new Error('Revoked'); }; };
    f.answer('Approve this operation');
    await assert.rejects(result, /preflight failed|Revoked/);
    assert.deepEqual(f.remote.writes, []);
  });

  it('discards a read result if the child changes during the API lookup', async () => {
    f.remote.beforeRead = () => { f.host.journal.save(f.child); };
    await assert.rejects(f.call('review'), /checkout changed/);
    assert.deepEqual(f.remote.writes, []);
  });
});
