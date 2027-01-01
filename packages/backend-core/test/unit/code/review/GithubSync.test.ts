import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { GitScratch } from '../../../../src/modules/code/infrastructure/repository/GitScratch.js';
import { CodeError } from '../../../../src/modules/code/domain/Session.js';
import { GithubRepositoryReader } from '../../../../src/modules/code/infrastructure/repository/GithubPublication.js';
import { withGithubSyncSource } from '../../../../src/modules/code/infrastructure/repository/GithubSync.js';
import { GithubSyncCache } from '../../../../src/modules/code/infrastructure/repository/GithubSyncCache.js';
import { gitTransferTimeoutMs } from '@gaia-framework/action-executor-core/checkout';
import { command } from '../../../../src/modules/code/infrastructure/repository/RepositoryCommand.js';
import { transportTimeout } from '../../../../src/infrastructure/code/CodeWorker.js';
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

  it('reclaims marked scratch from exited processes while preserving live and unrelated files', async () => {
    const live = await new GitScratch(session.dir).create();
    const root = dirname(live);
    const gone = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    assert.equal(gone.status, 0);
    const stale = join(root, 'transfer-' + gone.pid + '-abcDEF');
    const unrelated = join(root, 'transfer-' + gone.pid + '-123456');
    for (const dir of [stale, unrelated]) {
      mkdirSync(dir, { mode: 0o700 });
      writeFileSync(join(dir, 'objects.pack'), 'test');
    }
    const marker = '.gaia-temporary-git';
    writeFileSync(join(stale, marker), basename(stale));
    writeFileSync(join(unrelated, marker), basename(live));
    const next = await new GitScratch(session.dir).create();
    assert.ok(!existsSync(stale));
    assert.ok(existsSync(join(unrelated, 'objects.pack')));
    for (const existing of [live, next]) assert.equal(readFileSync(join(existing, marker), 'utf8'), basename(existing));
  });

  const git = async (cwd: string, ...args: string[]) => (await command('git', args, cwd)).toString().trim();
  const localFetch: typeof command = async (program, args, cwd, input, signal, index, options) => {
    directory = cwd;
    assert.equal(program, 'git');
    assert.equal(options?.githubSync, 'download');
    assert.equal(options?.githubAuth, 'Basic ' + Buffer.from('x-access-token:' + authorization).toString('base64'));
    const spec = args.at(-1);
    assert.equal(args.at(-2), 'https://github.com/' + repository + '.git');
    assert.ok(spec === ref + ':' + ref || spec === '+' + ref + ':' + ref);
    assert.ok(!args.join(' ').includes(authorization));
    for (const flag of ['credential.helper=', 'core.hooksPath=/dev/null', 'http.followRedirects=false',
      '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', 'fetch.fsckObjects=true']) {
      assert.ok(args.includes(flag), flag);
    }
    // Substitute just the network transport. Do not pass the authorization option to the file transport.
    return command(program, [...args.slice(0, -2), session.dir, spec], cwd, input, signal, index);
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

  it('keeps ordinary worker deadlines short and allows sequential transfer stages', () => {
    const timeout = (action: string) => transportTimeout('/workspace', { args: { action } });
    for (const action of ['git_sync', 'repository_push', 'repository_draft', 'repository_pr']) {
      assert.ok(timeout(action) > 4 * gitTransferTimeoutMs);
    }
    assert.equal(timeout('read'), 180_000);
    assert.equal(transportTimeout('/draft-access', {}), 10_000);
  });

  it('negotiates only the managed task base, then leaves the task independent of the temporary source', async () => {
    const base = await initialize();
    const task = join(session.dir, 'task.git');
    await git(session.dir, 'clone', '--bare', '--no-local', '--', session.dir, task);
    const expectedHead = await commit('new contents');
    const fetch: typeof command = async (...args) => {
      assert.ok(args[1].includes('--negotiation-tip=' + base));
      assert.equal(await git(args[2], 'cat-file', '-t', base), 'commit');
      assert.equal(await git(args[2], 'for-each-ref'), '');
      return localFetch(...args);
    };
    await withGithubSyncSource({ ...source, expectedHead, managed: { directory: task, base } }, async sync => {
      assert.equal(await git(sync.directory, 'rev-parse', ref), expectedHead);
      await git(task, 'fetch', '--no-write-fetch-head', '--no-tags', '--', sync.directory, expectedHead);
    }, undefined, fetch);
    assert.ok(!existsSync(directory));
    assert.ok(!existsSync(join(task, 'objects', 'info', 'alternates')));
    assert.equal(await git(task, 'rev-parse', ref), base);
    assert.equal(await git(task, 'show', expectedHead + ':data'), 'new contents');
  });

  it('reuses only private, verified history and removes outgoing packets, failures and over-budget entries', async () => {
    const base = await initialize();
    const local = { owner: 'alice', grant: 'demo', revision: '1', repositoryId: '2' };
    const request = { ...source, expectedHead: await commit('new'), local };
    const cache = new GithubSyncCache();
    const pack = await withGithubSyncSource(request, sync => sync.pack(base), undefined, localFetch, cache);
    const saved = directory;
    assert.ok(existsSync(saved));
    assert.ok(!existsSync(pack));
    const next = { ...request, expectedHead: await commit('newer') };
    const fail = async () => { throw new Error('Cancelled'); };
    for (const changed of [{ owner: 'bob' }, { grant: 'other' }, { revision: '2' }, { repositoryId: '3' }]) {
      await assert.rejects(withGithubSyncSource({ ...next, local: { ...local, ...changed } }, fail,
        undefined, localFetch, cache), /Cancelled/);
      assert.notEqual(directory, saved);
      assert.ok(!existsSync(directory));
    }
    await assert.rejects(withGithubSyncSource(next, async sync => {
      assert.equal(sync.directory, saved);
      assert.equal(await git(saved, 'rev-parse', ref), next.expectedHead);
      assert.equal(await git(saved, 'remote'), '');
      return fail();
    }, undefined, localFetch, cache), /Cancelled/);
    assert.ok(!existsSync(saved));
    await withGithubSyncSource(next, sync => sync.pack(base), undefined, localFetch, new GithubSyncCache(0));
    assert.ok(!existsSync(directory));
  });

  it('refreshes a rewritten cached branch while still rejecting a divergent task base', async () => {
    const base = await initialize();
    const oldHead = await commit('first');
    const request = { ...source, expectedHead: oldHead, local: { owner: 'alice', grant: 'demo', revision: '1' } };
    const cache = new GithubSyncCache();
    await withGithubSyncSource(request, sync => sync.pack(base), undefined, localFetch, cache);
    const saved = directory;
    await git(session.dir, 'commit', '--amend', '-qm', 'Rewritten');
    const expectedHead = await git(session.dir, 'rev-parse', 'HEAD');
    await assert.rejects(withGithubSyncSource({ ...request, expectedHead }, async sync => {
      assert.equal(sync.directory, saved);
      assert.equal(await git(saved, 'rev-parse', ref), expectedHead);
      assert.ok(existsSync(await sync.pack(base)));
      return sync.pack(oldHead);
    }, undefined, localFetch, cache), { status: 409, kind: 'history-diverged' });
    assert.ok(!existsSync(saved));
  });

  it('retains only verified history across an interrupted agent transfer and reauthenticates before reuse', async () => {
    const base = await initialize();
    const expectedHead = await commit('new contents');
    const request = { ...source, expectedHead, local: { owner: 'alice', grant: 'demo', revision: '1' } };
    const cache = new GithubSyncCache();
    const fail = (error: CodeError, stop?: AbortController) => withGithubSyncSource(request, async sync => {
      assert.ok(existsSync(await sync.pack(base)));
      stop?.abort();
      throw error;
    }, stop?.signal, localFetch, cache);
    const interrupted = new CodeError(503, 'Disconnected');
    await assert.rejects(fail(interrupted), error => error === interrupted);
    const saved = directory;
    assert.ok(!existsSync(join(saved, 'outgoing')));
    assert.equal(await git(saved, 'remote'), '');
    assert.ok(!readFileSync(join(saved, 'config'), 'utf8').includes('extraHeader'));
    await assert.rejects(fail(new CodeError(503, 'Range interrupted')), /Range interrupted/);
    assert.equal(directory, saved);
    assert.ok(!existsSync(join(saved, 'outgoing')));
    let attempted;
    const denied: typeof command = async (_program, _args, cwd) => {
      attempted = { cwd, head: await git(cwd, 'rev-parse', ref) };
      throw new Error('Access changed');
    };
    let used = false;
    await assert.rejects(withGithubSyncSource(request, async () => { used = true; }, undefined, denied, cache),
      { status: 502, kind: 'download-failed' });
    assert.deepEqual(attempted, { cwd: saved, head: expectedHead });
    assert.ok(!used);
    assert.ok(!existsSync(saved));
    await assert.rejects(fail(new CodeError(403, 'Revoked')), /Revoked/);
    assert.ok(!existsSync(directory));
    await assert.rejects(fail(interrupted, new AbortController()), error => error === interrupted);
    assert.ok(!existsSync(directory));
  });

  it('relays an authenticated v2 delta, rechecks the branch and reuses exact bytes on a retry', async () => {
    const { dir, row } = session;
    await initialize();
    writeFileSync(join(dir, '.gitattributes'), '*.bin -text\n');
    await git(dir, 'add', '.gitattributes');
    const base = await commit(randomBytes(256 * 1024));
    const agent = join(dir, 'agent.git');
    await git(dir, 'clone', '--bare', '--no-local', '--', dir, agent);
    const expectedHead = await commit('new content');
    const local = { owner: row.owner, grant: 'demo', revision: '5' };
    const cache = new GithubSyncCache();
    let live = expectedHead;
    let requests = 0;
    const request: typeof fetch = async (url, init) => {
      requests++;
      assert.equal(url, 'https://github.com/example/calendar.git/git-upload-pack');
      assert.equal(init?.method, 'POST');
      assert.equal(init?.redirect, 'error');
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('Git-Protocol'), 'version=2');
      assert.equal(headers.get('Authorization'), 'Basic ' + Buffer.from('x-access-token:' + authorization).toString('base64'));
      const input = String(init?.body);
      assert.ok(input.includes('have ' + base + '\n') && input.includes('want ' + expectedHead + '\n'));
      assert.ok(!input.includes('thin-pack') && !input.includes(authorization));
      const reply = spawnSync('git', ['upload-pack', '--stateless-rpc', '.'], {
        input, cwd: dir, env: { ...process.env, GIT_PROTOCOL: 'version=2' },
      });
      assert.equal(reply.status, 0, reply.stderr.toString());
      // Exercise header and data boundaries split across separate reads.
      const stream = new ReadableStream({
        start(controller) {
          for (const byte of reply.stdout) controller.enqueue(Uint8Array.of(byte));
          controller.close();
        },
      });
      return new Response(stream, { headers: { 'content-type': 'application/x-git-upload-pack-result' } });
    };
    const range = { base, request, confirm: async () => live };
    const download = { ...source, local, expectedHead, range };
    const noClone = async () => assert.fail('Unexpected full fetch');
    let bytes: Buffer;
    await assert.rejects(withGithubSyncSource(download, async sync => {
      directory = sync.directory;
      bytes = readFileSync(await sync.pack(base));
      assert.ok(bytes.length < 2048);
      assert.equal(bytes.readUInt32BE(8), 3);
      await assert.rejects(git(directory, 'cat-file', '-t', base));
      throw new CodeError(503, 'Disconnected');
    }, undefined, noClone, cache), /Disconnected/);
    await withGithubSyncSource(download, async sync => {
      assert.equal(directory, sync.directory);
      const pack = readFileSync(await sync.pack(base));
      assert.deepEqual(pack, bytes);
      await command('git', ['index-pack', '--stdin', '--strict'], agent, pack);
      assert.equal(await git(agent, 'show', expectedHead + ':data'), 'new content');
      await assert.rejects(sync.pack('b'.repeat(40)), /Invalid task base/);
    }, undefined, noClone, cache);
    await assert.rejects(withGithubSyncSource(download, async sync => {
      assert.equal(sync.directory, directory);
      await sync.pack(base);
      throw new CodeError(409, 'Agent rejected the pack');
    }, undefined, noClone, cache), { status: 409 });
    assert.equal(requests, 1);
    assert.ok(!existsSync(directory));
    await withGithubSyncSource(download, async sync => {
      directory = sync.directory;
      assert.ok(existsSync(await sync.pack(base)));
    }, undefined, noClone, cache);
    assert.equal(requests, 2);
    live = base;
    await assert.rejects(withGithubSyncSource(download, noClone, undefined, noClone, cache), { kind: 'source-changed' });
    assert.equal(requests, 2);
    assert.ok(!existsSync(directory));
  });

  it('rejects corrupt or incomplete upload-pack responses before dispatching a stream', async () => {
    const base = 'a'.repeat(40);
    const expectedHead = 'b'.repeat(40);
    const local = { owner: 'alice', grant: 'demo', revision: '1' };
    const unexpected = async () => assert.fail('Unexpected callback');
    for (const body of ['zzzz', '0001', '0008oops', '000dpackfile\n0006\x03!', '000dpackfile\n0006\x01',
      '000dpackfile\n0005\x020000x', '000dpackfile\n0009\x01PACK0000']) {
      const request: typeof fetch = async () => new Response(body, {
        headers: { 'Content-Type': 'application/x-git-upload-pack-result' },
      });
      const range = { base, request, confirm: unexpected };
      await assert.rejects(withGithubSyncSource({ ...source, local, expectedHead, range }, unexpected,
        undefined, unexpected), { kind: 'download-failed' });
    }
  });

  it('regenerates identical bytes from a repacked cache when resuming a GitHub transfer', async () => {
    const base = await initialize();
    const contents = 'calendar'.repeat(32768);
    await commit(contents + 'first');
    const expectedHead = await commit(contents + 'second');
    const request = { ...source, expectedHead, local: { owner: 'alice', grant: 'demo', revision: '1' } };
    const cache = new GithubSyncCache();
    const first = await withGithubSyncSource(request, async sync => {
      const bytes = readFileSync(await sync.pack(base));
      await git(sync.directory, '-c', 'pack.compression=9', 'repack', '-aFd', '--window=0');
      return bytes;
    }, undefined, localFetch, cache);
    const saved = directory;
    await assert.rejects(withGithubSyncSource(request, async sync => {
      assert.equal(sync.directory, saved);
      assert.deepEqual(readFileSync(await sync.pack(base)), first);
      throw new Error('Stop after comparison');
    }, undefined, localFetch, cache), /Stop after comparison/);
    assert.ok(!existsSync(saved));
  });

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

  it('negotiates only a verified forward range and stops on mismatched comparison metadata', async () => {
    const { row } = session;
    const base = 'a'.repeat(40);
    const head = 'b'.repeat(40);
    row.base = base;
    const grant = {
      id: 'demo', name: 'Calendar', branch, users: [row.owner], test: 'true',
      github: { repository, account: true, paired: true },
      local: { deviceId: 'pc', handle: 'example', label: 'Computer', revision: '1' },
    };
    const replies = [
      { base_commit: { sha: head }, merge_base_commit: { sha: base }, status: 'ahead' },
      { base_commit: { sha: base }, merge_base_commit: { sha: head }, status: 'diverged' },
      { base_commit: { sha: base }, merge_base_commit: { sha: base }, status: 'ahead' },
    ];
    let transfers = 0;
    const request: typeof fetch = async (url, init) => {
      if (init?.method === 'POST') {
        transfers++;
        assert.equal(url, 'https://github.com/' + repository + '.git/git-upload-pack');
        return new Response(null, { status: 403 });
      }
      const endpoint = 'https://api.github.com/repos/' + repository;
      if (url === endpoint) return Response.json({ id: 21, full_name: repository, archived: false, disabled: false });
      assert.equal(url, endpoint + '/compare/' + base + '...' + head + '?per_page=1&page=2');
      return Response.json(replies.shift());
    };
    const reader = new GithubRepositoryReader(grant, row, request, {
      resolve: async () => ({ token: authorization, strategy: 'oauth' as const }),
    });
    const sync = () => reader.withSyncSource(head, async () => assert.fail('Unexpected callback'));
    await assert.rejects(sync(), { kind: 'history-diverged' });
    await assert.rejects(sync(), { kind: 'history-diverged' });
    assert.equal(transfers, 0);
    await assert.rejects(sync(), { kind: 'download-failed' });
    assert.equal(transfers, 1);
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
