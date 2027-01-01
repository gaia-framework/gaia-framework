import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { gitDigest, gitRangeBytes, gitRangeWindow } from '@gaia-framework/action-executor-core/checkout';
import { join } from 'node:path';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { Checkout, type Scope } from '../code/Checkout.js';
import { commandTempEnv, configureCode, git, indexGithubPack, settings } from '../code/Grant.js';
import { codeActions } from '../code/Action.js';
import { InterruptedRange } from '../code/GitStream.js';
import type { syncCheckout } from '../code/CheckoutSync.js';

type Reply = Awaited<ReturnType<typeof syncCheckout>>;
type Request = Parameters<typeof syncCheckout>[1];

async function commit(repo: string, path: string, value: string) {
  await writeFile(join(repo, path), value);
  await git(repo, ['add', '--', path]);
  await git(repo, ['commit', '-m', 'Update ' + path]);
  return (await git(repo, ['rev-parse', 'HEAD'])).trim();
}

async function fixture(t: TestContext, initial = 'Monday\n', template?: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'gaia-sync-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));
  const repository = join(root, 'source');
  const worktrees = join(root, 'worktrees');
  await mkdir(repository);
  await mkdir(worktrees);
  await git(repository, ['init', '-b', 'main']);
  const first = await commit(repository, 'day.txt', initial);
  const base = template === undefined ? first : await commit(repository, '.env.example', template);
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
  const ranges: number[] = [];
  const failures = new Set<number>();
  const interruption = new Map<number, () => void>();
  const server = createServer((req, res) => {
    const [start, end] = req.headers.range!.slice(6).split('-').map(Number);
    ranges.push(start);
    interruption.get(start)?.();
    if (failures.has(start)) {
      res.writeHead(503).end();
      return;
    }
    const data = bytes.subarray(start, end + 1);
    res.writeHead(206, {
      'Content-Type': 'application/octet-stream', 'Content-Length': data.length,
      'Content-Range': 'bytes ' + start + '-' + end + '/' + bytes.length,
    });
    if (large && start === gitRangeBytes && ranges.indexOf(start) === ranges.lastIndexOf(start)) {
      res.write(data.subarray(0, 128));
      res.destroy();
    } else res.end(data);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const endpoint = { api: 'http://127.0.0.1:' + address.port + '/api/v1', key: randomBytes(32) };
  const checkout = new Checkout(grant, f.task, async () => {}, false, undefined, endpoint);
  await f.review();
  const request = { ...tip, operation: 'pull', apply: true, expectedBase: source };
  const pack = { ...tip, id: randomUUID(), size: bytes.length, digest: gitDigest(bytes) };
  return { ...f, remote, bytes, tip, grant, checkout, request, pack, endpoint, ranges, failures, interruption };
}

async function signedGithub(t: TestContext, large = false) {
  const f = await githubFixture(t, large);
  const config = join(f.root, 'grants.json');
  const revision = await configureCode(config, 'calendar', {
    repository: f.repository, worktrees: f.grant.worktrees, branch: 'main',
    githubRepository: f.tip.repository, check: 'true', image: 'node@sha256:' + 'b'.repeat(64),
  });
  const key = await readFile((await settings(config)).grants.calendar.keyFile);
  const connect = () => codeActions(config, { read: true, write: true, shell: false }, undefined, false, false, f.endpoint.api);
  let core = connect();
  async function send(op: string, data: object, task = f.task, abortSignal?: AbortSignal) {
    const body = JSON.stringify({ handle: 'calendar', revision, task, op, args: [data],
      nonce: randomUUID(), expires: Date.now() + 60000 });
    const mac = createHmac('sha256', key).update(body).digest('hex');
    let reply: { accepted: boolean; result?: unknown } = { accepted: false };
    const message = { id: randomUUID(), action: 'local_agent_code_workspace', payload: { body, mac } };
    assert.ok(Buffer.byteLength(JSON.stringify(message)) <= 16 * 1024);
    await core.handleMessage(message, {
      env: { rootDir: f.root, allowedRoots: [f.repository, f.grant.worktrees], abortSignal },
      sendResp(response) { reply = response.payload as typeof reply; },
    });
    return reply;
  }
  return { f, send, reconnect: () => { core = connect(); }, journal: config + '.calendar.recent' };
}

test('signed GitHub pull retries just the interrupted range and advances only the task checkout', async t => {
  const { f, send, journal } = await signedGithub(t, true);
  assert.ok(f.bytes.length > 4 * 1024 * 1024);
  await writeFile(join(f.repository, 'day.txt'), 'Host edit\n');
  assert.equal((await send('sync', f.request)).accepted, false);
  assert.equal((await send('syncGithub', f.request, { ...f.task, accessMode: 'read' })).accepted, false);
  assert.deepEqual((await send('syncGithub', f.request)).result, { status: 'needs-pack', revision: f.task.review });
  const reply = await send('syncGithubStream', f.pack);
  assert.deepEqual(reply.result, { size: f.bytes.length, digest: gitDigest(f.bytes) });
  assert.equal(f.ranges.length, Math.ceil(f.bytes.length / gitRangeBytes) + 1);
  assert.equal(f.ranges.filter(n => n === gitRangeBytes).length, 2);
  assert.equal(JSON.parse(await readFile(journal, 'utf8')).length, 3);
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.base);
  const result = await send('syncGithub', f.request);
  assert.equal(result.accepted, true);
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.tip.source);
  assert.deepEqual(await readFile(join(f.folder, 'from-github.txt')), await readFile(join(f.remote, 'from-github.txt')));
  assert.equal((await git(f.repository, ['rev-parse', 'main'])).trim(), f.base);
  assert.equal(await readFile(join(f.repository, 'day.txt'), 'utf8'), 'Host edit\n');
});

test('only an initial signed GitHub sync can discover a clean checkout revision', async t => {
  const { f, send } = await signedGithub(t);
  const first = { ...f.task, review: undefined };
  assert.deepEqual((await send('syncGithub', f.request, first)).result,
    { status: 'needs-pack', revision: f.task.review });
  assert.equal((await send('syncGithubStream', f.pack, first)).accepted, false);
  assert.equal((await send('sync', { operation: 'pull' }, first)).accepted, false);
  assert.equal((await send('syncGithub', f.request, { ...first, commitSha: f.base })).accepted, false);
  assert.equal((await send('syncGithub', f.request, { ...first, review: f.base })).accepted, false);
  assert.equal(f.ranges.length, 0);
  const current = { ...f.request, expectedBase: f.base, source: f.base };
  assert.deepEqual((await send('syncGithub', current, first)).result,
    { status: 'current', base: f.base, head: f.base, source: f.base, revision: f.task.review, conflicts: [] });

  // Even an index flag and unchanged timestamps cannot hide a dirty worktree.
  const day = join(f.folder, 'day.txt');
  const original = await stat(day);
  await git(f.folder, ['update-index', '--assume-unchanged', 'day.txt']);
  await writeFile(day, 'Friday\n');
  await utimes(day, original.atime, original.mtime);
  assert.equal((await send('syncGithub', f.request, first)).accepted, false);
  assert.equal((await send('syncGithub', current, first)).accepted, false);
  assert.equal((await send('syncGithubStream', f.pack)).accepted, false);
  assert.ok(f.ranges.length > 0, 'Download must be staged before the final hash check');
  await assert.rejects(git(f.folder, ['cat-file', '-e', f.tip.source]));
  assert.equal(await readFile(day, 'utf8'), 'Friday\n');
});

test('snapshot verifies the attached branch, rejects hard links and distinguishes untracked names from index rows', async t => {
  const f = await fixture(t);
  const name = 'H 100644 ' + f.base + ' 0';
  await writeFile(join(f.folder, name), 'Untracked\n');
  await f.review();
  assert.equal(await git(f.folder, ['show', f.task.review + ':' + name]), 'Untracked\n');
  assert.equal(await git(f.folder, ['ls-files', '--', name]), '');
  await link(join(f.folder, 'day.txt'), join(f.root, 'other.txt'));
  await assert.rejects(f.review(), /Code access denied/);
  await rm(join(f.root, 'other.txt'));
  await git(f.folder, ['checkout', '--detach', f.base]);
  await assert.rejects(f.review(), /Code access denied/);
});

test('pull and snapshot accept tracked paths longer than the Windows legacy limit under the task UUID', async t => {
  const f = await fixture(t);
  const directory = 'feature/'.repeat(32);
  const name = directory + 'calendar.txt';
  await mkdir(join(f.repository, directory), { recursive: true });
  const source = await commit(f.repository, name, 'Calendar\n');
  await f.review();
  const applied = await f.sync({ operation: 'pull', apply: true, expectedBase: source });
  assert.equal(applied.status, 'applied');
  f.task.base = source;
  await f.review();
  assert.equal(f.task.review, applied.revision);
  assert.equal(await readFile(join(f.folder, name), 'utf8'), 'Calendar\n');
});

test('cancelling a partial strict import releases the input and checkout', async t => {
  const f = await fixture(t);
  const controller = new AbortController();
  const input = new PassThrough();
  const pending = indexGithubPack(f.folder, input, controller.signal);
  input.write('PACK');
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(input.destroyed, true);
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.base);
});

test('a fresh authorization resumes completed download windows after retries run out', async t => {
  const f = await githubFixture(t, true);
  const boundary = gitRangeBytes * gitRangeWindow;
  f.failures.add(boundary);
  await assert.rejects(f.checkout.dispatch('syncGithubStream', [f.pack]));
  assert.ok(f.ranges.filter(start => start === boundary).length > 1);
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.base);
  f.failures.clear();
  f.ranges.length = 0;
  const next = { ...f.pack, id: randomUUID() };
  const result = await f.checkout.dispatch('syncGithubStream', [next]);
  assert.deepEqual(result, { size: next.size, digest: next.digest });
  assert.equal(Math.min(...f.ranges), boundary);
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.base);
});

for (const disconnected of [true, false]) {
  const cause = disconnected ? 'resume after network loss' : 'start over after user cancellation';
  test('newly signed download on a reconnected agent should ' + cause, async t => {
    const { f, send, reconnect } = await signedGithub(t, true);
    const controller = new AbortController();
    const boundary = gitRangeBytes * gitRangeWindow;
    f.interruption.set(boundary, () => controller.abort(disconnected ? new InterruptedRange() : undefined));
    assert.equal((await send('syncGithubStream', f.pack, f.task, controller.signal)).accepted, false);
    assert.ok(controller.signal.aborted);
    assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.base);
    reconnect();
    f.interruption.clear();
    f.ranges.length = 0;
    const result = await send('syncGithubStream', { ...f.pack, id: randomUUID() });
    assert.deepEqual(result.result, { size: f.pack.size, digest: f.pack.digest });
    assert.equal(Math.min(...f.ranges), disconnected ? boundary : 0);
  });
}

test('GitHub sync binds the effective grant, review, source and clean index before importing or applying', async t => {
  const f = await githubFixture(t);
  const sync = (args: object) => f.checkout.dispatch('syncGithub', [args]);
  const receive = (args: object) => f.checkout.dispatch('syncGithubStream', [args]);
  await assert.rejects(sync({ ...f.request, repository: 'example/other' }));
  await assert.rejects(receive({ ...f.pack, branch: 'other' }));
  await assert.rejects(receive({ ...f.pack, digest: 'malformed' }));
  await assert.rejects(receive({ ...f.pack, size: Number.MAX_SAFE_INTEGER + 1 }));
  await assert.rejects(sync({ ...f.request, expectedBase: f.base }));
  await assert.rejects(sync({ ...f.request, source: 'main', expectedBase: 'main' }));
  await assert.rejects(sync({ ...f.request, operation: 'merge' }));
  await assert.rejects(receive({ ...f.pack, digest: '0'.repeat(64) }));
  await assert.rejects(receive({ ...f.pack, id: '../wrong' }));
  await writeFile(join(f.folder, 'day.txt'), 'uncommitted\n');
  await f.review();
  await assert.rejects(sync(f.request));
  await git(f.folder, ['add', 'day.txt']);
  await writeFile(join(f.folder, 'day.txt'), 'Monday\n');
  await f.review();
  await assert.rejects(receive(f.pack));
  assert.equal(await git(f.folder, ['show', ':day.txt']), 'uncommitted\n');
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.base);
  await assert.rejects(git(f.folder, ['cat-file', '-e', f.tip.source]));
});

test('GitHub rebase uses a granted alternate starting branch and rejects a stale tip', async t => {
  const f = await githubFixture(t);
  await git(f.repository, ['branch', 'develop', f.base]);
  f.task.baseBranch = 'develop';
  const checkout = new Checkout(f.grant, f.task, async () => {}, true, undefined, f.endpoint);
  await f.advance('local.txt', 'local\n');
  await f.review();
  const request = { ...f.request, branch: 'develop', operation: 'rebase' };
  await assert.rejects(checkout.dispatch('syncGithub', [f.request]));
  assert.deepEqual(await checkout.dispatch('syncGithub', [request]), { status: 'needs-pack', revision: f.task.review });
  await checkout.dispatch('syncGithubStream', [{ ...f.pack, branch: 'develop' }]);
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

test('sync refuses a replacement view of the approved upstream and leaves the task untouched', async t => {
  const f = await fixture(t);
  await f.review();
  const source = await commit(f.repository, 'day.txt', 'Tuesday\n');
  await git(f.repository, ['replace', source, f.base]);
  const request = { operation: 'pull', apply: true, expectedBase: source } as const;
  await assert.rejects(f.sync(request), /Code access denied/);
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.base);
  assert.equal(await readFile(join(f.folder, 'day.txt'), 'utf8'), 'Monday\n');
  await git(f.repository, ['replace', '-d', source]);
  assert.equal((await f.sync(request)).head, source);
  assert.equal(await readFile(join(f.folder, 'day.txt'), 'utf8'), 'Tuesday\n');
});

test('sync preserves tracked template edits even if Git reports a clean checkout', async t => {
  const f = await fixture(t, undefined, 'example=init\n');
  await f.review();
  const source = await commit(f.repository, '.env.example', 'example=next\n');
  const template = join(f.folder, '.env.example');
  await git(f.folder, ['update-index', '--assume-unchanged', '--', '.env.example']);
  await writeFile(template, 'example=mine\n');
  assert.equal(await git(f.folder, ['status', '--porcelain=v1']), '');
  const request = { operation: 'pull', expectedBase: source } as const;
  await assert.rejects(f.sync(request), /Code access denied/);
  await assert.rejects(f.sync({ ...request, apply: true }), /Code access denied/);
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.base);
  assert.equal(await readFile(template, 'utf8'), 'example=mine\n');
});

test('pull accepts tracked templates as Git blobs without granting file or review access', async t => {
  const f = await fixture(t, undefined, 'TIMEZONE=UTC\n');
  await f.review();
  await mkdir(join(f.repository, 'app'));
  await commit(f.repository, 'app/.env.example', 'EXAMPLE=value\n');
  const source = await commit(f.repository, '.env.example', 'TIMEZONE=local\n');
  const checkout = new Checkout(f.grant, f.task, async () => {});
  const request = { operation: 'pull', expectedBase: source } as const;
  assert.equal((await f.sync(request)).status, 'preview');
  assert.equal(await readFile(join(f.folder, '.env.example'), 'utf8'), 'TIMEZONE=UTC\n');
  await writeFile(join(f.folder, '.env.example'), 'TIMEZONE=private\n');
  await assert.rejects(f.sync({ ...request, apply: true }));
  assert.equal(await readFile(join(f.folder, '.env.example'), 'utf8'), 'TIMEZONE=private\n');
  await writeFile(join(f.folder, '.env.example'), 'TIMEZONE=UTC\n');
  const result = await f.sync({ ...request, apply: true });
  assert.equal(result.head, source);
  assert.equal(await readFile(join(f.folder, '.env.example'), 'utf8'), 'TIMEZONE=local\n');
  assert.equal(await readFile(join(f.folder, 'app/.env.example'), 'utf8'), 'EXAMPLE=value\n');
  Object.assign(f.task, { base: source, commitSha: source, review: result.revision });
  await assert.rejects(checkout.dispatch('file', ['app/.env.example']));
  await assert.rejects(checkout.dispatch('edit', ['.env.example', 'changed', 'new', false]));
  const files = await checkout.dispatch('entries', []) as { path: string }[];
  assert.deepEqual(files.map(file => file.path), ['day.txt']);
  Object.assign(f.task, { start: f.base, end: result.revision });
  const last = await checkout.dispatch('last', []) as { diff: string; files: unknown[] };
  assert.equal(last.diff, '');
  assert.deepEqual(last.files, []);
  assert.equal((await f.sync(request)).status, 'current');
});

test('sync rejects template aliases, unsafe parents, executable files and symlinks during preview', async t => {
  const f = await fixture(t);
  await f.review();
  const blob = (await git(f.repository, ['hash-object', '-w', '--stdin'], undefined, 'day.txt')).trim();
  for (const [mode, path] of [
    ['100644', '.ENV.EXAMPLE'], ['100644', '.env.example.local'], ['100644', '.ssh/.env.example'],
    ['100644', '.env.example/nested'], ['100755', '.env.example'], ['120000', '.env.example'],
  ]) {
    await git(f.repository, ['read-tree', f.base]);
    await git(f.repository, ['update-index', '--add', '--cacheinfo', [mode, blob, path].join(',')]);
    const tree = (await git(f.repository, ['write-tree'])).trim();
    const source = (await git(f.repository, ['commit-tree', tree, '-p', f.base, '-m', 'Incoming'])).trim();
    await git(f.repository, ['update-ref', 'refs/heads/main', source]);
    await assert.rejects(f.sync({ operation: 'pull' }), /Code access denied/, mode + ' ' + path);
  }
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.base);
});

test('pull never overwrites ignored local templates', async t => {
  const f = await fixture(t);
  await f.review();
  const expectedBase = await commit(f.repository, '.env.example', 'EXAMPLE=upstream\n');
  await mkdir(join(f.repository, '.git', 'info'), { recursive: true });
  await writeFile(join(f.repository, '.git', 'info', 'exclude'), '.env.example\n');
  await writeFile(join(f.folder, '.env.example'), 'EXAMPLE=private\n');
  await assert.rejects(f.sync({ operation: 'pull', apply: true, expectedBase }));
  assert.equal(await readFile(join(f.folder, '.env.example'), 'utf8'), 'EXAMPLE=private\n');
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.base);
});

test('rebase accepts only exact upstream template changes, never combined edits or user resolutions', async t => {
  const text = 'A=1\nB=2\nC=3\nD=4\nE=5\n';
  const f = await fixture(t, undefined, text);
  await f.advance('task.txt', 'Local file\n');
  await f.review();
  await commit(f.repository, '.env.example', text.replace('A=1', 'A=9'));
  const request = { operation: 'rebase' } as const;
  assert.equal((await f.sync(request)).status, 'preview');
  await f.advance('.env.example', text.replace('E=5', 'E=6'));
  await f.review();
  await assert.rejects(f.sync(request), /Code access denied/);
  await commit(f.repository, '.env.example', text.replace('E=5', 'E=7'));
  await assert.rejects(f.sync(request), /Code access denied/);
  await assert.rejects(f.sync({ ...request, resolutions: [{ path: '.env.example', take: 'base' }] }));
  assert.equal((await git(f.folder, ['rev-parse', 'HEAD'])).trim(), f.task.commitSha);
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
