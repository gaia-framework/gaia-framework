import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rename, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeReadOnlySoftwareObservation, assertNoNativeReadOnlySoftwareObservation } from './NativeReadOnlySoftwareObservation.js';

async function fixture(run: (path: string, verify: () => Promise<void>, count: () => number) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'gaia-readonly-software-')), path = join(root, 'software.js');
  const original = 'export const value = 1;\n', expected = createHash('sha256').update(original).digest('hex');
  await writeFile(path, original); let checks = 0;
  const verify = async () => { checks++; assert.equal(createHash('sha256').update(await readFile(path)).digest('hex'), expected); };
  try { await run(path, verify, () => checks); } finally { await rm(root, { recursive: true, force: true }); }
}

test('read-only collector verifies full software twice, blocks effects and revokes its loan before post-validation', async () => {
  await fixture(async (_path, verify, count) => {
    const owner = {}, foreign = {}; let retained: NativeReadOnlySoftwareObservation | undefined;
    const result = await NativeReadOnlySoftwareObservation.collect(owner, async () => {
      assertNoNativeReadOnlySoftwareObservation();
      if (retained) assert.throws(() => retained!.assert(owner));
      await verify();
    }, async observation => {
      retained = observation;
      for (let i = 0; i < 30; i++) observation.assert(owner);
      assert.throws(() => observation.assert(foreign));
      assert.throws(() => assertNoNativeReadOnlySoftwareObservation());
      return { readOnlyData: true };
    });
    assert.deepEqual(result, { readOnlyData: true }); assert.equal(count(), 2);
    assert.throws(() => retained!.assert(owner)); assertNoNativeReadOnlySoftwareObservation();
    assert.throws(() => Object.create(NativeReadOnlySoftwareObservation.prototype).assert(owner));
  });
});

test('in-place source mutation with restored mtime cannot escape the full post-boundary', async () => {
  await fixture(async (path, verify) => {
    const owner = {}, before = await stat(path); let retained: NativeReadOnlySoftwareObservation | undefined, escaped = false;
    await assert.rejects(NativeReadOnlySoftwareObservation.collect(owner, verify, async observation => {
      retained = observation;
      await writeFile(path, 'export const value = 2;\n'); await utimes(path, before.atime, before.mtime);
      return { plausibleButUnpublished: true };
    }).then(value => { escaped = true; return value; }));
    assert.equal(escaped, false); assert.throws(() => retained!.assert(owner));
    assert.throws(() => NativeReadOnlySoftwareObservation.assertOwner(owner)); assertNoNativeReadOnlySoftwareObservation();
  });
});

test('path replacement fails the post-boundary and a throwing collector leaks no token or effect exclusion', async () => {
  await fixture(async (path, verify) => {
    const owner = {}; let retained: NativeReadOnlySoftwareObservation | undefined;
    await assert.rejects(NativeReadOnlySoftwareObservation.collect(owner, verify, async observation => {
      retained = observation;
      await writeFile(path + '.replacement', 'replaced source'); await rename(path + '.replacement', path);
      return 'must not publish';
    }));
    assert.throws(() => retained!.assert(owner)); assertNoNativeReadOnlySoftwareObservation();
    const other = {};
    await assert.rejects(NativeReadOnlySoftwareObservation.collect(other, async () => {}, async observation => {
      retained = observation; throw new Error('original collector failed');
    }), /original collector failed/);
    assert.throws(() => retained!.assert(other)); assert.throws(() => NativeReadOnlySoftwareObservation.assertOwner(other));
    assertNoNativeReadOnlySoftwareObservation();
  });
});

test('independent collectors and effects coexist without sharing tokens or poisoning another loan', async () => {
  const owner = {}, second = {}; let release!: () => void, entered!: () => void;
  let retained: NativeReadOnlySoftwareObservation | undefined;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const first = NativeReadOnlySoftwareObservation.collect(owner, async () => {
    assertNoNativeReadOnlySoftwareObservation();
  }, async observation => {
    retained = observation; entered(); await blocked; observation.assert(owner); return 'original';
  });
  await ready;
  // This independent async chain may retain its original full/effect boundary.
  assertNoNativeReadOnlySoftwareObservation();
  assert.throws(() => retained!.assert(owner));
  await assert.rejects(NativeReadOnlySoftwareObservation.collect(second, async () => {}, async observation => {
    observation.assert(second); assert.throws(() => retained!.assert(owner));
    throw new Error('independent failure');
  }), /independent failure/);
  NativeReadOnlySoftwareObservation.assertOwner(owner);
  const third = {};
  assert.equal(await NativeReadOnlySoftwareObservation.collect(third, async () => {}, async observation => {
    observation.assert(third); return 'independent success';
  }), 'independent success');
  release(); assert.equal(await first, 'original'); assertNoNativeReadOnlySoftwareObservation();
});

test('same-loan overlap fails closed only on that loan, and entry failure exposes no audit', async () => {
  const owner = {}; let release!: () => void, entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const first = NativeReadOnlySoftwareObservation.collect(owner, async () => {}, async observation => {
    entered(); await blocked; observation.assert(owner);
  });
  // Attach rejection before resolving the original collector.
  const refused = assert.rejects(first, /observation failed/);
  await ready;
  await assert.rejects(NativeReadOnlySoftwareObservation.collect(owner, async () => {}, async () => 'rebound'), /already owns/);
  release(); await refused;
  let enteredCollector = false;
  await assert.rejects(NativeReadOnlySoftwareObservation.collect({}, async () => { throw new Error('entry refused'); }, async () => { enteredCollector = true; }));
  assert.equal(enteredCollector, false); assertNoNativeReadOnlySoftwareObservation();
});

test('a detached async child retains a revoked read-only context and cannot become an effect', async () => {
  const owner = {}; let release!: () => void, child!: Promise<void>;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  await NativeReadOnlySoftwareObservation.collect(owner, async () => {}, async observation => {
    child = (async () => {
      await blocked;
      assert.throws(() => observation.assert(owner));
      assert.throws(() => assertNoNativeReadOnlySoftwareObservation());
    })();
  });
  assertNoNativeReadOnlySoftwareObservation(); release(); await child;
});
