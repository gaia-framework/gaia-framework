import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { appendFile, link, mkdtemp, open, readFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProtectedStateDirectory } from './ProtectedStateDirectory.js';

const MAX = 1_048_576;
type ReadPort = { read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number; buffer: Buffer }> };

async function fixture(contents: string | Buffer, run: (value: {
  root: string; path: string; state: ProtectedStateDirectory;
}) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(process.env.GAIA_MACHINE_CAPACITY_TEST_ROOT ?? tmpdir(), 'gaia-optional-bounded-read-'));
  const state = new ProtectedStateDirectory(root); await state.initialize();
  await state.create('machine-capacity', 'policy.json', typeof contents === 'string' ? contents : contents.toString('utf8'));
  const path = join(root, 'machine-capacity', 'policy.json');
  try { await run({ root, path, state }); }
  finally { console.log(JSON.stringify({ kind: 'protected-optional-read-unit-fixture', directory: root, retained: true })); }
}

/** Test-only interposition on the REAL handle's public read method; no production IO seam.
 * The old unbounded readFile branch does not call this method, so these are meaningful
 * expected-rejection regressions against that owner, not a missing-method failure.
 */
async function beforeFirstRead(t: TestContext, path: string, effect: () => Promise<void>) {
  const probe = await open(path, 'r');
  const prototype = Object.getPrototypeOf(probe) as ReadPort;
  const original = prototype.read;
  await probe.close();
  let first = true, calls = 0, returned = 0;
  const lengths: number[] = [];
  t.mock.method(prototype, 'read', async function(this: ReadPort, buffer: Buffer, offset: number, length: number, position: number) {
    calls++; lengths.push(length);
    if (first) { first = false; await effect(); }
    const value = await original.call(this, buffer, offset, length, position);
    returned += value.bytesRead;
    return value;
  });

  return () => ({ calls, lengths, returned });
}

test('unchanged bounded optional read preserves ordinary UTF8 contents', async () => fixture('policy π🙂𝄞', async f => {
  assert.equal(await f.state.readExisting('machine-capacity', 'policy.json'), 'policy π🙂𝄞');
}));

test('the exact existing1MiB boundary remains accepted without normalization', async () => fixture('a'.repeat(MAX), async f => {
  const value = await f.state.readExisting('machine-capacity', 'policy.json');
  assert.equal(value, 'a'.repeat(MAX));
}));

test('an already oversized regular optional file refuses before any bounded read', async t => fixture('a'.repeat(MAX + 1), async f => {
  const observed = await beforeFirstRead(t, f.path, async () => { assert.fail('No read after oversized initial stat'); });
  await assert.rejects(f.state.readExisting('machine-capacity', 'policy.json'), /Agent state file exceeds limit/);
  assert.equal(observed().calls, 0);
}));

test('actual optional reader caps bytes when the same open file grows beyond the limit', async t => fixture('initial', async f => {
  const observed = await beforeFirstRead(t, f.path, async () => { await appendFile(f.path, 'x'.repeat(MAX * 2)); });
  await assert.rejects(f.state.readExisting('machine-capacity', 'policy.json'), /Optional protected-state file exceeds limit/);
  const reads = observed();
  assert(reads.calls > 0);
  assert(reads.lengths.every(length => length > 0 && length <= MAX + 1));
  assert.equal(reads.returned, MAX + 1);
  assert.equal((await readFile(f.path)).length, 7 + MAX * 2, 'Controlled grown fixture stays retained');
}));

test('within-limit same-file growth still refuses the final size binding', async t => fixture('initial', async f => {
  const observed = await beforeFirstRead(t, f.path, async () => { await appendFile(f.path, 'x'); });
  await assert.rejects(f.state.readExisting('machine-capacity', 'policy.json'), /Optional protected-state record changed during read/);
  assert(observed().calls > 0);
  assert.equal(await readFile(f.path, 'utf8'), 'initialx');
}));

test('path replacement during a real open-handle read refuses final path identity', async t => fixture('initial', async f => {
  const retained = join(f.root, 'original-policy-before-rebind.json');
  const observed = await beforeFirstRead(t, f.path, async () => {
    await rename(f.path, retained);
    await writeFile(f.path, 'initial', { flag: 'wx', mode: 0o600 });
  });
  await assert.rejects(f.state.readExisting('machine-capacity', 'policy.json'), /Optional protected-state record changed during read/);
  assert(observed().calls > 0);
  assert.equal(await readFile(retained, 'utf8'), 'initial');
  assert.equal(await readFile(f.path, 'utf8'), 'initial');
}));

test('a hardlink added after opening refuses the final same-handle link count', async t => fixture('initial', async f => {
  const retained = join(f.root, 'late-policy-hardlink.json');
  const observed = await beforeFirstRead(t, f.path, async () => { await link(f.path, retained); });
  await assert.rejects(f.state.readExisting('machine-capacity', 'policy.json'), /Optional protected-state record has multiple links/);
  assert(observed().calls > 0);
  assert.equal(await readFile(retained, 'utf8'), 'initial');
}));

test('legacy creating read keeps its existing hardlink acceptance while optional read refuses', async () => fixture('legacy', async f => {
  await link(f.path, join(f.root, 'legacy-link-retained.json'));
  assert.equal(await f.state.read('machine-capacity', 'policy.json'), 'legacy');
  await assert.rejects(f.state.readExisting('machine-capacity', 'policy.json'), /multiple links/);
  const before = await f.state.read('legacy-creating-namespace', 'missing.json');
  assert.equal(before, undefined, 'Legacy creating read still creates an absent namespace and returns undefined');
  await assert.rejects(f.state.readExisting('legacy-creating-namespace', 'missing.json'), /Optional protected-state directory has no record/);
}));
