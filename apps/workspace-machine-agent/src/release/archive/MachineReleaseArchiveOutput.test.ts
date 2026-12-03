import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, open, readFile, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { test } from 'node:test';
import { writeArchiveChunks } from './MachineReleaseArchiveFiles.js';

// Real owned FileHandle + actual production async sink; no Linux guard replacement or codec mock.
const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
test('actual archive output sink preserves sync/stat/hash authority and lets the sole owning handle close', async () => {
  await fixture('complete-close', async (file, path) => {
    const bytes = Buffer.alloc(65_537, 97);
    await pump(file, [bytes]);
    assert.ok(file.fd >= 0, 'sink must not consume caller descriptor');
    await file.sync(); assert.equal((await file.stat()).size, bytes.length);
    assert.equal(hash(await readFile(path)), hash(bytes));
    await file.close(); assert.equal(file.fd, -1);
  });
});
test('actual archive output awaits each multi-slice chunk before advancing the producer', async () => {
  await fixture('awaited-write-order', async (file, path) => {
    const first = Buffer.alloc(196_625, 49), second = new Uint8Array([0, 1, 2, 255]), third = Buffer.from('tail');
    async function* source(): AsyncGenerator<Uint8Array> {
      yield first;
      assert.equal((await file.stat()).size, first.length, 'producer advances only after full chunk write');
      assert.equal(hash(await readFile(path)), hash(first));
      yield second;
      assert.equal((await file.stat()).size, first.length + second.length);
      yield third;
    }
    await writeArchiveChunks(file, source(), new AbortController().signal);
    assert.deepEqual(await readFile(path), Buffer.concat([first, second, third]));
  });
});
test('empty actual archive output sink leaves a synchronizable closable zero-byte owning file', async () => {
  await fixture('empty-sink', async (file, path) => {
    await pump(file, []); await file.sync(); assert.equal((await file.stat()).size, 0);
    assert.equal((await readFile(path)).length, 0); assert.ok(file.fd >= 0);
    await file.close(); assert.equal(file.fd, -1);
  });
});
test('actual pipeline source failure propagates while retaining partial bytes and the caller FileHandle', async () => {
  await fixture('source-failure', async (file, path) => {
    const expected = new Error('owned synthetic source failure'), prefix = Buffer.alloc(65_537, 112);
    async function* source(): AsyncGenerator<Uint8Array> { yield prefix; throw expected; }
    await assert.rejects(pump(file, source()), error => error === expected);
    assert.ok(file.fd >= 0); await file.sync();
    const partial = await readFile(path); assert.ok(partial.length <= prefix.length);
    assert.deepEqual(partial, prefix.subarray(0, partial.length));
  });
});
test('actual closed FileHandle write errors propagate through the sink without replacing its retained file', async () => {
  await fixture('closed-handle', async (file, path) => {
    await file.close(); assert.equal(file.fd, -1);
    await assert.rejects(pump(file, [Buffer.from('must-not-write')]));
    assert.equal((await readFile(path)).length, 0);
  });
});
test('actual owner abort refuses initial writes and retains an exact completed prefix on mid-source cancellation', async () => {
  await fixture('abort-before-write', async (file, path) => {
    const controller = new AbortController(); controller.abort();
    await assert.rejects(writeArchiveChunks(file, Readable.from([]), controller.signal), { name: 'AbortError' });
    assert.equal((await readFile(path)).length, 0); assert.ok(file.fd >= 0);
  });
  await fixture('abort-after-prefix', async (file, path) => {
    const controller = new AbortController(), prefix = Buffer.alloc(65_537, 65);
    async function* source(): AsyncGenerator<Uint8Array> {
      yield prefix; controller.abort(); yield Buffer.from('must-not-write');
    }
    await assert.rejects(writeArchiveChunks(file, source(), controller.signal), { name: 'AbortError' });
    assert.ok(file.fd >= 0); assert.deepEqual(await readFile(path), prefix);
  });
});
async function pump(file: FileHandle, chunks: Iterable<Uint8Array> | AsyncIterable<Uint8Array>): Promise<void> {
  const controller = new AbortController();
  await pipeline(Readable.from(chunks), (input: AsyncIterable<Uint8Array>) => writeArchiveChunks(file, input, controller.signal));
}

async function fixture(label: string, action: (file: FileHandle, path: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'gaia-archive-output-' + label + '-')), path = join(root, 'output.bin');
  await writeFile(join(root, 'intent.json'), JSON.stringify({ label, realFileHandle: true, productionSink: true,
    retained: true, noNativeAdapterOrNetwork: true }) + '\n', { flag: 'wx', mode: 0o600 });
  const file = await open(path, 'wx', 0o600); let passed = false;
  try { await action(file, path); passed = true; }
  finally {
    await file.close();
    const bytes = await readFile(path);
    await writeFile(join(root, 'result.json'), JSON.stringify({ passed, retained: true, bytes: bytes.length,
      sha256: hash(bytes), nativeQualified: false }) + '\n', { flag: 'wx', mode: 0o600 });
  }
}
