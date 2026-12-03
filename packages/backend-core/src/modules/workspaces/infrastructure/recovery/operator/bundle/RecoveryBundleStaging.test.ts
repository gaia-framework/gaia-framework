import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  appendFile,
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  symlink,
  writeFile,
  type FileHandle
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  RecoveryStagingError,
  sealRecoveryBundle,
  stageRecoveryBundle,
  type RecoveryBundleIdentity,
  type RecoveryBundleManifest,
  type RecoveryComponent
} from './RecoveryBundle.js';

const linux = { skip: process.platform !== 'linux' };
const names = ['machine-data', 'application-database', 'redis-data', 'backend-config', 'blob-data'] as const;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
async function fixture(empty = false) {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-recovery-stage-'));
  const stagingParent = join(directory, 'quarantine');
  await mkdir(stagingParent, { mode: 0o700 });
  const identity: RecoveryBundleIdentity = {
    backupId: randomUUID(),
    machineId: randomUUID(),
    computerId: randomUUID(),
    assignmentGeneration: 7
  };
  const components = {} as Record<RecoveryComponent, string>;
  for (const name of names) {
    components[name] = join(directory, name + '.input');
    await writeFile(
      components[name],
      empty ? '' : name === 'blob-data' ? Buffer.alloc(200_000, 42) : 'SYNTHETIC_CAPTURE_' + name,
      { mode: 0o600 }
    );
  }
  const key = randomBytes(32),
    path = join(directory, 'sealed-bundle');
  const manifest = await sealRecoveryBundle({
    key,
    destination: path,
    capture: {
      ...identity,
      components,
      capturedAt: '2026-10-26T00:00:00.000Z',
      applicationVersion: '5.6.0',
      machineProtocolVersion: '1',
      externalPrerequisites: ['SYNTHETIC_EXTERNAL_FENCE_NOT_PROVEN', 'SYNTHETIC_KEY_ESCROW_NOT_PROVEN']
    }
  });
  const input = {
    path,
    key,
    expected: identity,
    expectedBundleSha256: digest(await readFile(path)),
    operationId: randomUUID(),
    stagingParent
  };

  return {
    directory,
    stagingParent,
    identity,
    components,
    key,
    path,
    manifest,
    input,
    stagePath: join(stagingParent, 'recovery-stage-' + input.operationId)
  };
}

async function noStage(owned: Awaited<ReturnType<typeof fixture>>) {
  assert.deepEqual(await readdir(owned.stagingParent), []);
}

async function noVerified(owned: Awaited<ReturnType<typeof fixture>>) {
  assert.equal((await readdir(owned.stagePath)).includes('verified-stage.json'), false);
  assert.equal(Number((await lstat(owned.stagePath)).mode & 0o077), 0);
}

function stagingFailure(directory: string) {
  return (error: unknown) =>
    error instanceof RecoveryStagingError &&
    error.stageDirectory === directory &&
    !('cause' in error) &&
    error.message === 'Recovery staging did not complete; retain the private attempt without admission';
}

async function filePrototype(path: string): Promise<FileHandle> {
  const handle = await open(path, 'r');
  const prototype = Object.getPrototypeOf(handle) as FileHandle;
  await handle.close();
  return prototype;
}

async function writeEnvelope(
  owned: Awaited<ReturnType<typeof fixture>>,
  manifest: RecoveryBundleManifest,
  payload: Buffer
) {
  const encoded = Buffer.from(JSON.stringify(manifest)),
    length = Buffer.alloc(4);
  length.writeUInt32BE(encoded.length);
  const header = Buffer.concat([Buffer.from('GAIARCV1'), randomBytes(12)]),
    cipher = createCipheriv('aes-256-gcm', owned.key, header.subarray(8));
  cipher.setAAD(header);
  const encrypted = Buffer.concat([
    header,
    cipher.update(Buffer.concat([length, encoded, payload])),
    cipher.final(),
    cipher.getAuthTag()
  ]);
  await writeFile(owned.path, encrypted, { mode: 0o600 });
  owned.input.expectedBundleSha256 = digest(encrypted);
}

test(
  'stages exact fixed captures only after authentication, with private files, exact bigint identities and unadmitted receipt',
  linux,
  async () => {
    const owned = await fixture(),
      staged = await stageRecoveryBundle(owned.input);
    assert.equal(staged.disposition, 'unadmitted');
    assert.equal(staged.operationId, owned.input.operationId);
    assert.equal(staged.bundleSha256, owned.input.expectedBundleSha256);
    assert.deepEqual(staged.manifest, owned.manifest);
    assert.deepEqual(
      await readdir(staged.directory).then((entries) => entries.sort()),
      [...names.map((name) => name + '.capture'), 'stage-preparation.json', 'verified-stage.json'].sort()
    );
    const directory = await lstat(staged.directory, { bigint: true });
    assert.deepEqual(staged.directoryIdentity, { device: directory.dev.toString(), inode: directory.ino.toString() });
    assert.equal(directory.mode & 0o077n, 0n);
    for (const entry of staged.components) {
      const bytes = await readFile(entry.path),
        info = await lstat(entry.path, { bigint: true });
      assert.deepEqual(bytes, await readFile(owned.components[entry.name]));
      assert.equal(digest(bytes), entry.sha256);
      assert.equal(entry.bytes, bytes.length);
      assert.equal(entry.device, info.dev.toString());
      assert.equal(entry.inode, info.ino.toString());
      assert.equal(info.nlink, 1n);
      assert.equal(info.mode & 0o077n, 0n);
    }
    const receipt = await readFile(staged.receiptPath);
    assert.deepEqual(JSON.parse(receipt.toString()), staged);
    assert.equal(receipt.includes(Buffer.from(owned.key.toString('hex'))), false);
    assert.equal(digest(await readFile(owned.path)), owned.input.expectedBundleSha256);
  }
);

test('zero-byte components produce all five exclusive empty private capture files', linux, async () => {
  const owned = await fixture(true),
    staged = await stageRecoveryBundle(owned.input);
  assert.equal(staged.components.length, 5);
  for (const entry of staged.components) {
    assert.equal(entry.bytes, 0);
    assert.equal((await readFile(entry.path)).length, 0);
  }
});

test('wrong key refuses before creating any staging directory or plaintext', linux, async () => {
  const owned = await fixture();
  await assert.rejects(stageRecoveryBundle({ ...owned.input, key: randomBytes(32) }), /authentication/);
  await noStage(owned);
});

test('trusted digest mismatch refuses even for an otherwise valid authenticated envelope', linux, async () => {
  const owned = await fixture();
  await assert.rejects(stageRecoveryBundle({ ...owned.input, expectedBundleSha256: '0'.repeat(64) }), /trusted plan/);
  await noStage(owned);
});

test('all four expected identity fields are checked before output', linux, async () => {
  const owned = await fixture();
  for (const field of ['backupId', 'machineId', 'computerId', 'assignmentGeneration'] as const) {
    const expected = { ...owned.identity, [field]: field === 'assignmentGeneration' ? 8 : randomUUID() };
    await assert.rejects(stageRecoveryBundle({ ...owned.input, expected }), /does not match/);
    await noStage(owned);
  }
});

test('operation path traversal and malformed trusted digest refuse before output', linux, async () => {
  const owned = await fixture();
  await assert.rejects(
    stageRecoveryBundle({ ...owned.input, operationId: '../existing-authority' }),
    /staging operation/
  );
  await assert.rejects(
    stageRecoveryBundle({ ...owned.input, expectedBundleSha256: 'UNTRUSTED_DIGEST' }),
    /digest is required/
  );
  await noStage(owned);
});

test('a valid GCM envelope with a wrong authenticated component checksum refuses before output', linux, async () => {
  const owned = await fixture(),
    manifest = structuredClone(owned.manifest);
  manifest.components[0].sha256 = '0'.repeat(64);
  await writeEnvelope(
    owned,
    manifest,
    Buffer.concat(await Promise.all(names.map((name) => readFile(owned.components[name]))))
  );
  await assert.rejects(stageRecoveryBundle(owned.input), /verification failed/);
  await noStage(owned);
});

test('a valid GCM envelope with truncated declared component payload refuses before output', linux, async () => {
  const owned = await fixture();
  await writeEnvelope(owned, owned.manifest, Buffer.alloc(0));
  await assert.rejects(stageRecoveryBundle(owned.input), /Truncated recovery payload/);
  await noStage(owned);
});

test('corrupt ciphertext with an updated expected outer digest still cannot create plaintext', linux, async () => {
  const owned = await fixture(),
    bytes = await readFile(owned.path);
  bytes[Math.floor(bytes.length / 2)] ^= 1;
  await writeFile(owned.path, bytes);
  owned.input.expectedBundleSha256 = digest(bytes);
  await assert.rejects(stageRecoveryBundle(owned.input), /verification failed/);
  await noStage(owned);
});

test('complete ciphertext with the reserved retained-partial basename refuses staging', linux, async () => {
  const owned = await fixture(),
    path = owned.path + '.partial-' + randomUUID();
  await copyFile(owned.path, path);
  await assert.rejects(stageRecoveryBundle({ ...owned.input, path }), /Incomplete recovery bundle/);
  await noStage(owned);
});

test('symlinked and multiply-linked source envelopes refuse without creating output', linux, async () => {
  const owned = await fixture(),
    alias = join(owned.directory, 'source-alias');
  await symlink(owned.path, alias);
  await assert.rejects(stageRecoveryBundle({ ...owned.input, path: alias }));
  await noStage(owned);
  await link(owned.path, join(owned.directory, 'source-hardlink'));
  await assert.rejects(stageRecoveryBundle(owned.input), /single-link/);
  await noStage(owned);
});

test('broad staging-parent or source permissions refuse before plaintext', linux, async () => {
  const owned = await fixture();
  await chmod(owned.stagingParent, 0o755);
  await assert.rejects(stageRecoveryBundle(owned.input), /directory must be private/);
  await noStage(owned);
  await chmod(owned.stagingParent, 0o700);
  await chmod(owned.path, 0o644);
  await assert.rejects(stageRecoveryBundle(owned.input), /input must be private/);
  await noStage(owned);
});

test(
  'an already used staging operation refuses and retains the complete first stage byte for byte',
  linux,
  async () => {
    const owned = await fixture(),
      first = await stageRecoveryBundle(owned.input),
      prior = await readFile(first.receiptPath);
    await assert.rejects(stageRecoveryBundle(owned.input), { code: 'EEXIST' });
    assert.deepEqual(await readFile(first.receiptPath), prior);
    assert.equal((await readdir(owned.stagingParent)).length, 1);
  }
);

for (const mutation of ['append', 'replace'] as const) {
  test(
    `same opened bundle refuses ${mutation} during the second pass and retains private unverified plaintext`,
    linux,
    async (context) => {
      const owned = await fixture(),
        prototype = await filePrototype(owned.path),
        original = prototype.createReadStream;
      let streams = 0,
        changed = false;
      context.mock.method(
        prototype,
        'createReadStream',
        function (this: FileHandle, options: Parameters<FileHandle['createReadStream']>[0]) {
          const stream = original.call(this, options);
          if (++streams !== 2) return stream;
          const iterate = stream[Symbol.asyncIterator].bind(stream);
          stream[Symbol.asyncIterator] = async function* () {
            for await (const bytes of { [Symbol.asyncIterator]: iterate }) {
              if (!changed) {
                changed = true;
                if (mutation === 'append') await appendFile(owned.path, 'UNVERIFIED_TAIL');
                else {
                  await rename(owned.path, owned.path + '.retained-original');
                  await writeFile(owned.path, await readFile(owned.path + '.retained-original'), { mode: 0o600 });
                }
              }
              yield bytes;
            }
            return undefined;
          };
          return stream;
        }
      );
      try {
        await assert.rejects(stageRecoveryBundle(owned.input), stagingFailure(owned.stagePath));
        assert.equal(changed, true);
        assert.equal(streams, 2);
        await noVerified(owned);
      } finally {
        context.mock.restoreAll();
      }
    }
  );
}

async function componentSyncHook(
  context: TestContext,
  owned: Awaited<ReturnType<typeof fixture>>,
  change: () => Promise<void>
) {
  const prototype = await filePrototype(owned.path),
    sync = prototype.sync;
  const bytes = (await lstat(owned.components['machine-data'])).size;
  let changed = false;
  context.mock.method(prototype, 'sync', async function (this: FileHandle) {
    const info = await this.stat();
    if (!changed && info.isFile() && info.size === bytes) {
      changed = true;
      await change();
    }
    return sync.call(this);
  });

  return () => changed;
}

test(
  'staged plaintext content changed before full comparison cannot obtain a verified receipt',
  linux,
  async (context) => {
    const owned = await fixture(),
      changed = await componentSyncHook(context, owned, async () => {
        const path = join(owned.stagePath, 'machine-data.capture');
        const bytes = await readFile(path);
        bytes[0] ^= 1;
        await writeFile(path, bytes);
      });
    try {
      await assert.rejects(stageRecoveryBundle(owned.input), stagingFailure(owned.stagePath));
      assert.equal(changed(), true);
      await noVerified(owned);
    } finally {
      context.mock.restoreAll();
    }
  }
);

test('same-byte staged path replacement is refused by exact opened inode binding', linux, async (context) => {
  const owned = await fixture(),
    changed = await componentSyncHook(context, owned, async () => {
      const path = join(owned.stagePath, 'machine-data.capture'),
        retained = join(owned.directory, 'machine-data.capture.retained-original');
      await rename(path, retained);
      await writeFile(path, await readFile(retained), { mode: 0o600 });
      assert.deepEqual(
        (await readdir(owned.stagePath)).sort(),
        [...names.map((name) => name + '.capture'), 'stage-preparation.json'].sort()
      );
    });
  try {
    await assert.rejects(stageRecoveryBundle(owned.input), stagingFailure(owned.stagePath));
    assert.equal(changed(), true);
    await noVerified(owned);
  } finally {
    context.mock.restoreAll();
  }
});

test('component flush failure retains the private attempt without a verified marker', linux, async (context) => {
  const owned = await fixture(),
    changed = await componentSyncHook(context, owned, async () => {
      throw new Error('SYNTHETIC_COMPONENT_FLUSH_FAILURE');
    });
  try {
    await assert.rejects(stageRecoveryBundle(owned.input), stagingFailure(owned.stagePath));
    assert.equal(changed(), true);
    await noVerified(owned);
  } finally {
    context.mock.restoreAll();
  }
});

test(
  'final directory flush failure remains failed even if the private unadmitted marker exists',
  linux,
  async (context) => {
    const owned = await fixture(),
      prototype = await filePrototype(owned.path),
      sync = prototype.sync;
    let stageSyncs = 0;
    context.mock.method(prototype, 'sync', async function (this: FileHandle) {
      const info = await this.stat();
      if (info.isDirectory()) {
        const stage = await lstat(owned.stagePath);
        if (info.dev === stage.dev && info.ino === stage.ino && ++stageSyncs === 2)
          throw new Error('SYNTHETIC_FINAL_DIRECTORY_FLUSH_FAILURE');
      }
      return sync.call(this);
    });
    try {
      await assert.rejects(stageRecoveryBundle(owned.input), stagingFailure(owned.stagePath));
      assert.equal(stageSyncs, 2);
      const receipt = JSON.parse(await readFile(join(owned.stagePath, 'verified-stage.json'), 'utf8'));
      assert.equal(receipt.disposition, 'unadmitted');
      assert.equal(receipt.kind, 'gaia-authenticated-recovery-stage');
    } finally {
      context.mock.restoreAll();
    }
  }
);

test(
  'component writes are awaited with bounded chunks before a verified marker is published',
  linux,
  async (context) => {
    const owned = await fixture(),
      prototype = await filePrototype(owned.path),
      write = prototype.writeFile;
    let pending = false,
      writes = 0;
    context.mock.method(
      prototype,
      'writeFile',
      async function (
        this: FileHandle,
        data: Parameters<FileHandle['writeFile']>[0],
        options?: Parameters<FileHandle['writeFile']>[1]
      ) {
        if (!Buffer.isBuffer(data)) return write.call(this, data, options);
        assert.equal(pending, false);
        pending = true;
        writes++;
        assert(data.length <= 32 * 1024);
        await new Promise<void>((resolve) => setImmediate(resolve));
        await write.call(this, data, options);
        pending = false;
      }
    );
    try {
      const staged = await stageRecoveryBundle(owned.input);
      assert.equal(pending, false);
      assert(writes >= 5);
      assert.equal(staged.disposition, 'unadmitted');
    } finally {
      context.mock.restoreAll();
    }
  }
);

test('unexpected quarantine membership refuses instead of certifying an altered stage', linux, async (context) => {
  const owned = await fixture(),
    changed = await componentSyncHook(context, owned, async () => {
      await writeFile(join(owned.stagePath, 'unknown-extra-file'), 'SYNTHETIC_UNDECLARED', { mode: 0o600 });
    });
  try {
    await assert.rejects(stageRecoveryBundle(owned.input), stagingFailure(owned.stagePath));
    assert.equal(changed(), true);
    await noVerified(owned);
  } finally {
    context.mock.restoreAll();
  }
});

test(
  'non-Linux plaintext staging refuses before any input path is touched',
  { skip: process.platform === 'linux' },
  async () => {
    await assert.rejects(
      stageRecoveryBundle({
        path: '/NOT_READ',
        key: new Uint8Array(32),
        expected: { backupId: '', machineId: '', computerId: '', assignmentGeneration: 1 },
        expectedBundleSha256: '0'.repeat(64),
        operationId: '',
        stagingParent: '/NOT_CREATED'
      }),
      /requires Linux private-directory enforcement/
    );
  }
);
