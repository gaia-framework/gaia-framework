import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { withLease } from '../code/Lease.js';

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-code-lease-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 3 }));
  return join(directory, 'grants.json.example.lock');
}

async function expectBusy(lock: string) {
  const aborted = AbortSignal.timeout(150);
  await assert.rejects(withLease(lock, aborted, async () => assert.fail('Busy lease taken')), {
    name: 'AbortError',
  });
}

test('a stopped worker releases its Code lease to exactly one contender at a time', async (t) => {
  const lock = await fixture(t);
  const source = new URL('../code/Lease.js', import.meta.url).href;
  const script = `
    import { withLease } from ${JSON.stringify(source)};
    await withLease(process.argv[1], undefined, async () => {
      process.stdout.write("ready");
      await new Promise(() => setInterval(() => {}, 1000));
    });
  `;
  const worker = spawn(process.execPath, ['--input-type=module', '-e', script, lock], { windowsHide: true });
  const closed = once(worker, 'close');
  t.after(() => { if (worker.exitCode === null && worker.signalCode === null) worker.kill(); });
  const ready = await Promise.race([once(worker.stdout, 'data'), closed]);
  assert.equal(String(ready[0]), 'ready');
  await expectBusy(lock);
  worker.kill('SIGKILL');
  await closed;

  let active = 0;
  const results = await Promise.all(Array.from({ length: 6 }, (_, index) => withLease(lock, undefined, async () => {
    active++;
    assert.equal(active, 1);
    await delay(15);
    active--;
    return index;
  })));
  assert.deepEqual(results, [0, 1, 2, 3, 4, 5]);
  await assert.rejects(readdir(lock), { code: 'ENOENT' });
});

test('anonymous and unrecognized owners stay locked, even after an interrupted wait', async (t) => {
  const lock = await fixture(t);
  await writeFile(lock, '');
  await expectBusy(lock);
  assert.equal(await readFile(lock, 'utf8'), '');
  await mkdir(lock + '.nonce');
  await expectBusy(lock + '.nonce');
  await writeFile(join(lock + '.nonce', 'unknown'), '');
  await expectBusy(lock + '.nonce');
  assert.deepEqual(await readdir(lock + '.nonce'), ['unknown']);
});

test('a failed operation releases its lease for the next grant edit', async (t) => {
  const lock = await fixture(t);
  await assert.rejects(withLease(lock, undefined, async () => { throw new Error('interrupted'); }), /interrupted/);
  assert.equal(await withLease(lock, undefined, async () => 'ready'), 'ready');
});
