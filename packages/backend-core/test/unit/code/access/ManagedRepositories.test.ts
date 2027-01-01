import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ManagedRepositories, importPolicy } from '../../../../src/infrastructure/code/workspace/ManagedRepositories.js';
import { GithubImport } from '../../../../src/modules/code/infrastructure/repository/GithubImport.js';
import { command } from '../../../../src/modules/code/infrastructure/repository/RepositoryCommand.js';
import type { Config } from '../../../../src/modules/code/domain/Session.js';

const policy = { owner: 'alice', githubOwners: ['example'], repositoryGroup: 'calendar', limit: 1 };
const item = { repository: 'example/one', repositoryId: '12', private: true, branch: 'main' };
const add = { action: 'import', repository: item.repository, repositoryId: item.repositoryId };
const verify = async () => {};
const idle = () => false;
const importer = {
  async list() { return { connected: false, available: [], hasMore: false }; },
  async download(_dir: string, path: string) {
    mkdirSync(path);
    return { ...item, revision: 'a'.repeat(40) };
  },
};

describe('Managed Docker repository imports', () => {
  let config: Config;
  let db: DatabaseSync;
  let store: ManagedRepositories;
  beforeEach(() => {
    config = { directory: mkdtempSync(join(tmpdir(), 'gaia-import-')), image: 'test', model: 'test',
      targets: [], managedRepositories: [policy] };
    db = new DatabaseSync(':memory:');
    store = new ManagedRepositories(db);
  });
  afterEach(() => {
    db.close();
    rmSync(config.directory, { recursive: true, force: true });
  });

  it('requires one explicit policy, validates the scope and rejects client-controlled flags', async () => {
    assert.equal(importPolicy(config, 'bob'), undefined);
    assert.equal(importPolicy(config, 'alice'), policy);
    assert.equal(importPolicy({ ...config, managedRepositories: [policy, policy] }, 'alice'), undefined);
    assert.equal(importPolicy({ ...config, managedRepositories: [{ ...policy, limit: 500 }] }, 'alice'), undefined);
    await assert.rejects(store.update(config, policy, { ...add, source: '/other' }, importer, verify, idle), { status: 422 });
    await assert.rejects(store.update(config, policy, { ...add, repository: 'another/one' }, importer, verify, idle), { status: 403 });
    await assert.rejects(store.list(policy, { page: '-1' }, importer), { status: 422 });
    assert.deepEqual(store.targets(config), []);
  });

  it('persists per-user snapshots, rejects stale or busy mutations and revokes targets even offline', async () => {
    await store.update(config, policy, add, importer, verify, idle);
    const grant = new ManagedRepositories(db).targets(config)[0];
    assert.deepEqual(grant.users, ['alice']);
    assert.equal(grant.github?.access, 'read');
    assert.equal(grant.allowFullAccess, false);
    assert.deepEqual(store.targets({ ...config, managedRepositories: [] }), []);
    assert.deepEqual(store.targets({ ...config, managedRepositories: [{ ...policy, githubOwners: [] }] }), []);
    const result = await store.list(policy, {}, importer);
    assert.equal(result.connected, false);
    assert.equal(result.imported[0].targetId, grant.id);
    assert(!JSON.stringify(result).includes('snapshot'));
    const refresh = { action: 'refresh', targetId: grant.id, revision: result.imported[0].revision };
    const remove = { ...refresh, action: 'remove' };
    await assert.rejects(store.update(config, policy, add, importer, verify, idle), { status: 409 });
    await assert.rejects(store.update(config, { ...policy, owner: 'bob' }, remove, importer, verify, idle), { status: 409 });
    await assert.rejects(store.update(config, policy, remove, importer, verify, () => true), { status: 409 });
    await assert.rejects(store.update(config, policy, { ...refresh, revision: 'old' }, importer, verify, idle), { status: 409 });
    await assert.rejects(store.update(config, policy, refresh, importer, async () => { throw new Error('revoked'); }, idle));
    assert(existsSync(grant.source!));
    await store.update(config, policy, refresh, importer, verify, idle);
    assert(!existsSync(grant.source!));
    const newer = store.targets(config)[0];
    assert.equal(newer.id, grant.id);
    assert.notEqual(newer.source, grant.source);
    await store.update(config, policy, remove, importer, verify, idle);
    assert(!existsSync(newer.source!));
    assert.equal(store.targets(config).length, 0);
    await store.update(config, policy, add, importer, verify, idle);
    assert.notEqual(store.targets(config)[0].id, grant.id);
  });

  it('lists only authorized installation entries, filters before paging and keeps credentials private', async () => {
    const original = globalThis.fetch;
    try {
      const github = new GithubImport({ resolve: async request => {
        assert.equal(request.operation, 'list');
        return { token: 'fixture-secret', strategy: 'github_app_user', installationId: '23' };
      } }, 'alice');
      globalThis.fetch = async url => {
        assert.equal(String(url), 'https://api.github.com/user/installations/23/repositories?per_page=100&page=1');
        return Response.json({ repositories: Array.from({ length: 28 }, (_, i) => ({
          id: i + 1, full_name: 'example/demo-' + i, private: true, default_branch: 'main', archived: i === 0,
        })) });
      };
      const include = (entry: typeof item) => entry.repositoryId !== '2';
      const first = await github.list('demo', 1, include);
      assert.equal(first.available.length, 25);
      assert.equal(first.hasMore, true);
      assert(!JSON.stringify(first).includes('fixture-secret'));
      const next = await github.list('demo', 2, include);
      assert.equal(next.available.length, 1);
      assert.equal(next.hasMore, false);
      assert.equal(next.available[0].repository, 'example/demo-27');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('rejects clone URLs and mismatched GitHub identities before cloning', async () => {
    const original = globalThis.fetch;
    try {
      const github = new GithubImport({ resolve: async () => ({ token: 'fixture', strategy: 'oauth' }) }, 'alice');
      await assert.rejects(github.download(config.directory, 'unused', 'https://example.org/repo', '12'), { status: 422 });
      globalThis.fetch = async () => Response.json({ id: 99, full_name: item.repository,
        default_branch: 'main', private: true, size: 2 });
      await assert.rejects(github.download(config.directory, 'unused', item.repository, '12'), { status: 409 });
    } finally {
      globalThis.fetch = original;
    }
  });

  it('imports large sources and refreshes via a private, self-contained snapshot', async function () {
    this.timeout(30000);
    const original = globalThis.fetch;
    const remote = join(config.directory, 'remote');
    const git = async (dir: string, ...args: string[]) => (await command('git', args, dir)).toString().trim();
    const destinations: string[] = [];
    const token = 'fixture-secret';
    const localClone: typeof command = async (program, args, cwd, input, signal, index, options) => {
      assert.ok(options?.githubAuth);
      assert.equal(args.at(-2), 'https://github.com/' + item.repository + '.git');
      assert.equal(args.includes('--reference-if-able'), destinations.length > 0);
      if (destinations.length) {
        assert.equal(args[args.indexOf('--reference-if-able') + 1], destinations[0]);
        assert.ok(args.includes('--dissociate'));
      }
      const dest = args.at(-1)!;
      destinations.push(dest);
      return command(program, [...args.slice(0, -3), '--no-local', '--', remote, dest], cwd, input, signal, index);
    };
    const github = new GithubImport({ resolve: async () => ({ token, strategy: 'oauth' }) }, 'alice');
    const service = {
      ...importer,
      download: (dir: string, dest: string, name: string, id: string, previous?: string) =>
        github.download(dir, dest, name, id, previous, localClone),
    };
    try {
      const metadata = { id: 12, full_name: item.repository, default_branch: 'main', private: true };
      globalThis.fetch = async () => Response.json({ ...metadata, size: 24 * 1024 * 1024 });
      await git(config.directory, 'init', '-q', '-b', 'main', 'remote');
      writeFileSync(join(remote, 'data'), 'original');
      await git(remote, 'add', 'data');
      await git(remote, 'commit', '-qm', 'initial');
      await store.update(config, policy, add, service, verify, idle);
      const [{ targetId, revision }] = (await store.list(policy, {}, service)).imported;
      await git(remote, 'branch', 'develop');
      writeFileSync(join(remote, 'data'), 'updated');
      await git(remote, 'commit', '-qam', 'updated');
      globalThis.fetch = async () => Response.json(metadata);
      await store.update(config, policy, { action: 'refresh', targetId, revision }, service, verify, idle);
      const [old, current] = destinations;
      assert.ok(!existsSync(old));
      assert.ok(!existsSync(join(current, 'objects', 'info', 'alternates')));
      assert.ok(!readFileSync(join(current, 'config'), 'utf8').includes(token));
      assert.equal(await git(current, 'show', 'main:data'), 'updated');
      assert.equal(await git(current, 'show', 'develop:data'), 'original');
      await git(current, 'fsck', '--strict');
    } finally {
      globalThis.fetch = original;
    }
  });
});
