import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { gitDigest, gitRangeBytes, gitRangeHeader, gitRangeLength, gitRangeMac, type GitManifest } from '@gaia-framework/action-executor-core/checkout';
import { codeActions } from '../code/Action.js';
import { Checkout, type Scope } from '../code/Checkout.js';
import { configureCode, git, packReviewToFile, settings } from '../code/Grant.js';

test('export only a linear task range, including tasks based on a merged branch', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'gaia-agent-publish-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 3 }));
  await git(folder, ['init', '--bare', '-q']);
  const tree = (await git(folder, ['mktree'])).trim();
  const commit = async (message: string, ...parents: string[]) =>
    (await git(folder, ['commit-tree', tree, '-m', message, ...parents.flatMap(parent => ['-p', parent])])).trim();
  const packReview = async (directory: string, from: string, to: string) => {
    const path = join(folder, randomUUID() + '.pack');
    const output = await open(path, 'wx', 0o600);
    try {
      await packReviewToFile(directory, from, to, output);
    } finally {
      await output.close();
    }
    return readFile(path);
  };
  const base = await commit('start');
  const left = await commit('left', base);
  const right = await commit('right', base);
  const merge = await commit('merge', left, right);
  const head = await commit('task', merge);
  await assert.rejects(packReview(folder, base, merge), /Code access denied/);
  await assert.rejects(packReview(folder, base, head), /Code access denied/);
  await assert.rejects(packReview(folder, left, right), /Code access denied/);
  await assert.rejects(packReview(folder, head, head), /Code access denied/);

  // A local replacement ref must not disguise the original parents.
  await git(folder, ['replace', merge, left]);
  await assert.rejects(packReview(folder, base, head), /Code access denied/);
  const pack = await packReview(folder, merge, head);
  assert.equal(pack.toString('ascii', 0, 4), 'PACK');
});

const destination = 'example/calendar';

async function publication(t: TestContext, bytes: number) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'gaia-agent-export-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const repository = join(root, 'source');
  const worktrees = join(root, 'tasks');
  await mkdir(repository);
  await mkdir(worktrees);
  await git(repository, ['init', '-q', '-b', 'main']);
  await git(repository, ['commit', '--allow-empty', '-qm', 'Start']);
  const receiver = join(root, 'published.git');
  await git(root, ['clone', '--bare', '--no-local', '--', repository, receiver]);
  const config = join(root, 'grants.json');
  const revision = await configureCode(config, 'calendar', {
    repository, worktrees, branch: 'main', githubRepository: destination, check: 'true',
    image: 'node@sha256:' + 'b'.repeat(64),
  });
  const grant = (await settings(config)).grants.calendar;
  const task: Scope = { id: randomUUID(), branch: 'main', owner: 'alice' };
  const checkout = new Checkout(grant, task, async () => {});
  await checkout.dispatch('clone', [destination]);
  task.branch = checkout.branch;
  await writeFile(join(checkout.root, 'fixture.bin'), randomBytes(bytes));
  await git(checkout.root, ['add', 'fixture.bin']);
  await git(checkout.root, ['commit', '-qm', 'Reviewed binary']);
  task.commitSha = (await git(checkout.root, ['rev-parse', 'HEAD'])).trim();
  task.review = String(await checkout.dispatch('tree', []));
  return { root, receiver, task, checkout, grant, config, revision };
}

async function signedPublication(t: TestContext, size: number, changeDuringUpload = false) {
  const fixture = await publication(t, size);
  const { root, task, checkout, grant, config, revision } = fixture;
  const key = await readFile(grant.keyFile);
  const id = randomUUID();
  const parts = new Map<number, Buffer>();
  const stamps = new Set<string>();
  let failure: unknown;
  let interrupted = false;
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.url, '/api/v1/code/git-transfer/' + id);
      assert.equal(request.method, 'PUT');
      assert.equal(request.headers['content-type'], 'application/octet-stream');
      const header = (name: string) => String(request.headers[name]);
      const position = header('content-range');
      const start = Number(position.slice(6, position.indexOf('-')));
      const blocks: Buffer[] = [];
      for await (const block of request) blocks.push(block);
      const data = Buffer.concat(blocks);
      const range = { id, start, size: Number(header('x-gaia-size')), digest: header('x-gaia-sha256'),
        chunk: gitDigest(data) };
      assert.equal(position, gitRangeHeader(range));
      assert.equal(data.length, gitRangeLength(range));
      assert.equal(header('x-gaia-chunk-sha256'), range.chunk);
      const stamp = header('x-gaia-sequence');
      assert.equal(stamps.has(stamp), false);
      stamps.add(stamp);
      assert.equal(header('x-gaia-signature'), gitRangeMac(key, range, stamp));
      if (!start && !interrupted) {
        interrupted = true;
        if (changeDuringUpload) await writeFile(join(checkout.root, 'extra.txt'), 'uncommitted\n');
        response.writeHead(503).end();
        return;
      }
      assert.ok(!parts.has(start));
      parts.set(start, data);
      response.writeHead(204).end();
    } catch (error) {
      failure = error;
      response.writeHead(403).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const api = 'http://127.0.0.1:' + address.port + '/api/v1';
  const actions = codeActions(config, { read: true, write: true, shell: false }, undefined, false, false, api);
  async function send(changes: Partial<Scope> = {}, repository = destination, transfer: string = id, signingKey = key, tamper = false) {
    let body = JSON.stringify({ handle: 'calendar', revision, task: { ...task, ...changes },
      op: 'publicationStream', args: [repository, { id: transfer }], nonce: randomUUID(), expires: Date.now() + 60000 });
    const mac = createHmac('sha256', signingKey).update(body).digest('hex');
    if (tamper) body = body.replace(task.owner, 'other');
    let reply: { accepted: boolean; result?: GitManifest } | undefined;
    await actions.handleMessage({ id: randomUUID(), action: 'local_agent_code_workspace', payload: { body, mac } }, {
      env: { rootDir: root, allowedRoots: [grant.repository, grant.worktrees] },
      sendResp(response) { reply = response.payload as typeof reply; },
    });
    if (failure) throw failure;
    assert.ok(reply);
    return reply;
  }
  return { ...fixture, send, parts, stamps, id };
}

test('publishes a reviewed pack over 4 MiB via authenticated binary ranges and returns only the manifest', async t => {
  const { checkout, receiver, task, send, parts, stamps } = await signedPublication(t, 4 * 1024 * 1024 + 4096);
  await assert.rejects(checkout.dispatch('publicationPack', [destination]), /Code access denied/);
  const reply = await send();
  const pack = Buffer.concat(Array.from(parts.keys()).sort((a, b) => a - b).map(start => parts.get(start)!));
  assert.ok(pack.length > 4 * 1024 * 1024);
  assert.equal(parts.size, Math.ceil(pack.length / gitRangeBytes));
  assert.equal(stamps.size, parts.size + 1);
  assert.deepEqual(reply, { accepted: true, result: { size: pack.length, digest: gitDigest(pack) } });
  await git(receiver, ['index-pack', '--stdin', '--strict'], undefined, pack);
  assert.equal((await git(receiver, ['rev-parse', task.commitSha + '^{tree}'])).trim(), task.review);
});

test('requires a signed matching publication grant and the same clean reviewed tree after streaming', async t => {
  const { send, task, parts, id } = await signedPublication(t, 12000, true);
  assert.equal((await send({}, destination, id, randomBytes(32))).accepted, false);
  assert.equal((await send({}, destination, 'malformed')).accepted, false);
  assert.equal((await send({}, 'example/another')).accepted, false);
  assert.equal((await send({}, destination, id, undefined, true)).accepted, false);
  for (const other of [{ review: task.base }, { commitSha: task.base },
    { base: task.commitSha }, { id: randomUUID() }, { accessMode: 'read' as const }]) {
    assert.equal((await send(other)).accepted, false);
    assert.equal(parts.size, 0, JSON.stringify(other));
  }
  assert.equal(parts.size, 0);
  assert.equal((await send()).accepted, false);
  assert.equal(parts.size, 1);
});
