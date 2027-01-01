import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { ReadChunks } from '../code/ReadChunks.js';

const binding = {
  handle: 'calendar',
  grant: { repository: 'repo', worktrees: 'tasks', branch: 'main', revision: '1', keyFile: 'grant.key' },
  task: { id: randomUUID(), owner: 'alice', branch: 'feature/event', checkpoint: 'saved', accessMode: 'read' as const },
  registeredFolder: true,
  folderKey: Buffer.alloc(32),
};
const large = { text: '📅'.repeat(3000) };

test('only negotiated, oversized reads use the continuation protocol', () => {
  const reads = new ReadChunks();
  const expected = { accepted: true, result: large };
  assert.deepEqual(reads.reply(binding, 'file', randomUUID(), large, false), expected);
  assert.deepEqual(reads.reply(binding, 'commit', randomUUID(), large, true), expected);
  assert.deepEqual(reads.reply(binding, 'review', randomUUID(), 'ok', true), { accepted: true, result: 'ok' });
  assert.throws(() => reads.reply(binding, 'file', randomUUID(), 'x'.repeat(2 * 1024 * 1024), true));
  for (const op of ['review', 'preview', 'committed', 'uncommitted', 'staged', 'unstaged', 'last', 'file', 'branches']) {
    const nonce = randomUUID();
    const first = reads.reply(binding, op, nonce, large, true);
    assert.equal(first.chunk?.count, 2);
    const last = reads.next(binding, [op, nonce, 1]);
    assert.equal(last.index, 1);
    assert.throws(() => reads.next(binding, [op, nonce, 1]));
  }
});

test('a read is scoped to its grant, connection, owner and exact task snapshot', () => {
  const reads = new ReadChunks();
  const nonce = randomUUID();
  const args = ['preview', nonce, 1];
  reads.reply(binding, 'preview', nonce, large, true);
  for (const change of [
    { handle: 'other' }, { registeredFolder: false }, { folderKey: Buffer.alloc(32) },
    { grant: { ...binding.grant, revision: '2' } },
    { task: { ...binding.task, id: randomUUID() } },
    { task: { ...binding.task, owner: 'bob' } },
    { task: { ...binding.task, checkpoint: 'other' } },
  ]) assert.throws(() => reads.next({ ...binding, ...change }, args));
  assert.throws(() => reads.next(binding, ['preview', randomUUID(), 1]));
  assert.equal(reads.next(binding, args).index, 1);
});

test('large file listings can be read without truncating entries', () => {
  const reads = new ReadChunks();
  const nonce = randomUUID();
  const list = Array.from({ length: 300 }, (_, i) => ({ path: 'calendar/events/' + i + '.ts', hash: 'a'.repeat(40) }));
  const { chunk } = reads.reply(binding, 'entries', nonce, list, true);
  assert.ok(chunk && chunk.count > 2);
  const parts = [Buffer.from(chunk.data, 'base64')];
  for (let index = 1; index < chunk.count; index++) {
    parts.push(Buffer.from(reads.next(binding, ['entries', nonce, index]).data, 'base64'));
  }
  assert.deepEqual(JSON.parse(Buffer.concat(parts).toString()), list);
});

test('abandoned reads expire and free their slots', async () => {
  const reads = new ReadChunks(25);
  const nonces = Array.from({ length: 8 }, () => randomUUID());
  for (const nonce of nonces) reads.reply(binding, 'file', nonce, large, true);
  assert.throws(() => reads.reply(binding, 'file', randomUUID(), large, true));
  await delay(75);
  assert.throws(() => reads.next(binding, ['file', nonces[0], 1]));
  assert.equal(reads.reply(binding, 'file', randomUUID(), large, true).chunk?.index, 0);
});
