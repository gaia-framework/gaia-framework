import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { GithubRepositoryReader } from '../../../../src/modules/code/infrastructure/repository/GithubPublication.js';
import { withGithubSyncSource } from '../../../../src/modules/code/infrastructure/repository/GithubSync.js';
import { command } from '../../../../src/modules/code/infrastructure/repository/RepositoryCommand.js';
import { managedSync } from '../fixtures/ManagedSync.js';

describe('Comparing the approved git_sync source with GitHub', function () {
  this.timeout(60000);
  const credential = 'GAIA_CODE_GITHUB_SYNC_TEST';
  const original = globalThis.fetch;
  const download = GithubRepositoryReader.prototype.withSyncSource;
  const previous = process.env[credential];
  let fixture: ReturnType<typeof managedSync>;

  async function start(paired = true) {
    process.env[credential] = 'test-only';
    fixture = managedSync({ repository: 'example/calendar', paired, credential, access: 'read' });
    await fixture.start();
  }

  afterEach(() => {
    globalThis.fetch = original;
    GithubRepositoryReader.prototype.withSyncSource = download;
    if (previous === undefined) delete process.env[credential];
    else process.env[credential] = previous;
    fixture?.close();
  });

  function compare(options: Record<string, unknown> = {}) {
    const content = JSON.stringify({ operation: 'fetch', checkGithub: true, ...options });
    return fixture.tool('git_sync', content) as Promise<Record<string, unknown>>;
  }

  function direct(operation: string, options: Record<string, unknown> = {}) {
    const content = JSON.stringify({ source: 'github', operation, ...options });
    return fixture.tool('git_sync', content) as Promise<Record<string, unknown>>;
  }

  function remoteUpdate(rewritten = false) {
    const { upstream, advance } = fixture;
    const directory = upstream('rev-parse', '--show-toplevel');
    upstream('switch', '-q', rewritten ? '--orphan' : '-c', 'remote-only');
    const head = advance('schedule.txt', 'Holiday hours\n');
    upstream('switch', '-q', 'main');
    let downloads = 0;
    // The separate test branch provides actual Git objects absent from the
    // task clone. Only the read-only GitHub transport is substituted.
    GithubRepositoryReader.prototype.withSyncSource = async (expectedHead, use) => {
      assert.equal(expectedHead, head);
      downloads++;
      return use({ directory, pack: async () => assert.fail() });
    };
    globalThis.fetch = async (url, init) => {
      assert.equal(init?.method, 'GET');
      assert.equal(url, 'https://api.github.com/repos/example/calendar/git/ref/heads/main');
      return Response.json({ ref: 'refs/heads/main', object: { type: 'commit', sha: head } });
    };
    return { head, downloads: () => downloads };
  }

  it('installs just the new reachable objects and leaves no persistent dependency on the GitHub source', async () => {
    await start();
    const { row, bare, upstream, advance } = fixture;
    const root = bare('rev-parse', '--absolute-git-dir');
    const packs = join(root, 'objects', 'pack');
    const existing = new Set(readdirSync(packs));
    const { head } = remoteUpdate();
    advance('unrelated.txt', 'Must not enter the task.\n');
    upstream('repack', '-ad');
    const source = upstream('rev-parse', '--show-toplevel');
    let scratch = '';
    GithubRepositoryReader.prototype.withSyncSource = async (expectedHead, use, signal, managed) => {
      assert.equal(managed?.base, row.base);
      return withGithubSyncSource({ expectedHead, managed, branch: 'remote-only',
        repository: 'example/calendar', authorization: 'fixture-only' }, use, signal,
      async (program, args, directory) => {
        scratch = directory;
        return command(program, [...args.slice(0, -2), source, args.at(-1)!], directory);
      });
    };
    const refs = bare('show-ref');
    const result = await direct('fetch');
    assert.equal(result.status, 'preview');
    assert.ok(scratch && !existsSync(scratch));
    assert.equal(bare('show-ref'), refs);
    const indexes = readdirSync(packs).filter(name => !existing.has(name) && name.endsWith('.idx'));
    assert.equal(indexes.length, 1);
    const objects = bare('verify-pack', '-v', join(packs, indexes[0])).split('\n')
      .map(line => line.split(' ')[0]).filter(oid => /^[a-f0-9]{40}$/.test(oid));
    const expected = upstream('rev-list', '--objects', '--no-object-names', head, '^' + row.base);
    assert.deepEqual(new Set(objects), new Set(expected.split(/\r?\n/)));
    assert.ok(!existsSync(join(root, 'objects', 'info', 'alternates')));
    bare('fsck', '--strict', '--no-dangling', head);
  });

  it('rejects a rewritten GitHub history before importing unrelated objects', async () => {
    await start();
    const { bare, row } = fixture;
    remoteUpdate(true);
    const objects = bare('count-objects', '-v');
    assert.equal((await direct('fetch')).status, 'history-diverged');
    assert.equal(bare('count-objects', '-v'), objects);
    assert.equal(bare('rev-parse', row.branch), row.base);
  });

  it('returns current without rebuilding a diff, but still verifies the branch and workspace', async () => {
    await start();
    const { row, repo, bare } = fixture;
    const head = row.base;
    assert.ok(head);
    globalThis.fetch = async () => Response.json({ ref: 'refs/heads/main', object: { type: 'commit', sha: head } });
    GithubRepositoryReader.prototype.withSyncSource = async () => assert.fail('Unexpected GitHub download');
    repo.review = async () => assert.fail('Unexpected diff');
    assert.equal((await direct('pull')).status, 'current');
    assert.equal((await compare()).status, 'current');
    const other = bare('commit-tree', head + '^{tree}', '-p', head, '-m', 'Changed externally');
    bare('update-ref', 'refs/heads/' + row.branch, other, head);
    await assert.rejects(direct('pull'), /Checkout changed/);
  });

  for (const operation of ['pull', 'rebase']) {
    it('uses GitHub for a ' + operation + ' without updating the host checkout', async () => {
      await start();
      const { upstream, row, bare, repo, taskCommit } = fixture;
      const before = row.base;
      if (operation === 'rebase') await taskCommit('own.txt', 'Task edit\n');
      const prior = bare('rev-parse', row.branch);
      const { head, downloads } = remoteUpdate();
      const fetch = await direct('fetch');
      assert.equal(fetch.sourceKind, 'github');
      assert.equal(fetch.source, head);
      if (operation === 'rebase') assert.equal((await direct('pull')).status, 'diverged');
      assert.equal((await direct(operation)).status, 'preview');
      assert.equal(bare('rev-parse', row.branch), prior);
      assert.equal(row.base, before);
      const result = await direct(operation, { apply: true, expectedBase: head });
      assert.equal(result.status, 'applied');
      assert.equal(result.base, head);
      assert.equal(result.head, bare('rev-parse', row.branch));
      assert.equal(result.revision, await repo.tree());
      assert.equal((await repo.file('schedule.txt')).content, 'Holiday hours\n');
      if (operation === 'rebase') {
        assert.equal(bare('rev-parse', row.branch + '^'), head);
        assert.equal((await repo.file('own.txt')).content, 'Task edit\n');
      }
      assert.equal((await direct('pull')).status, 'current');
      assert.equal((await compare()).status, 'source-mismatch');
      assert.equal(downloads(), 1);
      assert.equal(upstream('rev-parse', 'main'), before);
      assert.equal(upstream('status', '--porcelain'), '');
    });
  }

  it('requires an authorized remote and accepts no user-provided ref, URL or credential', async () => {
    await start(false);
    globalThis.fetch = async () => assert.fail('Unexpected network access');
    for (const key of ['url', 'ref', 'branch', 'repository', 'token', 'pack']) {
      await assert.rejects(direct('fetch', { [key]: 'untrusted' }), { status: 400 });
    }
    await assert.rejects(direct('pull', { apply: true }), /Preview GitHub/);
    await assert.rejects(direct('merge'), { status: 400 });
    assert.equal((await direct('fetch')).status, 'denied');
  });

  it('does not apply if the remote moved before or during the final permission check', async () => {
    await start();
    const { row, bare, upstream } = fixture;
    const before = row.base;
    const { head } = remoteUpdate();
    assert.equal((await direct('pull')).status, 'preview');
    assert.equal((await direct('pull', { apply: true, expectedBase: before })).status, 'source-changed');
    let reads = 0;
    globalThis.fetch = async () => Response.json({
      ref: 'refs/heads/main', object: { type: 'commit', sha: ++reads === 1 ? head : 'f'.repeat(40) },
    });
    const changed = await direct('pull', { apply: true, expectedBase: head });
    assert.equal(changed.status, 'source-changed');
    assert.equal(bare('rev-parse', row.branch), before);
    assert.equal(upstream('rev-parse', 'main'), before);
    assert.equal(row.base, before);
  });

  it('distinguishes a current host from a different GitHub head without moving either branch', async () => {
    await start();
    const { row, bare } = fixture;
    const local = row.base;
    let sha = 'b'.repeat(40);
    let reads = 0;
    globalThis.fetch = async (url, init) => {
      assert.equal(url, 'https://api.github.com/repos/example/calendar/git/ref/heads/main');
      assert.equal(init?.method, 'GET');
      reads++;
      return Response.json({ ref: 'refs/heads/main', object: { type: 'commit', sha } });
    };
    const offline = await compare({ checkGithub: false });
    assert.equal(offline.sourceKind, 'server-branch');
    assert.equal(offline.sourceBranch, 'main');
    assert.equal(offline.githubChecked, false);
    assert.equal(reads, 0);
    const result = await compare();
    assert.equal(result.status, 'source-mismatch');
    assert.equal(result.ready, false);
    assert.equal(result.githubChecked, true);
    assert.equal(result.githubHead, sha);
    assert.equal(result.source, local);
    assert.equal(result.matchesGithub, false);
    assert.equal(bare('rev-parse', row.branch), local);
    assert.equal(row.base, local);
    sha = local!;
    const match = await compare();
    assert.equal(match.status, 'current');
    assert.equal(match.matchesGithub, true);
    assert.equal(reads, 2);
  });

  it('requires the GitHub grant to allow paired access', async () => {
    await start(false);
    globalThis.fetch = async () => assert.fail('Unexpected network access');
    const result = await compare();
    assert.equal(result.status, 'denied');
    assert.equal(result.githubChecked, false);
    assert.equal(result.githubHead, undefined);
    assert.equal(result.ready, false);
  });

  it('reports a missing chat commit grant and preserves the uncommitted checkout', async () => {
    await start();
    const { row, repo, bare, access, tool } = fixture;
    await repo.edit('new.txt', 'uncommitted\n', 'new');
    const result = await tool('repository_commit', 'Save work') as Record<string, unknown>;
    assert.equal(result.status, 'denied');
    assert.equal(result.pending, false);
    assert.equal(result.goal, 'commit');
    assert.equal(Object.hasOwn(access, 'publication'), false);
    assert.equal(bare('rev-parse', row.branch), row.base);
    assert.equal((await repo.file('new.txt')).content, 'uncommitted\n');
  });

  it('discards the comparison if pairing is revoked during the read', async () => {
    await start();
    const { access, row } = fixture;
    globalThis.fetch = async () => {
      access.paired = false;
      return Response.json({ ref: 'refs/heads/main', object: { type: 'commit', sha: row.base } });
    };
    await assert.rejects(compare(), /paired/);
  });

  it('rejects mutations and invalid remote references', async () => {
    await start();
    globalThis.fetch = async () => assert.fail('Unexpected network access');
    await assert.rejects(compare({ apply: true }), /preview only/);
    await assert.rejects(compare({ operation: 'pull' }), /preview only/);
    const object = { type: 'commit', sha: fixture.row.base };
    globalThis.fetch = async () => Response.json({ ref: 'refs/tags/main', object });
    await assert.rejects(compare(), /Remote changed/);
    globalThis.fetch = async () => Response.json({ ref: 'refs/heads/main', object: { ...object, sha: 'bad' } });
    await assert.rejects(compare(), /Invalid GitHub commit/);
  });
});
