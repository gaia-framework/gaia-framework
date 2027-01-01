import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { codeActions } from '../code/Action.js';
import { Checkout, type Scope } from '../code/Checkout.js';
import { GithubPacks } from '../code/GithubPacks.js';
import { configureCode, git, packReview, settings } from '../code/Grant.js';

test('export only a linear task range, including tasks based on a merged branch', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'gaia-agent-publish-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 3 }));
  await git(folder, ['init', '--bare', '-q']);
  const tree = (await git(folder, ['mktree'])).trim();
  const commit = async (message: string, ...parents: string[]) =>
    (await git(folder, ['commit-tree', tree, '-m', message, ...parents.flatMap(parent => ['-p', parent])])).trim();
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
  const pack = Buffer.from(await packReview(folder, merge, head), 'base64');
  assert.equal(pack.toString('ascii', 0, 4), 'PACK');
});

const destination = 'example/calendar';
type Packet = { index: number; count: number; data: string };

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

test('export a reviewed pack above 4 MiB in bounded messages and keep the legacy limit', async t => {
  const { checkout, receiver, task } = await publication(t, 4 * 1024 * 1024 + 4096);
  await assert.rejects(checkout.dispatch('publicationPack', [destination]), /Code access denied/);
  const transfer = randomUUID();
  const chunks: Buffer[] = [];
  let count = 1;
  for (let index = 0; index < count; index++) {
    const packet = await checkout.dispatch('publicationPack', [destination, { transfer, index }]) as Packet;
    if (index === 0) count = packet.count;
    assert.equal(packet.index, index);
    assert.equal(packet.count, count);
    assert.ok(Buffer.byteLength(JSON.stringify(packet)) < 16 * 1024);
    const bytes = Buffer.from(packet.data, 'base64');
    assert.ok(bytes.length > 0 && bytes.length <= 9 * 1024);
    if (index + 1 < count) assert.equal(bytes.length, 9 * 1024);
    chunks.push(bytes);
  }
  const pack = Buffer.concat(chunks);
  assert.ok(pack.length > 4 * 1024 * 1024);
  await git(receiver, ['index-pack', '--stdin', '--strict'], undefined, pack);
  assert.equal((await git(receiver, ['rev-parse', task.commitSha + '^{tree}'])).trim(), task.review);
  await assert.rejects(checkout.dispatch('publicationPack', [destination, { transfer, index: count }]));
});

test('signed publication binds every packet and refuses changes before sending the last bytes', async t => {
  const { root, task, checkout, grant, config, revision } = await publication(t, 12000);
  const key = await readFile(grant.keyFile);
  const actions = codeActions(config, { read: true, write: true, shell: false });
  const transfer = randomUUID();
  async function send(index: number, changes: Partial<Scope> = {}, repository = destination) {
    const body = JSON.stringify({ handle: 'calendar', revision, task: { ...task, ...changes },
      op: 'publicationPack', args: [repository, { transfer, index }], nonce: randomUUID(), expires: Date.now() + 60000 });
    const mac = createHmac('sha256', key).update(body).digest('hex');
    let packet: Packet | undefined;
    await actions.handleMessage({ id: randomUUID(), action: 'local_agent_code_workspace', payload: { body, mac } }, {
      env: { rootDir: root, allowedRoots: [grant.repository, grant.worktrees] },
      sendResp(response) {
        assert.ok(Buffer.byteLength(JSON.stringify(response)) < 16 * 1024);
        const reply = response.payload as { accepted: boolean; result?: Packet };
        if (reply.accepted) packet = reply.result;
      },
    });
    return packet;
  }
  assert.equal(await send(1), undefined);
  const first = await send(0);
  assert.equal(first?.count, 2);
  assert.equal(await send(1, {}, 'example/another'), undefined);
  for (const other of [{ owner: 'other' }, { review: task.base }, { commitSha: task.base },
    { base: task.commitSha }, { id: randomUUID() }, { accessMode: 'read' as const }]) {
    assert.equal(await send(1, other), undefined);
  }
  const last = await send(1);
  assert.equal(last?.index, 1);
  assert.equal(await send(1), undefined);
  const legacy = await checkout.dispatch('publicationPack', [destination]);
  assert.equal(legacy, first!.data + last!.data);
  assert.equal((await send(0))?.index, 0);
  await writeFile(join(checkout.root, 'extra.txt'), 'uncommitted\n');
  assert.equal(await send(1), undefined);
  await rm(join(checkout.root, 'extra.txt'));
  assert.equal(await send(1), undefined);
});

test('publication rejects malformed, out-of-order and expired requests without falling back to one message', async t => {
  const { grant, task } = await publication(t, 12000);
  const checkout = new Checkout(grant, task, async () => {}, false, new GithubPacks(25));
  const transfer = randomUUID();
  const send = (index: number) => checkout.dispatch('publicationPack', [destination, { transfer, index }]);
  await assert.rejects(checkout.dispatch('publicationPack', [destination, null]));
  await assert.rejects(checkout.dispatch('publicationPack', [destination, { transfer: 'bad', index: 0 }]));
  await send(0);
  await assert.rejects(send(2));
  await assert.rejects(send(1));
  await send(0);
  await delay(75);
  await assert.rejects(send(1));
});
