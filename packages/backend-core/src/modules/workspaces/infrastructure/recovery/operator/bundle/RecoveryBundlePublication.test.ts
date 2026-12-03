import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import {
  appendFile,
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  writeFile,
  type FileHandle
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  sealRecoveryBundle,
  verifyRecoveryBundle,
  type RecoveryBundleIdentity,
  type RecoveryComponent
} from './RecoveryBundle.js';

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-recovery-publication-'));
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
      name === 'blob-data' ? Buffer.alloc(200_000, 42) : 'SYNTHETIC_PRIVATE_CAPTURE_' + name,
      { mode: 0o600 }
    );
  }
  const capture = {
    ...identity,
    components,
    capturedAt: '2026-10-26T00:00:00.000Z',
    applicationVersion: '5.8.0',
    machineProtocolVersion: '1',
    externalPrerequisites: ['SYNTHETIC_FENCE_NOT_ESTABLISHED', 'SYNTHETIC_ESCROW_NOT_ESTABLISHED']
  };
  const handle = await open(components['machine-data'], 'r'),
    prototype = Object.getPrototypeOf(handle) as FileHandle;
  await handle.close();

  return {
    directory,
    capture,
    identity,
    destination: join(directory, identity.backupId + '.gaia-recovery'),
    key: randomBytes(32),
    prototype
  };
}
type Owned = Awaited<ReturnType<typeof fixture>>;
async function retained(context: TestContext, action: (owned: Owned) => Promise<void>) {
  const owned = await fixture();
  try {
    await action(owned);
  } finally {
    context.mock.restoreAll();
    console.log(
      JSON.stringify({ kind: 'recovery-publication-synthetic-attempt', directory: owned.directory, retained: true })
    );
  }
}

async function partialPath(owned: Owned): Promise<string> {
  const names = (await readdir(owned.directory)).filter((name) =>
    name.startsWith(owned.identity.backupId + '.gaia-recovery.partial-')
  );
  assert.equal(names.length, 1);
  return join(owned.directory, names[0]);
}

function afterCiphertextSync(
  context: TestContext,
  owned: Owned,
  action: (file: FileHandle, path: string) => Promise<void>
) {
  const original = owned.prototype.sync;
  let called = false;
  context.mock.method(owned.prototype, 'sync', async function (this: FileHandle) {
    await original.call(this);
    if (!called && (await this.stat()).isFile()) {
      called = true;
      await action(this, await partialPath(owned));
    }
  });
  return () => called;
}

function afterLinkedDirectorySync(context: TestContext, owned: Owned, action: (path: string) => Promise<void>) {
  const original = owned.prototype.sync;
  let called = false;
  context.mock.method(owned.prototype, 'sync', async function (this: FileHandle) {
    await original.call(this);
    if (!called && (await this.stat()).isDirectory()) {
      called = true;
      await action(await partialPath(owned));
    }
  });
  return () => called;
}

test('successful publication keeps the exact written inode and ciphertext bytes, final single link and unchanged v1 manifest', async (context) =>
  retained(context, async (owned) => {
    let written: Stats | undefined, ciphertext: Buffer | undefined;
    const changed = afterCiphertextSync(context, owned, async (file, path) => {
      written = await file.stat();
      ciphertext = await readFile(path);
    });
    const manifest = await sealRecoveryBundle(owned),
      info = await lstat(owned.destination);
    assert(changed());
    assert(written);
    assert(ciphertext);
    assert.equal(info.dev, written.dev);
    assert.equal(info.ino, written.ino);
    assert.equal(info.nlink, 1);
    assert.deepEqual(await readFile(owned.destination), ciphertext);
    assert.deepEqual(
      await verifyRecoveryBundle({ path: owned.destination, key: owned.key, expected: owned.identity }),
      manifest
    );
    assert.equal(
      (await readdir(owned.directory)).some((name) => name.includes('.partial-')),
      false
    );
    assert.equal(ciphertext.includes(Buffer.from('SYNTHETIC_PRIVATE_CAPTURE_')), false);
  }));

test('partial pathname replacement after ciphertext flush refuses before publishing and retains the foreign path', async (context) =>
  retained(context, async (owned) => {
    let replaced: string | undefined;
    const changed = afterCiphertextSync(context, owned, async (_file, path) => {
      replaced = path;
      await rename(path, join(owned.directory, 'retained-written-ciphertext'));
      await writeFile(path, 'SYNTHETIC_FOREIGN_PARTIAL', { mode: 0o600 });
    });
    await assert.rejects(sealRecoveryBundle(owned), /publication file binding changed/);
    assert(changed());
    assert(replaced);
    assert.equal(await readFile(replaced, 'utf8'), 'SYNTHETIC_FOREIGN_PARTIAL');
    await assert.rejects(lstat(owned.destination), { code: 'ENOENT' });
  }));

test('ciphertext growth after flush cannot return a successful manifest for different bytes', async (context) =>
  retained(context, async (owned) => {
    const changed = afterCiphertextSync(context, owned, async (_file, path) => {
      await appendFile(path, 'SYNTHETIC_EXTRA_CIPHERTEXT');
    });
    await assert.rejects(sealRecoveryBundle(owned), /ciphertext identity or length changed/);
    assert(changed());
    await assert.rejects(lstat(owned.destination), { code: 'ENOENT' });
    assert((await readFile(await partialPath(owned))).includes(Buffer.from('SYNTHETIC_EXTRA_CIPHERTEXT')));
  }));

test('unexpected ciphertext hard link refuses the first publication transition and retains both names', async (context) =>
  retained(context, async (owned) => {
    const changed = afterCiphertextSync(context, owned, async (_file, path) => {
      await link(path, join(owned.directory, 'foreign-extra-link'));
    });
    await assert.rejects(sealRecoveryBundle(owned), /publication file binding changed/);
    assert(changed());
    assert.equal((await lstat(await partialPath(owned))).nlink, 2);
    assert.equal((await lstat(join(owned.directory, 'foreign-extra-link'))).nlink, 2);
    await assert.rejects(lstat(owned.destination), { code: 'ENOENT' });
  }));

test(
  'linked partial replacement is detected before unlink and its foreign bytes are retained',
  { skip: process.platform === 'win32' },
  async (context) =>
    retained(context, async (owned) => {
      let replaced: string | undefined;
      const changed = afterLinkedDirectorySync(context, owned, async (path) => {
        replaced = path;
        await rename(path, join(owned.directory, 'retained-linked-ciphertext'));
        await writeFile(path, 'SYNTHETIC_FOREIGN_LINKED_PARTIAL', { mode: 0o600 });
      });
      await assert.rejects(sealRecoveryBundle(owned), /publication file binding changed/);
      assert(changed());
      assert(replaced);
      assert.equal(await readFile(replaced, 'utf8'), 'SYNTHETIC_FOREIGN_LINKED_PARTIAL');
      assert.deepEqual(
        await readFile(owned.destination),
        await readFile(join(owned.directory, 'retained-linked-ciphertext'))
      );
    })
);

test(
  'linked destination replacement is retained as an uncertain failed publication without deleting its partial',
  { skip: process.platform === 'win32' },
  async (context) =>
    retained(context, async (owned) => {
      const changed = afterLinkedDirectorySync(context, owned, async () => {
        await rename(owned.destination, join(owned.directory, 'retained-original-final'));
        await writeFile(owned.destination, 'SYNTHETIC_FOREIGN_FINAL', { mode: 0o600 });
      });
      await assert.rejects(sealRecoveryBundle(owned), /publication file binding changed/);
      assert(changed());
      assert.equal(await readFile(owned.destination, 'utf8'), 'SYNTHETIC_FOREIGN_FINAL');
      assert.deepEqual(
        await readFile(await partialPath(owned)),
        await readFile(join(owned.directory, 'retained-original-final'))
      );
    })
);

test(
  'replaced canonical parent refuses instead of publishing through a new same-name directory',
  { skip: process.platform === 'win32' },
  async (context) =>
    retained(context, async (owned) => {
      let retainedDirectory: string | undefined;
      const changed = afterCiphertextSync(context, owned, async (_file, path) => {
        retainedDirectory = owned.directory + '.retained-original';
        await rename(owned.directory, retainedDirectory);
        await mkdir(owned.directory, { mode: 0o700 });
        await writeFile(join(owned.directory, basename(path)), 'SYNTHETIC_FOREIGN_PARENT', { mode: 0o600 });
      });
      await assert.rejects(sealRecoveryBundle(owned), /publication parent identity changed/);
      assert(changed());
      assert(retainedDirectory);
      assert((await readdir(retainedDirectory)).some((name) => name.includes('.partial-')));
      assert.equal(await readFile(await partialPath(owned), 'utf8'), 'SYNTHETIC_FOREIGN_PARENT');
      await assert.rejects(lstat(owned.destination), { code: 'ENOENT' });
    })
);

test(
  'broadened parent during publication refuses without publication or permission repair',
  { skip: process.platform === 'win32' },
  async (context) =>
    retained(context, async (owned) => {
      const changed = afterCiphertextSync(context, owned, async () => {
        await chmod(owned.directory, 0o755);
      });
      await assert.rejects(sealRecoveryBundle(owned), /directory must be private/);
      assert(changed());
      assert.equal((await lstat(owned.directory)).mode & 0o777, 0o755);
      await assert.rejects(lstat(owned.destination), { code: 'ENOENT' });
    })
);

test('existing final remains exact and an encrypted partial survives exclusive-link refusal', async (context) =>
  retained(context, async (owned) => {
    await writeFile(owned.destination, 'SYNTHETIC_EXISTING_FINAL', { mode: 0o600 });
    await assert.rejects(sealRecoveryBundle(owned), { code: 'EEXIST' });
    assert.equal(await readFile(owned.destination, 'utf8'), 'SYNTHETIC_EXISTING_FINAL');
    assert((await readFile(await partialPath(owned))).subarray(0, 8).equals(Buffer.from('GAIARCV1')));
  }));

test(
  'Windows denies renaming the held publication parent and retains its original directory and ciphertext partial',
  { skip: process.platform !== 'win32' },
  async (context) =>
    retained(context, async (owned) => {
      const directoryBefore = await lstat(owned.directory),
        refusedTarget = owned.directory + '.retained-windows-rename-target';
      let written: Stats | undefined, ciphertext: Buffer | undefined, partial: string | undefined;
      const attempted = afterCiphertextSync(context, owned, async (file, path) => {
        written = await file.stat();
        ciphertext = await readFile(path);
        partial = path;
        await rename(owned.directory, refusedTarget);
      });
      await assert.rejects(sealRecoveryBundle(owned), {
        code: /^(EPERM|EBUSY)$/,
        syscall: 'rename',
        path: owned.directory,
        dest: refusedTarget
      });
      assert(attempted());
      assert(written);
      assert(ciphertext);
      assert(partial);
      const directoryAfter = await lstat(owned.directory),
        retainedPartial = await lstat(partial);
      assert(directoryAfter.isDirectory());
      assert.equal(directoryAfter.dev, directoryBefore.dev);
      assert.equal(directoryAfter.ino, directoryBefore.ino);
      assert.equal(directoryAfter.mode, directoryBefore.mode);
      assert.equal(directoryAfter.nlink, directoryBefore.nlink);
      assert(retainedPartial.isFile());
      assert.equal(retainedPartial.dev, written.dev);
      assert.equal(retainedPartial.ino, written.ino);
      assert.equal(retainedPartial.size, written.size);
      assert.equal(retainedPartial.nlink, 1);
      assert.deepEqual(await readFile(partial), ciphertext);
      assert(ciphertext.subarray(0, 8).equals(Buffer.from('GAIARCV1')));
      await assert.rejects(lstat(owned.destination), { code: 'ENOENT' });
      await assert.rejects(lstat(refusedTarget), { code: 'ENOENT' });
    })
);
