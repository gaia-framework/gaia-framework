import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { managedSession } from '../fixtures/ManagedSession.js';
import type { Grant } from '../../../../src/modules/code/domain/Session.js';
import { GithubPublication } from '../../../../src/modules/code/infrastructure/repository/GithubPublication.js';
import { chatPublication, githubContext } from '../../../../src/infrastructure/code/workspace/GithubFollowUp.js';

describe('GitHub actions selected by the coding agent', () => {
  const base = 'a'.repeat(40);
  const sha = 'b'.repeat(40);
  const merged = 'c'.repeat(40);
  const branch = 'feature/calendar';
  const repository = 'example/calendar';
  const credential = 'GAIA_CODE_GITHUB_CHAT_FIXTURE';
  const prior = process.env[credential];
  let fixture: ReturnType<typeof managedSession>;
  let host: ReturnType<typeof fixture.conversationHost>;
  let grant: Grant;
  let draft: boolean;
  let mergedOnServer: boolean;
  let commands: string[];
  let writes: string[];
  let beforeWrite: () => void;
  let afterWrite: () => void;
  let verify: () => Promise<void>;
  let passing: boolean;

  const transport: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (init?.method !== 'GET') {
      writes.push(path);
      if (path === '/graphql') draft = false;
      else {
        assert.equal(path, '/repos/example/calendar/pulls/42/merge');
        assert.equal(JSON.parse(String(init?.body)).sha, sha);
        mergedOnServer = true;
      }
      afterWrite();
      return Response.json({ merged: mergedOnServer, sha: merged });
    }
    if (path.endsWith('/pulls/42')) {
      const repo = { full_name: repository };
      beforeWrite();
      return Response.json({
        number: 42, state: mergedOnServer ? 'closed' : 'open', draft, merged: mergedOnServer, node_id: 'P42',
        head: { ref: branch, sha, repo }, base: { ref: 'main', sha: base, repo },
        mergeable: true, mergeable_state: 'clean', merge_commit_sha: merged,
      });
    }
    if (path.endsWith('/commits/' + merged))
      return Response.json({ sha: merged, parents: [{ sha: base }, { sha }] });
    if (path.endsWith('/check-runs')) return Response.json({
      total_count: 1,
      check_runs: [{ head_sha: sha, name: 'build', status: 'completed', conclusion: passing ? 'success' : 'failure' }],
    });
    if (path.endsWith('/status')) return Response.json({ total_count: 0, statuses: [], sha });
    if (path.endsWith('/git/ref/heads/main'))
      return Response.json({ ref: 'refs/heads/main', object: { type: 'commit', sha: base } });
    assert.ok(path.endsWith('/git/ref/heads/' + branch));
    return Response.json({ ref: 'refs/heads/' + branch, object: { type: 'commit', sha } });
  };

  beforeEach(() => {
    process.env[credential] = 'test-only';
    fixture = managedSession();
    host = fixture.conversationHost();
    const { row } = fixture;
    draft = true;
    mergedOnServer = false;
    passing = true;
    writes = [];
    commands = [];
    verify = async () => {};
    beforeWrite = () => {};
    afterWrite = () => {};
    grant = {
      ...host.authorize(row),
      github: { credential, repository, paired: true, allowChatReady: true, allowMerge: true, allowChatMerge: true },
    };
    Object.assign(row, {
      base, branch, branchName: branch, github: true, pushed: sha, commitSha: sha, commitRevision: 'tree',
      pullRequest: 'https://github.com/example/calendar/pull/42',
      review: { revision: 'tree', base, files: [], diff: '', truncated: false,
        checks: [{ name: 'test', status: 'passed', output: '' }] },
    });
    host.journal.save(row);
    const repo = host.repository(row);
    repo.tree = async () => 'tree';
    host.repository = () => repo;
    host.authorize = () => grant;
    host.publisher = task => new GithubPublication(grant, task, transport);
    host['notifyOwner'] = async () => {};
    host['agent'] = async job => {
      const conversation = randomUUID();
      Object.assign(job.row, { actor: 'agent', run: 'run', conversation });
      host['jobs'].set(conversation, job);
      for (const action of commands) {
        await host['executeWorkspace']({
          actor: 'agent', runId: 'run', conversation,
          args: { action, path: '', revision: '', content: action === 'ask' ? 'Continue?' : '' },
        });
        if (action === 'ask') {
          host.updateConversation(row.owner, row.id, 'answer', {
            questionId: job.row.question!.id, answer: 'Cancel the request',
          });
        }
      }
      job.summary = 'Model response';
    };
  });

  afterEach(() => {
    host.journal.close();
    rmSync(fixture.dir, { recursive: true, force: true });
    if (prior === undefined) delete process.env[credential];
    else process.env[credential] = prior;
  });

  async function send(prompt: string, githubHead = sha) {
    const { owner, id } = fixture.row;
    const version = host.read(owner, id).version;
    const body = { prompt, githubHead, version, requestId: randomUUID() };
    const options = { revalidate: async () => {}, verifyPublication: () => verify() };
    const start = () => host.mutate(owner, id, 'turns', body, true, undefined, options);
    await start();
    while (host['jobs'].has(id)) await new Promise(resolve => setTimeout(resolve, 2));
    await start(); // Lost transport response must not redispatch.
    return host.read(owner, id);
  }

  it('distinguishes unavailable PR transitions from separately authorized pushes', () => {
    const context = githubContext({ ...fixture.row, pullRequest: undefined });
    assert.match(context, /No PR is linked/);
    assert.match(context, /Marking a PR ready and merging are unavailable/);
    assert.match(context, /repository tool permissions/);
  });

  it('uses tool selections independent of language, one publication per verified turn', async () => {
    commands = ['github_ready', 'github_ready', 'github_merge'];
    const ready = await send('Bitte zur Überprüfung freigeben.');
    assert.equal(ready.pullRequestReady, true);
    assert.equal(ready.state, 'review');
    assert.match(ready.history.at(-1)!.summary!, /#42 ready/);
    assert.deepEqual(writes, ['/graphql']);
    commands = ['github_merge'];
    const result = await send('Integra los cambios.');
    assert.equal(result.mergedSha, merged);
    assert.equal(result.pendingPublication, undefined);
    assert.deepEqual(writes, ['/graphql', '/repos/example/calendar/pulls/42/merge']);
  });

  it('never treats prompt text itself as a tool call and requires a pinned direct turn', async () => {
    commands = ['github_review'];
    await send('Mark this ready for review');
    commands = ['github_ready'];
    await send('Proceed', base);
    grant.github!.paired = false;
    await send('Proceed');
    grant.github!.paired = true;
    grant.github!.allowChatReady = false;
    await send('Proceed');
    assert.equal(chatPublication(fixture.row, grant, true, sha, 'op'), undefined);
    assert.deepEqual(writes, []);
  });

  it('syncs an external draft transition without gaining merge permission in the same turn', async () => {
    draft = false;
    commands = ['github_review', 'github_merge'];
    const reviewed = await send('Read PR status');
    assert.equal(reviewed.pullRequestReady, true);
    assert.deepEqual(writes, []);
    draft = true;
    const changed = await send('Check again');
    assert.equal(changed.pullRequestReady, undefined);
    assert.deepEqual(writes, []);
  });

  it('rechecks the exact checkout after interruption before the publication was armed', async () => {
    const { row } = fixture;
    row.interruptedGithubHead = row.pushed;
    const publisher = new GithubPublication(grant, row, transport);
    await publisher.reconcile();
    row.interruptedGithubHead = base;
    await assert.rejects(publisher.reconcile());
    row.interruptedGithubHead = sha;
    row.branch = 'another-branch';
    await assert.rejects(publisher.reconcile());
    assert.deepEqual(writes, []);
  });

  it('requires both merge switches and passing hosted checks', async () => {
    commands = ['github_ready'];
    await send('Ready');
    commands = ['github_merge'];
    grant.github!.allowChatMerge = false;
    await send('Merge');
    grant.github!.allowChatMerge = true;
    grant.github!.allowMerge = false;
    await send('Merge');
    grant.github!.allowMerge = true;
    passing = false;
    const result = await send('Merge');
    assert.match(result.message, /checks must pass/);
    assert.deepEqual(writes, ['/graphql']);
  });

  it('revalidates at dispatch and refuses a revoked session', async () => {
    let reads = 0;
    beforeWrite = () => {
      if (++reads === 2) verify = async () => { throw new Error('Revoked'); };
    };
    commands = ['github_ready'];
    const result = await send('Request review');
    assert.match(result.message, /No GitHub change/);
    assert.deepEqual(writes, []);
  });

  it('invalidates a write request even after a later clarification has been consumed', async () => {
    commands = ['github_ready', 'ask', 'pollAnswer'];
    const result = await send('Request review');
    assert.equal(result.question, undefined);
    assert.equal(result.pullRequestReady, undefined);
    assert.match(result.message, /No GitHub change/);
    assert.deepEqual(writes, []);
  });

  it('retains the exact operation for recovery after a lost remote acknowledgement', async () => {
    commands = ['github_ready'];
    afterWrite = () => { throw new Error('Connection closed'); };
    const result = await send('Ready');
    assert.equal(result.state, 'blocked');
    assert.equal(result.pendingPublication?.action, 'ready');
    assert.equal(result.pendingPublication?.sha, sha);
    assert.deepEqual(writes, ['/graphql']);
  });
});
