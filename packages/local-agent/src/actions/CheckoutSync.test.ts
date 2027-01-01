import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { Checkout, type Scope } from '../code/Checkout.js';
import { commandTempEnv, configureCode, git, settings } from '../code/Grant.js';
import { GithubPacks } from '../code/GithubPacks.js';
import { codeActions } from '../code/Action.js';
import type { syncCheckout } from '../code/CheckoutSync.js';

type Reply = Awaited<ReturnType<typeof syncCheckout>>;
type Request = Parameters<typeof syncCheckout>[1];

async function commit(repo: string, path: string, value: string) {
  await writeFile(join(repo, path), value);
  await git(repo, ['add', '--', path]);
  await git(repo, ['commit', '-m', 'Update ' + path]);
  return (await git(repo, ['rev-parse', 'HEAD'])).trim();
}

async function fixture(t: TestContext, initial = 'Monday\n') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'gaia-sync-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));
  const repository = join(root, 'source');
  const worktrees = join(root, 'worktrees');
  await mkdir(repository);
  await mkdir(worktrees);
  await git(repository, ['init', '-b', 'main']);
  const base = await commit(repository, 'day.txt', initial);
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

async function githubFixture(t: TestContext, large = false) {
  const f = await fixture(t);
  const remote = join(f.root, 'remote');
  await git(f.root, ['clone', '--no-local', '--', f.repository, remote]);
  const contents = large ? randomBytes(5 * 1024 * 1024).toString('base64') : 'new\n';
  const source = await commit(remote, 'from-github.txt', contents);
  const stem = join(f.root, 'upstream');
  const hash = await git(remote, ['pack-objects', '--revs', stem], undefined, source + '\n^' + f.base + '\n');
  const bytes = await readFile(stem + '-' + hash.trim() + '.pack');
  const tip = { repository: 'example/calendar', branch: 'main', source };
  const grant = { ...f.grant, githubRepository: tip.repository };
  const checkout = new Checkout(grant, f.task, async () => {});
  await f.review();
  const request = { ...tip, operation: 'pull', apply: true, expectedBase: source };
  const pack = { ...tip, transfer: randomUUID(), index: 0, count: 1, data: bytes.subarray(0, 9 * 1024).toString('base64') };
  return { ...f, remote, bytes, tip, grant, checkout, request, pack };
}

async function signedGithub(t: TestContext, large = false) {
  const f = await githubFixture(t, large);
  const config = join(f.root, 'grants.json');
  const revision = await configureCode(config, 'calendar', {
    repository: f.repository, worktrees: f.grant.worktrees, branch: 'main',
    githubRepository: f.tip.repository, check: 'true', image: 'node@sha256:' + 'b'.repeat(64),
  });
  const key = await readFile((await settings(config)).grants.calendar.keyFile);
  const core = codeActions(config, { read: true, write: true, shell: false });
  async function send(op: string, data: object, task = f.task) {
    const body = JSON.stringify({ handle: 'calendar', revision, task, op, args: [data],
      nonce: randomUUID(), expires: Date.now() + 60000 });
    const mac = createHmac('sha256', key).update(body).digest('hex');
    let reply: { accepted: boolean; result?: unknown } = { accepted: false };
    const message = { id: randomUUID(), action: 'local_agent_code_workspace', payload: { body, mac } };
    assert.ok(Buffer.byteLength(JSON.stringify(message)) <= 16 * 1024);
    await core.handleMessage(message, {
      env: { rootDir: f.root, allowedRoots: [f.repository, f.grant.worktrees] },
      sendResp(response) { reply = response.payload as typeof reply; },
    });
    return reply;
  }
  return { f, send, journal: config + '.calendar.recent' };
}

test('a signed GitHub packet waits for nonce capacity without evicting live requests', async t => {
  const { f, send, journal } = await signedGithub(t);
  const packet = (index: number, data: Buffer) => send('syncGithubPack', {
    ...f.pack, index, count: 3, data: data.toString('base64'),
  });
  assert.equal((await packet(0, f.bytes.subarray(0, 16))).accepted, true);
  const readJournal = async (): Promise<[string, number][]> => JSON.parse(await readFile(journal, 'utf8'));
  const [first] = await readJournal();
  const expires = Date.now() + 700;
  const burst = Array.from({ length: 4094 }, () => [randomUUID(), expires]);
  await writeFile(journal, JSON.stringify([first, ...burst]));
  const reply = await packet(1, f.bytes.subarray(16, 32));
  assert.deepEqual(reply.result, { received: 2, complete: false });
  assert.ok(Date.now() > expires);
  assert.equal((await readJournal()).length, 4096);
  assert.deepEqual((await packet(2, f.bytes.subarray(32))).result, { received: 3, complete: true });
  const remaining = await readJournal();
  assert.equal(remaining.length, 3);
  assert.deepEqual(remaining[0], first);
});

test('signed GitHub pull streams over 4 MiB in ordered chunks and advances only the task checkout', async t => {
  const { f, send } = await signedGithub(t, true);
  const op = 'syncGithubPack';
  const size = 9 * 1024;
  const count = Math.ceil(f.bytes.length / size);
  assert.ok(f.bytes.length > 4 * 1024 * 1024 && count > 512);
  const part = (index: number) => ({ ...f.pack, count, index,
    data: f.bytes.subarray(index * size, (index + 1) * size).toString('base64') });
  await writeFile(join(f.repository, 'day.txt'), 'Host edit\n');
  assert.equal((await send('sync', f.request)).accepted, false);
  assert.equal((await send('syncGithub', f.request, { ...f.task, accessMode: 'read' })).accepted, false);
  assert.deepEqual((await send('syncGithub', f.request)).result, { status: 'needs-pack' });
  assert.equal((await send(op, part(1))).accepted, false);
  assert.deepEqual((await send(op, part(0))).result, { received: 1, complete: false });
  assert.equal((await send(op, part(1), { ...f.task, owner: 'other' })).accepted, false);
  for (let index = 1; index < count; index++) {
    assert.deepEqual((await send(op, part(index))).result, { received: index + 1, complete: index + 1 === count });
  }
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.base);
  const result = await send('syncGithub', f.request);
  assert.equal(result.accepted, true);
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.tip.source);
  assert.deepEqual(await readFile(join(f.folder, 'from-github.txt')), await readFile(join(f.remote, 'from-github.txt')));
  assert.equal((await git(f.repository, ['rev-parse', 'main'])).trim(), f.base);
  assert.equal(await readFile(join(f.repository, 'day.txt'), 'utf8'), 'Host edit\n');
});

test('GitHub sync binds the effective grant, review, source and clean index before importing or applying', async t => {
  const f = await githubFixture(t);
  const sync = (args: object) => f.checkout.dispatch('syncGithub', [args]);
  const receive = (args: object) => f.checkout.dispatch('syncGithubPack', [args]);
  await assert.rejects(sync({ ...f.request, repository: 'example/other' }));
  await assert.rejects(receive({ ...f.pack, branch: 'other' }));
  await assert.rejects(receive({ ...f.pack, data: 'malformed' }));
  await assert.rejects(receive({ ...f.pack, data: Buffer.alloc(9 * 1024 + 1).toString('base64') }));
  await assert.rejects(sync({ ...f.request, expectedBase: f.base }));
  await assert.rejects(sync({ ...f.request, source: 'main', expectedBase: 'main' }));
  await assert.rejects(sync({ ...f.request, operation: 'merge' }));
  const pending = { ...f.pack, count: 2 };
  await receive({ ...pending, data: f.bytes.subarray(0, 16).toString('base64') });
  await writeFile(join(f.folder, 'day.txt'), 'uncommitted\n');
  await f.review();
  await assert.rejects(sync(f.request));
  await git(f.folder, ['add', 'day.txt']);
  await writeFile(join(f.folder, 'day.txt'), 'Monday\n');
  await f.review();
  await assert.rejects(receive({ ...pending, index: 1, data: f.bytes.subarray(16).toString('base64') }));
  await assert.rejects(receive(f.pack));
  assert.equal(await git(f.folder, ['show', ':day.txt']), 'uncommitted\n');
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.base);
  await assert.rejects(git(f.folder, ['cat-file', '-e', f.tip.source]));
});

test('GitHub imports reject unsafe packet numbers and clean up interrupted or invalid transfers', async t => {
  const f = await githubFixture(t);
  const checkout = new Checkout(f.grant, f.task, async () => {}, false, new GithubPacks(100));
  const receive = (args: object) => checkout.dispatch('syncGithubPack', [args]);
  const first = { ...f.pack, count: 2, data: f.bytes.subarray(0, 16).toString('base64') };
  const last = { ...first, index: 1, data: f.bytes.subarray(16).toString('base64') };
  await assert.rejects(receive({ ...first, count: Number.MAX_SAFE_INTEGER + 1 }));
  await assert.rejects(receive({ ...first, count: 1.5 }));
  assert.deepEqual(await receive(first), { received: 1, complete: false });
  await delay(200);
  await assert.rejects(receive(last));
  await receive(first);
  await assert.rejects(receive({ ...last, index: Number.MAX_SAFE_INTEGER + 1 }));
  await assert.rejects(receive(last));
  await assert.rejects(receive({ ...f.pack, data: Buffer.from('invalid').toString('base64') }));
  assert.deepEqual(await receive(f.pack), { received: 1, complete: true });
  assert.deepEqual((await readdir(commandTempEnv().TMPDIR)).filter(name => name.endsWith('.pack')), []);
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.base);
});

test('GitHub rebase uses a granted alternate starting branch and rejects a stale tip', async t => {
  const f = await githubFixture(t);
  await git(f.repository, ['branch', 'develop', f.base]);
  f.task.baseBranch = 'develop';
  const checkout = new Checkout(f.grant, f.task, async () => {}, true);
  await f.advance('local.txt', 'local\n');
  await f.review();
  const request = { ...f.request, branch: 'develop', operation: 'rebase' };
  await assert.rejects(checkout.dispatch('syncGithub', [f.request]));
  assert.deepEqual(await checkout.dispatch('syncGithub', [request]), { status: 'needs-pack' });
  await checkout.dispatch('syncGithubPack', [{ ...f.pack, branch: 'develop' }]);
  const result = await checkout.dispatch('syncGithub', [request]) as Reply;
  assert.equal(result.status, 'applied');
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD~1'])).trim(), f.tip.source);
  assert.equal(await readFile(join(f.folder, 'local.txt'), 'utf8'), 'local\n');
  assert.equal(await readFile(join(f.folder, 'from-github.txt'), 'utf8'), 'new\n');
  assert.equal((await git(f.repository, ['rev-parse', 'develop'])).trim(), f.base);
  Object.assign(f.task, { base: result.base, commitSha: result.head, review: result.revision });
  await assert.rejects(checkout.dispatch('syncGithub', [{ ...request, source: f.base, expectedBase: f.base }]));
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), result.head);
});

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

for (const operation of ['merge', 'rebase'] as const) {
  test(operation + ' keeps the chosen content at the new name after a one-sided rename', async t => {
    const days = 'Monday\nTuesday\nWednesday\nThursday\nFriday\nSaturday\nSunday\n';
    const f = await fixture(t, days);
    const renamedByBase = operation === 'rebase';
    const renamed = 'week days.txt';
    await git(renamedByBase ? f.repository : f.folder, ['mv', 'day.txt', renamed]);
    const task = days.replace('Wednesday', 'Task');
    const base = days.replace('Wednesday', 'Base');
    await f.advance(renamedByBase ? 'day.txt' : renamed, task);
    const expectedBase = await commit(f.repository, renamedByBase ? renamed : 'day.txt', base);
    await f.review();
    const preview = await f.sync({ operation });
    assert.equal(preview.status, 'conflict');
    assert.deepEqual(preview.conflicts, [renamed]);
    const take = renamedByBase ? 'task' : 'base';
    const result = await f.sync({ operation, apply: true, expectedBase, resolutions: [{ path: renamed, take }] });
    assert.equal(result.status, 'applied');
    assert.equal(await git(f.folder, ['ls-tree', '--name-only', 'HEAD']), renamed + '\n');
    assert.equal(await readFile(join(f.folder, renamed), 'utf8'), renamedByBase ? task : base);
  });
}

test('selecting a genuine deletion in an edit/delete conflict still removes the file', async t => {
  const f = await fixture(t);
  await f.advance('day.txt', 'Sunday\n');
  await f.review();
  await git(f.repository, ['rm', 'day.txt']);
  const expectedBase = await commit(f.repository, 'other.txt', 'keep\n');
  const operation = 'rebase';
  assert.deepEqual((await f.sync({ operation })).conflicts, ['day.txt']);
  const result = await f.sync({ operation, apply: true, expectedBase, resolutions: [{ path: 'day.txt', take: 'base' }] });
  assert.equal(result.status, 'applied');
  assert.equal(await git(f.folder, ['ls-tree', '--name-only', 'HEAD']), 'other.txt\n');
});

test('pull preserves ignored worktree files and permits unrelated ones', async t => {
  const f = await fixture(t);
  await f.review();
  const expectedBase = await commit(f.repository, 'input.txt', 'remote\n');
  await mkdir(join(f.repository, '.git', 'info'), { recursive: true });
  await writeFile(join(f.repository, '.git', 'info', 'exclude'), 'input.txt\ncache.txt\n');
  await writeFile(join(f.folder, 'cache.txt'), 'unrelated\n');
  await writeFile(join(f.folder, 'input.txt'), 'private\n');
  const request: Request = { operation: 'pull', apply: true, expectedBase };
  await assert.rejects(f.sync(request));
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.base);
  assert.equal(await readFile(join(f.folder, 'input.txt'), 'utf8'), 'private\n');
  await rm(join(f.folder, 'input.txt'));
  assert.equal((await f.sync(request)).status, 'applied');
  assert.equal(await readFile(join(f.folder, 'cache.txt'), 'utf8'), 'unrelated\n');
});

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

test('a repeated conflict cannot reuse a decision for an earlier commit on the same path', async t => {
  const f = await fixture(t);
  await f.advance('day.txt', 'Saturday\n');
  await f.advance('day.txt', 'Sunday\n');
  await f.review();
  const source = await commit(f.repository, 'day.txt', 'Tuesday\n');
  const request: Request = { operation: 'rebase', expectedBase: source };
  assert.deepEqual((await f.sync(request)).conflicts, ['day.txt']);
  request.resolutions = [{ path: 'day.txt', take: 'base' }];
  const result = await f.sync({ ...request, apply: true });
  assert.equal(result.status, 'conflict');
  assert.deepEqual(result.conflicts, ['day.txt']);
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.task.commitSha);
  assert.equal(await readFile(join(f.folder, 'day.txt'), 'utf8'), 'Sunday\n');
  assert.equal(await git(f.folder, ['status', '--porcelain']), '');
  // Keeping the first edit allows the next one to replay without another conflict.
  request.resolutions = [{ path: 'day.txt', take: 'task' }];
  assert.equal((await f.sync({ ...request, apply: true })).status, 'applied');
  assert.equal(await readFile(join(f.folder, 'day.txt'), 'utf8'), 'Sunday\n');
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
