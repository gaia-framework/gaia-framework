import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { applyGrantChanges, configureCode, git, settings } from '../code/Grant.js';
import { Checkout } from '../code/Checkout.js';
import { FolderConnection, trustedEndpoint } from '../code/FolderConnection.js';
import { configureCodeFolder } from '../code/folders/CodeFolder.js';

test('using a different starting branch requires agent consent and never switches the original checkout', async t => {
  const { path, options } = await setup(t);
  const repository = await repo(options.folder, 'calendar');
  await git(repository, ['branch', 'develop']);
  await git(repository, ['tag', '--no-sign', 'preview']);
  await configureCode(path, 'calendar', { repository, worktrees: options.worktrees, branch: 'main' });
  const grant = (await settings(path)).grants.calendar;
  const task = { id: 'calendar', owner: 'qa', branch: 'main' };
  const ensure = async () => {};
  await assert.rejects(new Checkout(grant, task, ensure).dispatch('branches', []));
  const choice = { ...task, baseBranch: 'develop', branch: 'develop' };
  assert.throws(() => new Checkout(grant, choice, ensure));
  assert.deepEqual(await new Checkout(grant, task, ensure, true).dispatch('branches', []),
    { branches: ['develop'], truncated: false });
  await new Checkout(grant, choice, ensure, true).dispatch('inspect', []);
  await assert.rejects(new Checkout(grant, { ...task, baseBranch: 'preview', branch: 'preview' },
    ensure, true).dispatch('inspect', []));
  assert.equal((await git(repository, ['symbolic-ref', 'HEAD'])).trim(), 'refs/heads/main');
  assert.equal(grant.branch, 'main');
});

async function setup(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'gaia-folder-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const folder = join(root, 'Sources with spaces');
  const worktrees = join(root, 'Worktrees');
  const path = join(root, 'grants.json');
  await mkdir(folder);
  await mkdir(worktrees);
  return { root, path, options: { folder, worktrees } };
}

async function repo(parent: string, name: string, branch = 'main') {
  const dir = join(parent, name);
  await mkdir(dir, { recursive: true });
  await git(dir, ['init', '--template=', '-q', '-b', branch]);
  await git(dir, ['commit', '-q', '--allow-empty', '-m', 'initial']);
  return dir;
}

test('a verified single origin cannot silently change destinations or replace folder access', async t => {
  const { path, options } = await setup(t);
  const repository = await repo(options.folder, 'calendar');
  const roots = [repository, options.worktrees];
  const input = { repository, worktrees: options.worktrees, branch: 'main',
    check: 'node --test', image: 'node@sha256:' + 'b'.repeat(64), githubRepository: 'acme/calendar' };
  await configureCode(path, 'calendar', input);
  const consent = {};
  const connection = new FolderConnection(consent);
  await assert.rejects(connection.offer(path, roots, false));
  const offered = await connection.offer(path, roots, true);
  assert.equal(offered?.payload.repositories[0].githubRepository, input.githubRepository);
  assert.ok(!JSON.stringify(offered).includes(repository));
  assert.ok(connection.accept('11'.repeat(32)));
  const grant = (await settings(path)).grants.calendar;
  const key = connection.signingKey('calendar', grant);
  const retry = new FolderConnection(consent);
  assert.deepEqual(await retry.offer(path, roots, true), offered);
  assert.throws(() => retry.signingKey('calendar', grant));
  assert.throws(() => connection.signingKey('calendar', { ...grant, githubRepository: 'acme/other' }));
  await configureCode(path, 'calendar');
  assert.deepEqual((await connection.offer(path, roots, true))?.payload.repositories, []);
  assert.deepEqual(key, Buffer.alloc(32));
  await configureCode(path, 'calendar', { ...input, githubRepository: 'acme/other' });
  await assert.rejects(connection.offer(path, roots, true));
  await assert.rejects(new FolderConnection(consent).offer(path, roots, true));
});

test('registration accepts secure endpoints or loopback only', () => {
  for (const endpoint of ['https://server', 'wss://server', 'http://localhost', 'ws://[::1]', 'ws://127.0.0.1']) {
    assert.equal(trustedEndpoint(endpoint), true);
  }
  for (const endpoint of ['ws://localhost.example', 'http://server', 'file:///tmp']) {
    assert.equal(trustedEndpoint(endpoint), false);
  }
});

test('registration only announces reviewed roots and invalidates keys on revocation', async t => {
  const { path, options } = await setup(t);
  const project = await repo(options.folder, 'calendar');
  const roots = [project, options.worktrees];
  const preview = await configureCodeFolder(path, options);
  await configureCodeFolder(path, { ...options, apply: true, expectedPreview: preview.previewHash });
  const [[handle, grant]] = Object.entries((await settings(path)).grants);
  const connection = new FolderConnection();
  const key = 'ab'.repeat(32);
  assert.equal(connection.accept(key), false);
  await assert.rejects(connection.offer(path, ['*'], true));
  await assert.rejects(connection.offer(path, [options.folder, options.worktrees], true));
  const offer = await connection.offer(path, roots, true);
  assert.equal(offer?.payload.repositories[0].name, 'calendar');
  assert.deepEqual(Object.keys(offer!.payload.repositories[0]).sort(),
    ['branch', 'handle', 'hasCheck', 'name', 'pathHash', 'revision']);
  assert.equal(connection.accept('bad'), false);
  assert.throws(() => connection.signingKey(handle, grant));
  assert.equal(connection.accept(key), true);
  const active = connection.signingKey(handle, grant);
  assert.equal(active.toString('hex'), key);
  assert.throws(() => connection.signingKey(handle, { ...grant, revision: 'replaced' }));
  assert.equal(await connection.offer(path, roots, true), undefined);
  const revoke = { folder: options.folder, revoke: true };
  const removal = await configureCodeFolder(path, revoke);
  await configureCodeFolder(path, { ...revoke, apply: true, expectedPreview: removal.previewHash });
  assert.deepEqual((await connection.offer(path, roots, true))?.payload.repositories, []);
  assert.deepEqual(active, Buffer.alloc(32));
  assert.throws(() => connection.signingKey(handle, grant));
  connection.clear();
  assert.equal(connection.accept(key), false);
});

test('folder preview is read-only and ignores dependencies, hidden, ignored, linked and nested repositories', async (t) => {
  const { root, path, options } = await setup(t);
  const first = await repo(options.folder, 'A/team app', 'feature/layout');
  await repo(options.folder, 'B/team app');
  await repo(first, 'nested');
  await writeFile(join(options.folder, '.gitignore'), 'generated/\n*.tmp\n');
  await writeFile(join(options.folder, 'A', '.gitignore'), 'ignored\n');
  for (const name of ['.private', 'node_modules', 'generated', 'A/ignored', 'B/data.tmp']) {
    await mkdir(join(options.folder, name, '.git'), { recursive: true });
  }
  const outside = await repo(root, 'outside');
  const linked = join(options.folder, 'linked');
  await symlink(outside, linked, 'junction');
  const marker = join(options.folder, 'other');
  await mkdir(marker);
  await symlink(join(outside, '.git'), join(marker, '.git'), 'junction');
  const bare = join(options.folder, 'archive.git');
  await mkdir(join(bare, 'objects', 'nested', '.git'), { recursive: true });
  await writeFile(join(bare, 'HEAD'), 'ref: refs/heads/main\n');
  await assert.rejects(configureCodeFolder(path, { ...options, folder: linked }));
  const preview = await configureCodeFolder(path, options);
  assert.equal(preview.applied, false);
  assert.deepEqual(preview.repositories.map((row) => row.label), ['A/team app', 'B/team app']);
  assert.equal(preview.repositories[0].branch, 'feature/layout');
  assert.equal(preview.repositories[0].repository, first);
  assert.notEqual(preview.repositories[0].handle, preview.repositories[1].handle);
  assert.ok(preview.repositories.every((row) => row.status === 'available'));
  assert.deepEqual(preview, await configureCodeFolder(path, options));
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  assert.ok((await readdir(root)).every((entry) => !entry.endsWith('.key')));
});

test('snapshot consent binds names, selected branches and check policy, then rescans only add new grants', async (t) => {
  const { path, options } = await setup(t);
  const one = await repo(options.folder, 'calendar');
  const preview = await configureCodeFolder(path, options);
  const apply = { ...options, apply: true, expectedPreview: preview.previewHash };
  const check = { check: 'npm test', image: 'node@sha256:' + 'b'.repeat(64) };
  await assert.rejects(configureCodeFolder(path, { ...apply, ...check }), /selection changed/);
  await git(one, ['checkout', '-qb', 'develop']);
  await assert.rejects(configureCodeFolder(path, apply), /selection changed/);
  await git(one, ['checkout', '-q', 'main']);
  await repo(options.folder, 'mail');
  await assert.rejects(configureCodeFolder(path, apply), /selection changed/);
  await assert.rejects(readFile(path), { code: 'ENOENT' });

  const trusted = { ...options, ...check };
  const reviewed = await configureCodeFolder(path, trusted);
  const result = await configureCodeFolder(path, { ...trusted, apply: true, expectedPreview: reviewed.previewHash });
  assert.equal(result.repositories.length, 2);
  const saved = (await settings(path)).grants;
  for (const row of result.repositories) {
    assert.equal(row.status, 'granted');
    assert.equal(row.owned, true);
    const grant = saved[row.handle];
    assert.equal(row.revision, grant.revision);
    assert.equal(grant.folder, options.folder);
    assert.equal(grant.worktrees, options.worktrees);
    assert.equal(grant.check, check.check);
    assert.equal(grant.image, check.image);
    assert.equal(grant.githubRepository, undefined);
    assert.equal(grant.debug, undefined);
    assert.equal((await readFile(grant.keyFile)).length, 32);
    assert.ok(!JSON.stringify(result).includes(grant.keyFile));
  }
  await repo(options.folder, 'notes');
  await git(one, ['checkout', '-q', 'develop']);
  const rescan = await configureCodeFolder(path, { ...options, apply: true });
  assert.deepEqual(rescan.repositories.map((row) => row.status), ['existing', 'existing', 'granted']);
  assert.equal(rescan.repositories[0].branch, 'main');
  assert.equal(rescan.repositories[0].checkedOutBranch, 'develop');
  const next = (await settings(path)).grants;
  for (const [handle, grant] of Object.entries(saved)) assert.deepEqual(next[handle], grant);
  assert.equal(next[rescan.repositories[2].handle].check, undefined);
});

test('revocation uses recorded ownership, even after removal, and preserves individual and other folder grants', async (t) => {
  const { root, path, options } = await setup(t);
  const individual = await repo(options.folder, 'individual');
  await configureCode(path, 'manual', { repository: individual, worktrees: options.worktrees, branch: 'main' });
  const other = { ...options, folder: join(root, 'Other'), apply: true };
  await repo(other.folder, 'example');
  await configureCodeFolder(path, other);
  const original = await settings(path);
  await repo(options.folder, 'bulk');
  const result = await configureCodeFolder(path, { ...options, apply: true });
  assert.deepEqual(result.repositories.map((row) => row.owned), [true, false]);
  await rename(options.folder, join(root, 'moved'));
  const revoke = { folder: options.folder, revoke: true };
  const preview = await configureCodeFolder(path, revoke);
  assert.equal(preview.repositories.length, 1);
  assert.equal(preview.repositories[0].status, 'existing');
  const removed = await configureCodeFolder(path, { ...revoke, apply: true, expectedPreview: preview.previewHash });
  assert.equal(removed.repositories[0].status, 'revoked');
  assert.deepEqual(await settings(path), original);
  assert.deepEqual((await configureCodeFolder(path, revoke)).repositories, []);
});

test('unsafe repositories and conflicting handles fail closed without changing grant policy', async (t) => {
  const { path, options } = await setup(t);
  const one = await repo(options.folder, 'repo');
  await assert.rejects(configureCodeFolder(path, { ...options, check: 'test' }));
  await assert.rejects(configureCodeFolder(path, { ...options, check: 'test', image: 'node:latest' }));
  await assert.rejects(configureCodeFolder(path, { folder: options.folder, apply: true }));
  const preview = await configureCodeFolder(path, options);
  const other = await repo(options.folder, 'other');
  await configureCode(path, preview.repositories[0].handle, { repository: other, branch: 'main', worktrees: options.worktrees });
  const original = await settings(path);
  await git(other, ['checkout', '--detach', '-q']);
  const unsafe = await repo(options.folder, 'unsafe');
  await git(unsafe, ['config', 'filter.sample.clean', 'test']);
  const result = await configureCodeFolder(path, { ...options, apply: true });
  assert.equal(result.repositories.length, 3);
  assert.ok(result.repositories.every((row) => row.status === 'skipped'));
  assert.deepEqual(await settings(path), original);
  const overlap = await configureCodeFolder(path, { ...options, worktrees: one });
  assert.ok(!overlap.repositories.some((row) => row.repository === one));
});

test('a failed batch cannot leave new keys or overwrite a concurrent edit', async (t) => {
  const { path, options, root } = await setup(t);
  const repository = await repo(options.folder, 'app');
  const input = { repository, branch: 'main', worktrees: options.worktrees };
  const initial = await readdir(root);
  const before = { grants: {} };
  await assert.rejects(applyGrantChanges(path, before, [
    { handle: 'first', input },
    { handle: 'second', input: { ...input, branch: 'missing' } },
  ]));
  assert.deepEqual(await readdir(root), initial);
  await configureCode(path, 'manual', input);
  await assert.rejects(applyGrantChanges(path, before, [{ handle: 'second', input }]));
  assert.deepEqual(Object.keys((await settings(path)).grants), ['manual']);
});

test('oversized scans fail before issuing any grants', async (t) => {
  const { path, options } = await setup(t);
  for (let index = 0; index < 129; index++) {
    await mkdir(join(options.folder, 'repo-' + index, '.git'), { recursive: true });
  }
  await assert.rejects(configureCodeFolder(path, { ...options, apply: true }), /more specific parent/);
  await assert.rejects(readFile(path), { code: 'ENOENT' });
});
