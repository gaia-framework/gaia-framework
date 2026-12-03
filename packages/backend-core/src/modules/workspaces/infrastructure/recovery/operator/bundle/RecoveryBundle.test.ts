import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fstatSync, type BigIntStats } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  appendFile,
  copyFile,
  lstat,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
  type FileHandle
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  planRecoveryBundleRetention,
  sealRecoveryBundle,
  verifyRecoveryBundle,
  type RecoveryBundleIdentity,
  type RecoveryComponent
} from './RecoveryBundle.js';

function matchesFile(handle: FileHandle, expected: BigIntStats): boolean {
  const actual = fstatSync(handle.fd, { bigint: true });
  return actual.dev === expected.dev && actual.ino === expected.ino;
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-recovery-bundle-'));
  const identity: RecoveryBundleIdentity = {
    backupId: randomUUID(),
    machineId: randomUUID(),
    computerId: randomUUID(),
    assignmentGeneration: 7
  };
  const components = {} as Record<RecoveryComponent, string>;
  for (const name of ['machine-data', 'application-database', 'redis-data', 'backend-config', 'blob-data'] as const) {
    components[name] = join(directory, name);
    await writeFile(
      components[name],
      name === 'blob-data' ? Buffer.alloc(200_000, 42) : 'PRIVATE_CAPTURE_VALUE_' + name,
      { mode: 0o600 }
    );
  }
  const capture = {
    ...identity,
    components,
    capturedAt: '2026-10-25T12:00:00.000Z',
    applicationVersion: '5.8.0',
    machineProtocolVersion: '1',
    externalPrerequisites: [
      'PostgreSQL global roles',
      'Docker daemon mount identity',
      'Externally escrowed encryption key'
    ]
  };
  const key = randomBytes(32),
    destination = join(directory, identity.backupId + '.gaia-recovery');

  return {
    directory,
    identity,
    capture,
    key,
    destination,
    close: () => rm(directory, { recursive: true, force: true })
  };
}

test('seals all captures and private metadata; verifies chunks and checksums without plaintext extraction', async () => {
  const owned = await fixture();
  try {
    const manifest = await sealRecoveryBundle(owned);
    assert.deepEqual(
      await verifyRecoveryBundle({ path: owned.destination, key: owned.key, expected: owned.identity }),
      manifest
    );
    assert.equal(manifest.components.length, 5);
    const encrypted = await readFile(owned.destination);
    for (const secret of [
      'PRIVATE_CAPTURE_VALUE',
      owned.identity.machineId,
      owned.capture.externalPrerequisites[0],
      'machine-data'
    ]) {
      assert.equal(encrypted.includes(Buffer.from(secret)), false);
    }
    assert.equal((await readdir(owned.directory)).filter((name) => name.includes('.partial-')).length, 0);
    assert.equal((await readdir(owned.directory)).length, 6, 'Verification must not extract plaintext files');
  } finally {
    await owned.close();
  }
});

test('empty components and a manifest split across chunks still verify', async () => {
  const owned = await fixture();
  try {
    for (const path of Object.values(owned.capture.components)) await writeFile(path, '');
    owned.capture.externalPrerequisites = Array.from(
      { length: 64 },
      (_, index) => 'Prerequisite ' + index + ': ' + 'x'.repeat(950)
    );
    const manifest = await sealRecoveryBundle(owned);
    assert.deepEqual(
      await verifyRecoveryBundle({ path: owned.destination, key: owned.key, expected: owned.identity }),
      manifest
    );
  } finally {
    await owned.close();
  }
});

test('wrong key, corruption, truncation, appended data and unsupported envelope version refuse', async () => {
  const owned = await fixture();
  try {
    await sealRecoveryBundle(owned);
    await assert.rejects(
      verifyRecoveryBundle({ path: owned.destination, key: randomBytes(32), expected: owned.identity }),
      /authentication/
    );
    const original = await readFile(owned.destination);
    const corrupt = Buffer.from(original);
    corrupt[Math.floor(corrupt.length / 2)] ^= 1;
    const unsupported = Buffer.from(original);
    unsupported[7] = 50;
    for (const [name, bytes] of [
      ['corrupt', corrupt],
      ['truncated', original.subarray(0, original.length - 7)],
      ['appended', Buffer.concat([original, Buffer.from('extra')])],
      ['version', unsupported]
    ] as const) {
      const path = join(owned.directory, name);
      await writeFile(path, bytes, { mode: 0o600 });
      await assert.rejects(verifyRecoveryBundle({ path, key: owned.key, expected: owned.identity }));
    }
  } finally {
    await owned.close();
  }
});

test('complete ciphertext in a retained partial is never a committed bundle', async () => {
  const owned = await fixture();
  try {
    await sealRecoveryBundle(owned);
    const path = owned.destination + '.partial-' + randomUUID();
    await copyFile(owned.destination, path);
    await assert.rejects(verifyRecoveryBundle({ path, key: owned.key, expected: owned.identity }), /Incomplete/);
    assert.deepEqual(await readFile(path), await readFile(owned.destination));
  } finally {
    await owned.close();
  }
});

test('ordinary partial-history parent and basename are valid; actual generated partial names refuse before writing', async () => {
  const owned = await fixture();
  try {
    const directory = await mkdtemp(join(owned.directory, '.partial-history-'));
    const destination = join(directory, 'backup.partial-history');
    const manifest = await sealRecoveryBundle({ ...owned, destination });
    assert.deepEqual(
      await verifyRecoveryBundle({ path: destination, key: owned.key, expected: owned.identity }),
      manifest
    );
    const reserved = join(directory, 'backup.partial-' + randomUUID());
    await assert.rejects(sealRecoveryBundle({ ...owned, destination: reserved }), /reserved partial name/);
    assert.deepEqual(await readdir(directory), ['backup.partial-history']);
  } finally {
    await owned.close();
  }
});

for (const mutation of ['append', 'replace'] as const) {
  test(`verification refuses a bundle ${mutation} after reading its original envelope`, async (context) => {
    const owned = await fixture();
    try {
      await sealRecoveryBundle(owned);
      const handle = await open(owned.destination, 'r');
      const prototype = Object.getPrototypeOf(handle) as FileHandle;
      const verified = await handle.stat({ bigint: true });
      await handle.close();
      const createReadStream = prototype.createReadStream;
      let changed = false;
      context.mock.method(
        prototype,
        'createReadStream',
        function (this: FileHandle, options: Parameters<FileHandle['createReadStream']>[0]) {
          const stream = createReadStream.call(this, options);
          if (!matchesFile(this, verified)) return stream;
          const iterate = stream[Symbol.asyncIterator].bind(stream);
          stream[Symbol.asyncIterator] = async function* () {
            for await (const bytes of { [Symbol.asyncIterator]: iterate }) {
              if (!changed) {
                changed = true;
                if (mutation === 'append') await appendFile(owned.destination, 'unverified-tail');
                else {
                  await rename(owned.destination, owned.destination + '.original');
                  await writeFile(owned.destination, await readFile(owned.destination + '.original'), { mode: 0o600 });
                }
              }
              yield bytes;
            }
            return undefined;
          };
          return stream;
        }
      );
      await assert.rejects(
        verifyRecoveryBundle({ path: owned.destination, key: owned.key, expected: owned.identity }),
        /changed during verification/
      );
      assert.equal(changed, true);
    } finally {
      context.mock.restoreAll();
      await owned.close();
    }
  });
}

test('Linux FIFO inputs refuse within a bounded child process', { skip: process.platform !== 'linux' }, async () => {
  const owned = await fixture();
  try {
    const fifo = join(owned.directory, 'capture-fifo');
    const made = spawnSync('/usr/bin/mkfifo', ['-m', '600', fifo], { timeout: 2000 });
    assert.equal(made.status, 0, made.error?.message);
    const source = import.meta.url.endsWith('.ts');
    const module = new URL(source ? './RecoveryBundle.ts' : './RecoveryBundle.js', import.meta.url);
    const code = `import { verifyRecoveryBundle } from ${JSON.stringify(module.href)};
      try {
        await verifyRecoveryBundle({ path: process.env.GAIA_TEST_FIFO_PATH, key: new Uint8Array(32),
          expected: { backupId: '', machineId: '', computerId: '', assignmentGeneration: 1 } });
        process.exitCode = 1;
      } catch (error) { process.stdout.write(error.message); }`;
    const loader = source ? ['--import', 'tsx'] : [];
    const checked = spawnSync(process.execPath, [...loader, '--input-type=module', '-e', code], {
      timeout: 2000,
      encoding: 'utf8',
      env: { ...process.env, GAIA_TEST_FIFO_PATH: fifo }
    });
    assert.equal(checked.error, undefined, checked.error?.message);
    assert.equal(checked.status, 0, checked.stderr);
    assert.match(checked.stdout, /single-link regular file/);
  } finally {
    await owned.close();
  }
});

test('failure flushing ciphertext retains the encrypted attempt without publishing a destination', async (context) => {
  const owned = await fixture();
  const unrelated = await open(join(owned.directory, 'independent-write'), 'wx', 0o600);
  try {
    const attempt = new AsyncLocalStorage<true>();
    const prototype = Object.getPrototypeOf(unrelated) as FileHandle;
    const sync = prototype.sync;
    context.mock.method(prototype, 'sync', async function (this: FileHandle) {
      if (attempt.getStore()) {
        const partial = (await readdir(owned.directory)).find((name) =>
          name.startsWith(owned.identity.backupId + '.gaia-recovery.partial-')
        );
        if (partial && matchesFile(this, await lstat(join(owned.directory, partial), { bigint: true }))) {
          throw new Error('Synthetic ciphertext flush failure');
        }
      }
      return sync.call(this);
    });
    await unrelated.writeFile('independent write');
    const [seal, other] = await Promise.allSettled([
      attempt.run(true, () => sealRecoveryBundle(owned)),
      unrelated.sync()
    ]);
    assert.equal(other.status, 'fulfilled', 'An independent file must still flush while the fault is active');
    assert.ok(seal.status === 'rejected' && seal.reason instanceof Error);
    assert.match(seal.reason.message, /Synthetic ciphertext flush failure/);
    const names = await readdir(owned.directory);
    assert.equal(names.includes(owned.identity.backupId + '.gaia-recovery'), false);
    const partials = names.filter((name) => name.includes('.partial-'));
    assert.equal(partials.length, 1);
    assert.equal(
      (await readFile(join(owned.directory, partials[0]))).includes(Buffer.from('PRIVATE_CAPTURE_VALUE')),
      false
    );
  } finally {
    context.mock.restoreAll();
    await unrelated.close();
    await owned.close();
  }
});

test(
  'POSIX final directory flush failure reports uncertainty and retains the published bundle',
  { skip: process.platform === 'win32' },
  async (context) => {
    const owned = await fixture();
    try {
      const handle = await open(owned.capture.components['machine-data'], 'r');
      const prototype = Object.getPrototypeOf(handle) as FileHandle;
      await handle.close();
      const sync = prototype.sync;
      const parent = await lstat(owned.directory, { bigint: true });
      let count = 0;
      context.mock.method(prototype, 'sync', async function (this: FileHandle) {
        if (matchesFile(this, parent) && ++count === 2) throw new Error('Synthetic final directory flush failure');
        await sync.call(this);
      });
      await assert.rejects(sealRecoveryBundle(owned), /Synthetic final directory flush failure/);
      assert.equal(count, 2);
      assert.equal((await readdir(owned.directory)).filter((name) => name.includes('.partial-')).length, 0);
      assert.equal(
        (await verifyRecoveryBundle({ path: owned.destination, key: owned.key, expected: owned.identity })).backupId,
        owned.identity.backupId
      );
    } finally {
      context.mock.restoreAll();
      await owned.close();
    }
  }
);

test('existing destination is retained byte for byte and failed publication retains encrypted partial', async () => {
  const owned = await fixture();
  try {
    await writeFile(owned.destination, 'EXISTING_BACKUP', { mode: 0o600 });
    await assert.rejects(sealRecoveryBundle(owned), (error: NodeJS.ErrnoException) => error.code === 'EEXIST');
    assert.equal(await readFile(owned.destination, 'utf8'), 'EXISTING_BACKUP');
    const partials = (await readdir(owned.directory)).filter((name) => name.includes('.partial-'));
    assert.equal(partials.length, 1);
    assert.equal(
      (await readFile(join(owned.directory, partials[0]))).includes(Buffer.from('PRIVATE_CAPTURE_VALUE')),
      false
    );
  } finally {
    await owned.close();
  }
});

test('trusted expected backup, machine, Computer and assignment must each match', async () => {
  const owned = await fixture();
  try {
    await sealRecoveryBundle(owned);
    for (const field of ['backupId', 'machineId', 'computerId', 'assignmentGeneration'] as const) {
      const expected = { ...owned.identity, [field]: field === 'assignmentGeneration' ? 8 : randomUUID() };
      await assert.rejects(
        verifyRecoveryBundle({ path: owned.destination, key: owned.key, expected }),
        /does not match/
      );
    }
  } finally {
    await owned.close();
  }
});

test('missing component, bad key, absent prerequisites and oversized manifest refuse before publication', async () => {
  const owned = await fixture();
  try {
    await assert.rejects(sealRecoveryBundle({ ...owned, key: randomBytes(31) }), /32-byte/);
    await assert.rejects(
      sealRecoveryBundle({ ...owned, capture: { ...owned.capture, externalPrerequisites: [] } }),
      /prerequisites/
    );
    await assert.rejects(
      sealRecoveryBundle({
        ...owned,
        capture: { ...owned.capture, externalPrerequisites: Array(64).fill('x'.repeat(1024)) }
      }),
      /too large/
    );
    await rm(owned.capture.components['redis-data']);
    await assert.rejects(sealRecoveryBundle(owned));
    assert.equal(
      (await readdir(owned.directory)).some((name) => name.endsWith('.gaia-recovery')),
      false
    );
  } finally {
    await owned.close();
  }
});

test('retention keeps newest backups per assignment, pins and all unlisted partials; produces no deletion', async () => {
  const owned = await fixture();
  try {
    const base = await sealRecoveryBundle(owned);
    const oldest = { ...base, backupId: randomUUID(), capturedAt: '2026-10-23T12:00:00.000Z' };
    const pinned = { ...base, backupId: randomUUID(), capturedAt: '2026-10-24T12:00:00.000Z' };
    const otherAssignment = { ...oldest, backupId: randomUUID(), assignmentGeneration: 6 };
    const plan = planRecoveryBundleRetention([base, oldest, pinned, otherAssignment], 1, [pinned.backupId]);
    assert.deepEqual(plan.eligibleForRemoval, [oldest.backupId]);
    assert.deepEqual(plan.retain, [base.backupId, pinned.backupId, otherAssignment.backupId].sort());
    assert.equal((await readFile(owned.destination)).length > 0, true);
    assert.throws(() => planRecoveryBundleRetention([base], 0, []), /at least one/);
    assert.throws(() => planRecoveryBundleRetention([base, base], 1, []), /Duplicate/);
  } finally {
    await owned.close();
  }
});
