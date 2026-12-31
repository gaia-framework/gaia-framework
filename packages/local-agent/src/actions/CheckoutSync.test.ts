import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { Checkout, type Scope } from '../code/Checkout.js';
import { git } from '../code/Grant.js';
import type { syncCheckout } from '../code/CheckoutSync.js';

type Reply = Awaited<ReturnType<typeof syncCheckout>>;
type Request = Parameters<typeof syncCheckout>[1];

async function commit(repo: string, path: string, value: string) {
  await writeFile(join(repo, path), value);
  await git(repo, ['add', '--', path]);
  await git(repo, ['commit', '-m', 'Update ' + path]);
  return (await git(repo, ['rev-parse', 'HEAD'])).trim();
}

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'gaia-sync-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));
  const repository = join(root, 'source');
  const worktrees = join(root, 'worktrees');
  await mkdir(repository);
  await mkdir(worktrees);
  await git(repository, ['init', '-b', 'main']);
  const base = await commit(repository, 'day.txt', 'Monday\n');
  const task: Scope = { id: randomUUID(), owner: 'owner', branch: 'main', expectedBase: base };
  const grant = { repository, worktrees, branch: 'main', revision: '1', keyFile: 'unused' };
  const checkout = new Checkout(grant, task, async () => {});
  await checkout.dispatch('clone', []);
  const folder = checkout.root;
  const advance = async (name: string, value: string) => {
    task.commitSha = await commit(folder, name, value);
  };
  const review = async () => {
    task.review = String(await checkout.dispatch('tree', []));
  };
  const sync = async (request: Request) => await checkout.dispatch('sync', [request]) as Reply;
  return { root, repository, folder, base, advance, review, sync, task, grant };
}

test('local fetch reads the approved branch and pull requires an exact source and clean index', async t => {
  const f = await fixture(t);
  await f.review();
  assert.equal((await f.sync({ operation: 'fetch' })).status, 'current');
  const source = await commit(f.repository, 'new.txt', 'Added upstream\n');
  const result = await f.sync({ operation: 'fetch' });
  assert.equal(result.source, source);
  assert.equal(result.head, f.base);
  assert.equal((await f.sync({ operation: 'pull' })).status, 'preview');
  await assert.rejects(f.sync({ operation: 'pull', apply: true, expectedBase: f.base }));
  await writeFile(join(f.folder, 'new.txt'), 'Local edit\n');
  await assert.rejects(f.sync({ operation: 'pull', apply: true, expectedBase: source }));
  assert.equal(await readFile(join(f.folder, 'new.txt'), 'utf8'), 'Local edit\n');
  await rm(join(f.folder, 'new.txt'));
  const applied = await f.sync({ operation: 'pull', apply: true, expectedBase: source });
  assert.equal(applied.status, 'applied');
  assert.equal(applied.base, source);
  assert.equal(applied.head, source);
  assert.equal(await readFile(join(f.folder, 'new.txt'), 'utf8'), 'Added upstream\n');
  assert.equal((await git(f.repository, ['rev-parse', 'HEAD'])).trim(), source);
});

for (const operation of ['merge', 'rebase'] as const) {
  test('isolated ' + operation + ' previews conflicting paths and applies only an explicit side', async t => {
    const f = await fixture(t);
    await f.advance('day.txt', 'Saturday\n');
    await f.advance('task.txt', 'Local change\n');
    await f.review();
    const source = await commit(f.repository, 'day.txt', 'Tuesday\n');
    assert.equal((await f.sync({ operation: 'pull' })).status, 'diverged');
    const preview = await f.sync({ operation });
    assert.equal(preview.status, 'conflict');
    assert.deepEqual(preview.conflicts, ['day.txt']);
    assert.equal(await git(f.folder, ['status', '--porcelain']), '');
    const request = { operation, apply: true, expectedBase: source };
    await assert.rejects(f.sync({ ...request, resolutions: [{ path: '../x', take: 'task' }] }));
    assert.equal((await f.sync(request)).status, 'conflict');
    const take = operation === 'merge' ? 'task' : 'base';
    const applied = await f.sync({ ...request, resolutions: [{ path: 'day.txt', take }] });
    assert.equal(applied.status, 'applied');
    assert.equal(applied.base, source);
    assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), applied.head);
    assert.equal((await git(f.folder, ['rev-parse', 'HEAD^{tree}'])).trim(), applied.revision);
    assert.equal(await readFile(join(f.folder, 'day.txt'), 'utf8'), take === 'task' ? 'Saturday\n' : 'Tuesday\n');
    assert.equal(await readFile(join(f.folder, 'task.txt'), 'utf8'), 'Local change\n');
    assert.equal(await readFile(join(f.repository, 'day.txt'), 'utf8'), 'Tuesday\n');
    assert.equal((await git(f.repository, ['rev-parse', 'HEAD'])).trim(), source);
    assert.equal(await git(f.folder, ['status', '--porcelain']), '');
    const parents = (await git(f.folder, ['log', '-1', '--format=%P'])).trim().split(' ');
    assert.equal(parents.length, operation === 'merge' ? 2 : 1);
  });
}

test('read-only tasks, staged work, protected paths and external merge drivers block sync', async t => {
  const f = await fixture(t);
  await f.review();
  const source = await commit(f.repository, 'incoming.txt', 'from source\n');
  const request: Request = { operation: 'merge', apply: true, expectedBase: source };
  f.task.accessMode = 'read';
  await assert.rejects(f.sync(request));
  f.task.accessMode = 'workspace';
  await writeFile(join(f.folder, 'day.txt'), 'Staged only\n');
  await git(f.folder, ['add', 'day.txt']);
  await writeFile(join(f.folder, 'day.txt'), 'Monday\n');
  await assert.rejects(f.sync(request));
  assert.equal(await git(f.folder, ['show', ':day.txt']), 'Staged only\n');
  await git(f.folder, ['restore', '--staged', 'day.txt']);
  await git(f.repository, ['config', 'merge.external.driver', 'false']);
  await assert.rejects(f.sync(request));
  await git(f.repository, ['config', '--unset', 'merge.external.driver']);
  const newer = await commit(f.repository, '.env', 'sample\n');
  await assert.rejects(f.sync({ ...request, expectedBase: newer }));
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.base);
});

test('a clean rebase keeps separate task commits without touching the approved checkout', async t => {
  const f = await fixture(t);
  await f.advance('one.txt', 'one\n');
  await f.advance('two.txt', 'two\n');
  await f.review();
  const source = await commit(f.repository, 'upstream.txt', 'upstream\n');
  const request: Request = { operation: 'rebase', expectedBase: source };
  const preview = await f.sync(request);
  assert.equal(preview.status, 'preview');
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.task.commitSha);
  const result = await f.sync({ ...request, apply: true });
  assert.equal(result.status, 'applied');
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD~2'])).trim(), source);
  assert.equal(await readFile(join(f.folder, 'upstream.txt'), 'utf8'), 'upstream\n');
  assert.equal(await readFile(join(f.folder, 'one.txt'), 'utf8'), 'one\n');
  assert.equal(await readFile(join(f.folder, 'two.txt'), 'utf8'), 'two\n');
  assert.equal(await git(f.repository, ['status', '--porcelain']), '');
});

test('revocation between writing files and updating refs restores the original task tree', async t => {
  const f = await fixture(t);
  await f.review();
  const source = await commit(f.repository, 'day.txt', 'Tuesday\n');
  let validations = 0;
  const checkout = new Checkout(f.grant, f.task, async () => {
    if (++validations === 2) throw new Error('Revoked');
  });
  await assert.rejects(checkout.dispatch('sync', [{ operation: 'pull', apply: true, expectedBase: source }]), /Revoked/);
  assert.equal(await readFile(join(f.folder, 'day.txt'), 'utf8'), 'Monday\n');
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.base);
  assert.equal(await git(f.folder, ['status', '--porcelain']), '');
});
