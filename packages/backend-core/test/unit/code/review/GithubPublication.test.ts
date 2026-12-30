import { GithubPublication } from '../../../../src/modules/code/infrastructure/repository/GithubPublication.js';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CodeHost } from '../../../../src/infrastructure/code/CodeHost.js';
import { digest } from '../../../../src/modules/code/infrastructure/persistence/Journal.js';
import { Repository } from '../../../../src/modules/code/infrastructure/repository/Repository.js';
import { managedSession } from '../fixtures/ManagedSession.js';

function branchResponse(url: string, sha: string) {
  const branch = new URL(url).pathname.split('/git/ref/heads/')[1];
  assert.ok(branch);
  return Response.json({ ref: 'refs/heads/' + branch, object: { type: 'commit', sha } });
}

describe('Managed Code session — Github Publication', function () {
  this.timeout(30000);

  let session: ReturnType<typeof managedSession>;
  let dir: typeof session.dir;
  let row: typeof session.row;

  beforeEach(() => {
    session = managedSession();
    ({ dir, row } = session);
  });

  afterEach(() => rmSync(session.dir, { recursive: true, force: true }));

  it('only reports passing CI for complete results on the exact published SHA', async () => {
    const sha = 'c'.repeat(40);
    Object.assign(row, {
      branch: 'gaia/sample',
      pushed: sha,
      commitSha: sha,
      commitRevision: 'tree',
      review: { revision: 'tree' },
    });
    const grant = {
      id: 'demo',
      name: 'Demo',
      users: ['alice'],
      test: 'fixed',
      branch: 'main',
      github: { repository: 'example/web', credential: 'GAIA_CODE_GITHUB_CI_PROOF' },
    };
    const prior = process.env.GAIA_CODE_GITHUB_CI_PROOF;
    process.env.GAIA_CODE_GITHUB_CI_PROOF = 'test-only';
    try {
      let head = sha,
        total = 1,
        state = 'success',
        result = 'success';
      const api: typeof fetch = async (url, init) => {
        assert.equal(init?.method, 'GET');
        if (String(url).includes('check-runs?'))
          return Response.json({
            total_count: total,
            check_runs: [{ head_sha: sha, status: 'completed', name: 'Test', conclusion: result }],
          });
        if (String(url).includes('status?'))
          return Response.json({ sha, statuses: [{ context: 'Lint', state }], total_count: 1 });
        return branchResponse(String(url), head);
      };
      const provider = new GithubPublication(grant, row, api);
      assert.equal((await provider.ci()).state, 'passed');
      state = 'pending';
      assert.equal((await provider.ci()).state, 'pending');
      result = 'failure';
      assert.equal((await provider.ci()).state, 'failed');
      state = 'success';
      result = 'success';
      total = 101;
      assert.equal((await provider.ci()).state, 'unknown');
      head = 'd'.repeat(40);
      await assert.rejects(provider.ci(), /Remote changed/);
    } finally {
      if (prior === undefined) delete process.env.GAIA_CODE_GITHUB_CI_PROOF;
      else process.env.GAIA_CODE_GITHUB_CI_PROOF = prior;
    }
  });

  it('shares only in-flight freshness checks and reauthorizes after agent responses', async () => {
    const path = join(dir, 'settings.json');
    const image = 'test@sha256:' + 'a'.repeat(64);
    const grant = {
      id: 'demo',
      name: 'Example',
      users: ['alice'],
      test: 'true',
      branch: 'main',
      local: { handle: 'test', label: 'QA', deviceId: 'test', keyFile: join(dir, 'key'), revision: '1' },
    };
    const settings = { directory: dir, image, model: row.model, enabled: true, targets: [grant] };
    writeFileSync(path, JSON.stringify(settings));
    row.policy = digest(JSON.stringify([row.model, image, grant]));
    row.state = 'review';
    row.review = { base: 'base', revision: 'saved', files: [], checks: [], diff: '', truncated: false };
    const host = new CodeHost(path);
    try {
      writeFileSync(path, JSON.stringify({ ...settings, targets: [grant, grant] }));
      assert.throws(() => host.grants('alice'), /Code disabled/);
      writeFileSync(path, JSON.stringify(settings));
      host.journal.save(row);
      let calls = 0;
      let answer = 'saved';
      const repo = new Repository(settings, grant, row);
      repo.tree = async () => {
        calls++;
        if (!answer) throw Error('disconnected');
        return answer;
      };
      host.repository = () => repo;
      const check = () => host.freshness('alice', row.id);
      const both = await Promise.all([check(), check()]);
      assert.equal(calls, 1);
      assert.ok(both.every((r) => r.current));
      answer = 'changed';
      assert.equal((await check()).current, false);
      answer = '';
      await assert.rejects(check(), /disconnected/);
      answer = 'saved';
      const pending = check();
      host.journal.save(row);
      await assert.rejects(pending, /Review changed/);
      const revoked = check();
      writeFileSync(path, JSON.stringify({ ...settings, targets: [] }));
      await assert.rejects(revoked, /Repository unavailable/);
      await assert.rejects(check(), /Repository unavailable/);
      assert.equal(calls, 5);
    } finally {
      host.journal.close();
    }
  });

  it('restricts each App token to one repository and the operation under review', async () => {
    const app = { appProfile: 'interactive', installationId: '101', repositoryId: '501' };
    const github = { repository: 'example/web', app };
    const grant = { id: 'demo', users: ['alice'], name: 'web', test: 'true', branch: 'main', github };
    const sha = 'e'.repeat(40);
    Object.assign(row, {
      branch: 'gaia/sample',
      base: 'base',
      commitRevision: 'tree',
      commitSha: sha,
      review: { revision: 'tree' },
    });
    const requests: unknown[] = [];
    let expires = 60000;
    const issuer = {
      async createToken(request: unknown) {
        requests.push(request);
        return {
          token: 'synthetic.+/~-' + requests.length + '==',
          expiresAt: new Date(Date.now() + expires),
        };
      },
    };
    let id = 501,
      writes = 0;
    const api: typeof fetch = async (url, init) => {
      const path = new URL(String(url)).pathname;
      assert.equal(init?.redirect, 'error');
      assert.equal(
        new Headers(init?.headers).get('Authorization'),
        'Bearer synthetic.+/~-' + requests.length + '==',
      );
      if (path === '/repos/example/web')
        return Response.json({ id, full_name: 'example/web', archived: false, disabled: false });
      if (path.endsWith('/pulls')) {
        if (init?.method === 'GET') return Response.json([]);
        writes++;
        return Response.json({
          number: 5,
          state: 'open',
          draft: true,
          title: 'Ready',
          head: { ref: row.branch, sha, repo: { full_name: github.repository } },
          base: { ref: 'main', sha: 'base', repo: { full_name: github.repository } },
        });
      }
      if (path.endsWith('/check-runs')) return Response.json({ total_count: 0, check_runs: [] });
      if (path.endsWith('/status')) return Response.json({ sha, statuses: [], total_count: 0 });
      return branchResponse(String(url), path.endsWith('/main') ? 'base' : sha);
    };
    const publisher = new GithubPublication(grant, row, api, issuer);
    await publisher.push(async (_url, auth) => {
      assert.equal(auth, 'Basic ' + Buffer.from('x-access-token:synthetic.+/~-1==').toString('base64'));
      writes++;
    });
    row.pushed = sha;
    await publisher.ci();
    await publisher.draft('Ready');
    row.pendingPublication = { op: 'draft-operation', action: 'draft', sha, title: 'Ready' };
    await assert.rejects(publisher.reconcile(), /manual review/);
    assert.deepEqual(
      requests,
      [
        { contents: 'write' },
        { contents: 'read', checks: 'read', statuses: 'read' },
        { contents: 'read', pull_requests: 'write' },
        { contents: 'read', pull_requests: 'read' },
      ].map((permissions) => ({
        appProfile: 'interactive',
        installationId: '101',
        repositoryIds: ['501'],
        permissions,
      })),
    );
    const forbidden = async () => {
      writes++;
    };
    id = 999;
    await assert.rejects(publisher.push(forbidden, forbidden), /repository unavailable/);
    expires = -1;
    await assert.rejects(publisher.push(forbidden, forbidden), /access unavailable/);
    await assert.rejects(new GithubPublication(grant, row, api).push(forbidden), /App unavailable/);
    await assert.rejects(
      new GithubPublication(grant, row, api, {
        async createToken() {
          throw Error('private failure');
        },
      }).push(forbidden),
      /access unavailable/,
    );
    assert.equal(writes, 2);
    for (const invalid of [
      { ...github, credential: 'GAIA_CODE_GITHUB_TOKEN' },
      { ...github, app: { ...app, repositoryId: '0' } },
      { ...github, app: { ...app, installationId: '9999999999999999999' } },
      { ...github, app: { ...app, appProfile: '../other' } },
    ]) {
      assert.throws(
        () => new GithubPublication({ ...grant, github: invalid }, row, api, issuer),
        /Invalid GitHub/,
      );
    }
  });
  it('pins hosted approval to repository, branch and verified commit, with a separate draft decision', async () => {
    const grant = {
      users: ['alice'],
      id: 'demo',
      name: 'test',
      source: dir,
      branch: 'main',
      test: 'true',
      github: { repository: 'example/web', credential: 'GAIA_CODE_GITHUB_TEST_ONLY' },
    };
    const old = process.env.GAIA_CODE_GITHUB_TEST_ONLY;
    process.env.GAIA_CODE_GITHUB_TEST_ONLY = 'test-only';
    try {
      Object.assign(row, {
        branch: 'gaia/sample',
        base: 'base',
        commitRevision: 'tree',
        commitSha: 'revision',
        review: { revision: 'tree' },
      });
      const draft = {
        draft: true,
        number: 1,
        state: 'open',
        title: 'Review',
        head: { sha: 'revision', ref: row.branch, repo: { full_name: 'example/web' } },
        base: { sha: 'base', ref: 'main', repo: { full_name: 'example/web' } },
      };
      let posts = 0,
        sent = 0,
        head = 'revision';
      const api: typeof fetch = async (url, init) => {
        assert.ok(String(url).startsWith('https://api.github.com/repos/example/web/'));
        assert.equal(init?.redirect, 'error');
        if (String(url).includes('/pulls?')) return Response.json(posts ? [draft] : []);
        if (init?.method === 'POST') {
          posts++;
          assert.deepEqual(JSON.parse(String(init.body)), {
            draft: true,
            title: 'Review',
            base: 'main',
            head: 'gaia/sample',
          });
          throw Error('Lost response after creation');
        }
        return branchResponse(String(url), String(url).endsWith('/main') ? 'base' : head);
      };
      assert.throws(() => new GithubPublication({ ...grant, users: ['bob'] }, row, api));
      assert.throws(
        () =>
          new GithubPublication(
            { ...grant, github: { ...grant.github, repository: '../example' } },
            row,
            api,
          ),
      );
      const provider = new GithubPublication(grant, row, api);
      await assert.rejects(provider.draft('Review'));
      const revoked = async () => {
        throw new Error('Access revoked');
      };
      await assert.rejects(
        provider.push(async () => {
          sent++;
        }, revoked),
        /Access revoked/,
      );
      assert.equal(sent, 0);
      await provider.push(async (url) => {
        sent++;
        assert.equal(url, 'https://github.com/example/web.git');
      });
      assert.equal(sent, 1);
      assert.equal(posts, 0);
      row.pushed = row.commitSha;
      head = 'moved';
      await assert.rejects(provider.draft('Review'));
      assert.equal(posts, 0);
      head = 'revision';
      await assert.rejects(provider.draft('Review', revoked), /Access revoked/);
      assert.equal(posts, 0);
      assert.equal(await provider.draft('Review'), 'https://github.com/example/web/pull/1');
      const written = posts;
      row.pendingPublication = { action: 'draft', title: 'Review', op: 'reconcile', sha: 'revision' };
      await provider.reconcile();
      assert.equal(row.pullRequest, 'https://github.com/example/web/pull/1');
      row.pullRequest = undefined;
      draft.head.repo.full_name = 'fork/web';
      await assert.rejects(provider.reconcile());
      assert.equal(posts, written);
      row.pendingPublication = undefined;
      await assert.rejects(provider.draft('Review'));
      draft.head.repo.full_name = 'example/web';
      row.pullRequest = await provider.draft('Review');
      assert.equal(row.pullRequest, 'https://github.com/example/web/pull/1');
      await assert.rejects(provider.draft('Review'));
      assert.equal(posts, 1);
    } finally {
      if (old === undefined) delete process.env.GAIA_CODE_GITHUB_TEST_ONLY;
      else process.env.GAIA_CODE_GITHUB_TEST_ONLY = old;
    }
  });
});
