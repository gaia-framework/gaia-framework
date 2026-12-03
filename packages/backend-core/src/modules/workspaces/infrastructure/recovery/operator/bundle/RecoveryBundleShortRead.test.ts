import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, open, readFile, readdir, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  sealRecoveryBundle,
  stageRecoveryBundle,
  verifyRecoveryBundle,
  type RecoveryBundleIdentity,
  type RecoveryComponent
} from './RecoveryBundle.js';

type FramingRead = (
  this: FileHandle,
  buffer: Buffer,
  offset: number,
  length: number,
  position: number | null
) => Promise<{ bytesRead: number; buffer: Buffer }>;

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-recovery-framing-'));
  const identity: RecoveryBundleIdentity = {
    backupId: randomUUID(),
    machineId: randomUUID(),
    computerId: randomUUID(),
    assignmentGeneration: 7
  };
  const components = {} as Record<RecoveryComponent, string>;
  for (const name of ['machine-data', 'application-database', 'redis-data', 'backend-config', 'blob-data'] as const) {
    components[name] = join(directory, name);
    await writeFile(components[name], 'SYNTHETIC_' + name, { mode: 0o600 });
  }
  const capture = {
    ...identity,
    components,
    capturedAt: '2026-10-25T12:00:00.000Z',
    applicationVersion: '5.8.0',
    machineProtocolVersion: '1',
    externalPrerequisites: ['Synthetic quiesced cut', 'Independent test key custody']
  };
  const key = randomBytes(32),
    destination = join(directory, identity.backupId + '.gaia-recovery');
  const manifest = await sealRecoveryBundle({ capture, key, destination });
  const encrypted = await readFile(destination);
  const stagingParent = await mkdtemp(join(directory, 'unadmitted-'));
  const handle = await open(destination, 'r'),
    prototype = Object.getPrototypeOf(handle) as FileHandle;
  await handle.close();

  return {
    directory,
    identity,
    capture,
    key,
    destination,
    manifest,
    encrypted,
    stagingParent,
    prototype,
    stage: {
      path: destination,
      key,
      expected: identity,
      expectedBundleSha256: createHash('sha256').update(encrypted).digest('hex'),
      operationId: randomUUID(),
      stagingParent
    }
  };
}

for (const selected of ['header', 'tag', 'both'] as const) {
  test(
    'actual recovery verifier authenticates a legal sequence of positive short ' + selected + ' reads',
    async (context) => {
      const f = await fixture(),
        read: FramingRead = f.prototype.read,
        keyBefore = Buffer.from(f.key);
      let fragments = 0;
      context.mock.method(
        f.prototype,
        'read',
        async function (this: FileHandle, buffer: Buffer, offset: number, length: number, position: number | null) {
          const framing =
            (selected !== 'tag' && buffer.length === 20) || (selected !== 'header' && buffer.length === 16);
          if (framing && length > 3) fragments++;
          return read.call(this, buffer, offset, framing ? Math.min(length, 3) : length, position);
        }
      );
      try {
        assert.deepEqual(
          await verifyRecoveryBundle({ path: f.destination, key: f.key, expected: f.identity }),
          f.manifest
        );
        assert(fragments > 1);
        assert.deepEqual(f.key, keyBefore);
        assert.deepEqual(await readFile(f.destination), f.encrypted);
        assert.deepEqual(await readdir(f.stagingParent), [], 'Verification must not create plaintext');
      } finally {
        context.mock.restoreAll();
      }
      // Synthetic attempt and ciphertext deliberately retained; no old backup or key is deleted.
    }
  );
}

test('a zero read after partial header progress refuses immediately without a loop or plaintext output', async (context) => {
  const f = await fixture(),
    read: FramingRead = f.prototype.read;
  let headerCalls = 0;
  context.mock.method(
    f.prototype,
    'read',
    async function (this: FileHandle, buffer: Buffer, offset: number, length: number, position: number | null) {
      if (buffer.length === 20) {
        headerCalls++;
        if (headerCalls > 1) return { bytesRead: 0, buffer };
        return read.call(this, buffer, offset, 3, position);
      }
      return read.call(this, buffer, offset, length, position);
    }
  );
  try {
    await assert.rejects(
      verifyRecoveryBundle({ path: f.destination, key: f.key, expected: f.identity }),
      /Truncated recovery envelope/
    );
    assert.equal(headerCalls, 2);
    assert.deepEqual(await readdir(f.stagingParent), []);
    assert.deepEqual(await readFile(f.destination), f.encrypted);
  } finally {
    context.mock.restoreAll();
  }
});

test('fragmented framing never bypasses wrong-key authentication', async (context) => {
  const f = await fixture(),
    read: FramingRead = f.prototype.read;
  context.mock.method(
    f.prototype,
    'read',
    async function (this: FileHandle, buffer: Buffer, offset: number, length: number, position: number | null) {
      return read.call(this, buffer, offset, buffer.length <= 20 ? Math.min(length, 2) : length, position);
    }
  );
  try {
    await assert.rejects(
      verifyRecoveryBundle({ path: f.destination, key: randomBytes(32), expected: f.identity }),
      /authentication/
    );
    assert.deepEqual(await readdir(f.stagingParent), []);
    assert.deepEqual(await readFile(f.destination), f.encrypted);
  } finally {
    context.mock.restoreAll();
  }
});

test(
  'Linux unadmitted staging authenticates both fragmented passes on one source descriptor and verifies all five captures',
  { skip: process.platform !== 'linux' },
  async (context) => {
    const f = await fixture(),
      read: FramingRead = f.prototype.read,
      framingFds = new Set<number>();
    let fragments = 0;
    context.mock.method(
      f.prototype,
      'read',
      async function (this: FileHandle, buffer: Buffer, offset: number, length: number, position: number | null) {
        const framing = buffer.length === 20 || buffer.length === 16;
        if (framing) {
          framingFds.add(this.fd);
          if (length > 3) fragments++;
        }
        return read.call(this, buffer, offset, framing ? Math.min(length, 3) : length, position);
      }
    );
    try {
      const staged = await stageRecoveryBundle(f.stage);
      assert.equal(staged.disposition, 'unadmitted');
      assert.equal(staged.components.length, 5);
      assert.equal(framingFds.size, 1);
      assert(fragments > 4);
      for (const component of staged.components)
        assert.deepEqual(await readFile(component.path), await readFile(f.capture.components[component.name]));
      assert.deepEqual(await readFile(f.destination), f.encrypted);
    } finally {
      context.mock.restoreAll();
    }
  }
);

test(
  'Linux staging refuses zero-progress framing in its first pass before allocating a stage',
  { skip: process.platform !== 'linux' },
  async (context) => {
    const f = await fixture(),
      read: FramingRead = f.prototype.read;
    let headerCalls = 0;
    context.mock.method(
      f.prototype,
      'read',
      async function (this: FileHandle, buffer: Buffer, offset: number, length: number, position: number | null) {
        if (buffer.length === 20) {
          headerCalls++;
          if (headerCalls > 1) return { bytesRead: 0, buffer };
          return read.call(this, buffer, offset, 3, position);
        }
        return read.call(this, buffer, offset, length, position);
      }
    );
    try {
      await assert.rejects(stageRecoveryBundle(f.stage), /Truncated recovery envelope/);
      assert.equal(headerCalls, 2);
      assert.deepEqual(await readdir(f.stagingParent), []);
      assert.deepEqual(await readFile(f.destination), f.encrypted);
    } finally {
      context.mock.restoreAll();
    }
  }
);
