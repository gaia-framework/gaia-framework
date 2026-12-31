import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ManagedRepositories, importPolicy } from '../../../../src/infrastructure/code/workspace/ManagedRepositories.js';
import { GithubImport } from '../../../../src/modules/code/infrastructure/repository/GithubImport.js';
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
});
