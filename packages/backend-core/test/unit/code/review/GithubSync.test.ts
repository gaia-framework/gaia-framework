import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GithubRepositoryReader } from '../../../../src/modules/code/infrastructure/repository/GithubPublication.js';
import { withGithubSyncSource } from '../../../../src/modules/code/infrastructure/repository/GithubSync.js';
import { command } from '../../../../src/modules/code/infrastructure/repository/RepositoryCommand.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('Read-only GitHub sync source', function () {
  this.timeout(60000);
  const repository = 'example/calendar';
  const branch = 'release/next';
  const ref = 'refs/heads/' + branch;
  const authorization = 'fixture-only';
  const source = { repository, branch, authorization };
  let session: ReturnType<typeof managedSession>;
  let directory: string;

  beforeEach(() => {
    session = managedSession();
    directory = '';
  });
  afterEach(() => rmSync(session.dir, { recursive: true, force: true, maxRetries: 3 }));

  const git = async (cwd: string, ...args: string[]) => (await command('git', args, cwd)).toString().trim();
  const localFetch: typeof command = async (program, args, cwd, input, signal, index, options) => {
    directory = cwd;
    assert.equal(program, 'git');
    assert.equal(options?.githubSync, 'download');
    assert.equal(options?.githubAuth, 'Basic ' + Buffer.from('x-access-token:' + authorization).toString('base64'));
    assert.deepEqual(args.slice(-2), ['https://github.com/' + repository + '.git', ref + ':' + ref]);
    assert.ok(!args.join(' ').includes(authorization));
    for (const flag of ['credential.helper=', 'core.hooksPath=/dev/null', 'http.followRedirects=false',
      '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', 'fetch.fsckObjects=true']) {
      assert.ok(args.includes(flag), flag);
    }
    // Substitute just the network transport. Do not pass the authorization option to the file transport.
    return command(program, [...args.slice(0, -2), session.dir, ref + ':' + ref], cwd, input, signal, index);
  };

  async function commit(contents: string | Buffer) {
    writeFileSync(join(session.dir, 'data'), contents);
    await git(session.dir, 'add', 'data');
    await git(session.dir, 'commit', '-qm', 'Update data');
    return git(session.dir, 'rev-parse', 'HEAD');
  }

  async function initialize() {
    await git(session.dir, 'init', '-q', '-b', branch);
    return commit('before');
  }

  it('fetches just the approved head and transfers a non-thin pack containing only new objects', async () => {
    const base = await initialize();
    const agent = join(session.dir, 'agent.git');
    mkdirSync(agent);
    await git(agent, 'init', '--bare', '-q');
    await git(agent, 'fetch', '--no-tags', '--', session.dir, ref);
    await git(session.dir, 'tag', branch, base);
    await git(session.dir, 'branch', 'other', base);
    const expectedHead = await commit('after');
    const pack = await withGithubSyncSource({ ...source, expectedHead }, async sync => {
      assert.equal(await git(sync.directory, 'for-each-ref', '--format=%(refname)'), ref);
      assert.equal(await git(sync.directory, 'remote'), '');
      assert.equal(await git(sync.directory, 'rev-parse', '--is-bare-repository'), 'true');
      assert.equal(await git(sync.directory, 'rev-parse', ref), expectedHead);
      assert.equal(existsSync(join(sync.directory, 'FETCH_HEAD')), false);
      await assert.rejects(sync.pack('a'.repeat(40)), { status: 409, kind: 'history-diverged' });
      const sibling = await git(sync.directory, 'commit-tree', base + '^{tree}', '-p', base, '-m', 'Sibling');
      await assert.rejects(sync.pack(sibling), { status: 409, kind: 'history-diverged' });
      await assert.rejects(sync.pack('HEAD~'), /Invalid task base/);
      return readFileSync(await sync.pack(base));
    }, undefined, localFetch);
    assert.equal(existsSync(directory), false);
    assert.equal(pack.readUInt32BE(8), 3); // commit, tree and changed blob
    await command('git', ['index-pack', '--stdin', '--strict'], agent, pack);
    assert.equal(await git(agent, 'show', expectedHead + ':data'), 'after');
    assert.equal(await git(agent, 'rev-parse', expectedHead + '^'), base);
  });

  it('rejects changed branches and cleans up disk-backed packs larger than the command output buffer', async () => {
    const first = await initialize();
    const expectedHead = await commit(randomBytes(25 * 1024 * 1024));
    const unexpected = async () => assert.fail('Unexpected callback');
    await assert.rejects(withGithubSyncSource({ ...source, expectedHead: first }, unexpected, undefined, localFetch),
      { status: 409, kind: 'source-changed' });
    assert.equal(existsSync(directory), false);
    await assert.rejects(withGithubSyncSource({ ...source, expectedHead }, async sync => {
      const pack = await sync.pack(first);
      assert.ok(statSync(pack).size > 24 * 1024 * 1024);
      throw new Error('Interrupted transfer');
    }, undefined, localFetch), /Interrupted transfer/);
    assert.equal(existsSync(directory), false);
  });

  it('rejects untrusted sources before downloading and discards transport error details', async () => {
    const request = { ...source, expectedHead: 'a'.repeat(40) };
    const unexpected = async () => assert.fail('Unexpected callback');
    for (const invalid of [{ repository: 'example/../../x' }, { branch: 'main:other' }, { expectedHead: 'HEAD' }]) {
      await assert.rejects(withGithubSyncSource({ ...request, ...invalid }, unexpected, undefined, localFetch),
        /Invalid GitHub source/);
    }
    assert.equal(directory, '');
    await assert.rejects(withGithubSyncSource(request, unexpected, undefined, async (_program, _args, cwd) => {
      directory = cwd;
      throw new Error(authorization);
    }), { status: 502, kind: 'download-failed', message: /^GitHub download failed[^:]*\.$/ });
    assert.equal(existsSync(directory), false);
  });

  it('only requests contents read access and refuses a changed GitHub installation repository', async () => {
    const app = { appProfile: 'demo', installationId: '42', repositoryId: '21' };
    const reader = new GithubRepositoryReader({
      id: 'demo', name: 'Calendar', branch, users: ['alice'], test: 'true', github: { repository, app, access: 'read' },
    }, session.row, async (url, init) => {
      assert.equal(url, 'https://api.github.com/repos/' + repository);
      assert.equal(init?.method, 'GET');
      return Response.json({ id: 123, full_name: repository, archived: false, disabled: false });
    }, {
      createToken: async request => {
        assert.deepEqual(request.permissions, { contents: 'read' });
        assert.deepEqual(request.repositoryIds, ['21']);
        return { token: authorization, expiresAt: new Date(Date.now() + 60000) };
      },
    });
    const unexpected = async () => assert.fail('Unexpected callback');
    await assert.rejects(reader.withSyncSource('a'.repeat(40), unexpected), /unavailable or changed/);
    await assert.rejects(reader.withSyncSource('a'.repeat(40), unexpected, AbortSignal.abort()), { name: 'AbortError' });
  });
});
