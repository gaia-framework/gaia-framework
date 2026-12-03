import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  appendFile,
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
import { join } from 'node:path';
import test from 'node:test';
import { recoveryDeploymentDigest } from '../deployment/RecoveryDeploymentPlan.js';
import { bindRecoveryDirectory } from './RecoveryPrivateFiles.js';
import type { RecoveryCurrentSourceInspectionReference } from './RecoveryPhysicalBundle.js';
import {
  parseRecoveryPhysicalManifest,
  sealRecoveryPhysicalBundle,
  verifyRecoveryPhysicalBundle,
  PHYSICAL_SEGMENT_BYTES,
  parseCurrentCompositePhysicalManifest,
  parseRecoveryExecutionPhysicalManifest,
  sealCurrentCompositePhysicalBundle,
  verifyCurrentCompositePhysicalBundle,
  withStagedCurrentCompositePhysicalBundle,
  assertOriginalCurrentCompositeRestoreStage,
  type RecoveryHeldCurrentCompositeRestoreStage,
  type RecoveryCurrentCompositePhysicalManifest,
  type RecoveryPhysicalManifest
} from './RecoveryPhysicalBundle.js';

const linux = { skip: process.platform !== 'linux' };
const id = '11111111-1111-4111-8111-111111111111',
  diskId = '0000000000000002';
const components = ['machine-data', 'application-database', 'redis-data', 'backend-config', 'blob-data'] as const;
const sha = (bytes: Uint8Array) => crypto.createHash('sha256').update(bytes).digest('hex');
function manifestFor(payloads: readonly Buffer[]): RecoveryPhysicalManifest {
  return {
    format: 'gaia-hyperv-offline-recovery',
    version: 1,
    backupId: id,
    machineId: id,
    computerId: id,
    assignmentGeneration: 1,
    bindingSha256: 'a'.repeat(64),
    capturedAt: '2026-10-30T00:00:00.000Z',
    consistency: 'crash-consistent',
    originals: [
      {
        id,
        configurationId: 'SYNTHETIC_ORIGINAL',
        creationTime: '2026-10-29T00:00:00.0000000Z',
        disks: [
          {
            volume: '00000001',
            fileId: diskId,
            created: '0000000000000003',
            diskIdentifier: id,
            controllerType: 'SCSI',
            controllerNumber: 0,
            controllerLocation: 0
          }
        ]
      }
    ],
    coverage: components.map((component) => ({ component, vmId: id, diskFileIds: [diskId] })),
    files: payloads.map((bytes, ordinal) => ({
      ordinal,
      relativeName: ordinal === 0 ? 'vm/config.vmcx' : 'vm/disk.vhdx',
      sourceVmId: id,
      kind: ordinal === 0 ? 'configuration' : 'disk',
      sourceDiskFileId: ordinal === 0 ? 'none' : diskId,
      bytes: bytes.length,
      sha256: sha(bytes),
      nativeFileIdentity: {
        volume: '00000001',
        fileId: ordinal === 0 ? '0000000000000011' : '0000000000000012',
        created: '0000000000000003'
      }
    }))
  };
}

async function fixture(bytes = PHYSICAL_SEGMENT_BYTES + 512) {
  const root = await mkdtemp(join(tmpdir(), 'gaia-physical-bundle-public-'));
  await mkdir(join(root, 'published'), { mode: 0o700 });
  const payloads = [Buffer.from([0, 255, 128, 1]), Buffer.alloc(bytes, 0xa7)],
    files = new Map<number, FileHandle>();
  for (const [ordinal, value] of payloads.entries()) {
    const path = join(root, 'public-synthetic-' + ordinal);
    await writeFile(path, value, { flag: 'wx', mode: 0o600 });
    files.set(ordinal, await open(path, 'r'));
  }
  const manifest = manifestFor(payloads),
    destination = join(root, 'published', 'physical-backup');
  const key = Buffer.alloc(32, 0x42),
    exported = { manifest, files };

  return {
    root,
    payloads,
    files,
    manifest,
    destination,
    key,
    exported,
    seal: () =>
      sealRecoveryPhysicalBundle({ exported, destination, key, expectedBindingSha256: manifest.bindingSha256 }),
    verify: (path = destination, suppliedKey: Uint8Array = key, binding = manifest.bindingSha256) =>
      verifyRecoveryPhysicalBundle({ path, key: suppliedKey, expected: manifest, expectedBindingSha256: binding }),
    async close() {
      for (const file of files.values()) await file.close();
      key.fill(0);
    }
  };
}

test('physical manifest requires exact mode, original disk/config coverage and native output identities', () => {
  const original = manifestFor([Buffer.from('CONFIG'), Buffer.from('DISK')]);
  assert.deepEqual(parseRecoveryPhysicalManifest(original), original);
  const mutations: Array<(value: RecoveryPhysicalManifest) => void> = [
    (value) => {
      value.coverage.pop();
    },
    (value) => {
      value.coverage[0].diskFileIds = ['f'.repeat(16)];
    },
    (value) => {
      value.files[1].sourceDiskFileId = 'f'.repeat(16);
    },
    (value) => {
      value.files[1].ordinal = 0;
    },
    (value) => {
      value.files[1].relativeName = '../outside';
    },
    (value) => {
      value.files[1].relativeName = value.files[0].relativeName.toUpperCase();
    },
    (value) => {
      value.files[1].nativeFileIdentity = value.files[0].nativeFileIdentity;
    },
    (value) => {
      value.files.pop();
    }
  ];
  for (const mutate of mutations) {
    const changed = structuredClone(original);
    mutate(changed);
    assert.throws(() => parseRecoveryPhysicalManifest(changed));
  }
  assert.throws(() => parseRecoveryPhysicalManifest({ ...original, consistency: 'application-consistent' }));
  assert.throws(() => parseRecoveryPhysicalManifest({ ...original, format: 'gaia-quiesced-recovery' }));
  assert.throws(() => parseRecoveryPhysicalManifest({ ...original, unknown: true }));
});

test(
  'physical stream uses a separate magic, exact authenticated manifest and bounded segments without plaintext extraction',
  linux,
  async () => {
    const f = await fixture();
    try {
      const before = await Promise.all([...f.files.values()].map((file) => file.stat({ bigint: true })));
      assert.deepEqual(await f.seal(), f.manifest);
      const verified = await f.verify(),
        ciphertext = await readFile(f.destination);
      assert.deepEqual(verified.manifest, f.manifest);
      assert.equal(verified.sha256, sha(ciphertext));
      assert.equal(ciphertext.subarray(0, 8).toString('ascii'), 'GAIAPV01');
      assert.equal(ciphertext[8], 40);
      assert.equal(ciphertext.includes(Buffer.from('SYNTHETIC_ORIGINAL')), false);
      assert.deepEqual(await readdir(join(f.root, 'published')), ['physical-backup']);
      const after = await Promise.all([...f.files.values()].map((file) => file.stat({ bigint: true })));
      for (const [index, observed] of after.entries())
        for (const field of ['dev', 'ino', 'size', 'ctimeNs', 'mtimeNs', 'mode', 'uid', 'gid', 'nlink'] as const) {
          assert.equal(observed[field], before[index][field]);
        }
    } finally {
      await f.close();
    }
  }
);

for (const offset of [-1, 0, 1]) {
  test(
    'physical exact first-segment boundary ' + offset + ' authenticates its final flag and length',
    linux,
    async () => {
      const f = await fixture(100);
      try {
        // Stable encoded metadata lengths are solved before touching the original test file.
        let payloadBytes =
          PHYSICAL_SEGMENT_BYTES -
          40 -
          16 -
          4 -
          Buffer.byteLength(JSON.stringify(f.manifest)) -
          f.payloads[0].length +
          offset;
        for (let i = 0; i < 4; i++) {
          f.manifest.files[1].bytes = payloadBytes;
          payloadBytes =
            PHYSICAL_SEGMENT_BYTES -
            40 -
            16 -
            4 -
            Buffer.byteLength(JSON.stringify(f.manifest)) -
            f.payloads[0].length +
            offset;
        }
        const bytes = Buffer.alloc(payloadBytes, 0x61);
        f.manifest.files[1].bytes = bytes.length;
        f.manifest.files[1].sha256 = sha(bytes);
        await f.files.get(1)!.close();
        const path = join(f.root, 'public-synthetic-1');
        await writeFile(path, bytes);
        f.files.set(1, await open(path, 'r'));
        await f.seal();
        assert.deepEqual((await f.verify()).manifest, f.manifest);
        const info = await lstat(f.destination);
        assert.equal(
          info.size,
          8 +
            40 +
            4 +
            Buffer.byteLength(JSON.stringify(f.manifest)) +
            f.manifest.files.reduce((sum, file) => sum + file.bytes, 0) +
            (offset <= 0 ? 16 : 32)
        );
      } finally {
        await f.close();
      }
    }
  );
}

test(
  'physical wrong key, stable-domain binding, salt, nonce prefix, full-segment truncation and appended ciphertext refuse',
  linux,
  async () => {
    const f = await fixture(PHYSICAL_SEGMENT_BYTES * 3);
    try {
      await f.seal();
      const original = await readFile(f.destination);
      await assert.rejects(f.verify(f.destination, Buffer.alloc(32, 0x43)));
      await assert.rejects(f.verify(f.destination, f.key, 'b'.repeat(64)));
      const variants = [
        original.subarray(0, 8 + PHYSICAL_SEGMENT_BYTES),
        original.subarray(0, original.length - 1),
        Buffer.concat([original, Buffer.from([0])])
      ];
      for (const position of [9, 41, 8 + PHYSICAL_SEGMENT_BYTES + 1]) {
        const changed = Buffer.from(original);
        changed[position] ^= 1;
        variants.push(changed);
      }
      for (const [index, value] of variants.entries()) {
        const path = join(f.root, 'mutant-' + index);
        await writeFile(path, value, { mode: 0o600, flag: 'wx' });
        await assert.rejects(f.verify(path));
      }
      const swapped = Buffer.from(original),
        first = 8 + PHYSICAL_SEGMENT_BYTES;
      original.copy(swapped, first + PHYSICAL_SEGMENT_BYTES, first, first + PHYSICAL_SEGMENT_BYTES);
      original.copy(swapped, first, first + PHYSICAL_SEGMENT_BYTES, first + 2 * PHYSICAL_SEGMENT_BYTES);
      const path = join(f.root, 'swapped');
      await writeFile(path, swapped, { mode: 0o600, flag: 'wx' });
      await assert.rejects(f.verify(path));
      assert.deepEqual(await readdir(join(f.root, 'published')), ['physical-backup']);
    } finally {
      await f.close();
    }
  }
);

test('changed held export bytes refuse without publishing or closing the borrowed originals', linux, async () => {
  const f = await fixture();
  try {
    await appendFile(join(f.root, 'public-synthetic-1'), Buffer.from([0]));
    await assert.rejects(f.seal(), /descriptor differs/);
    assert.deepEqual(await readdir(join(f.root, 'published')), []);
    for (const file of f.files.values()) assert((await file.stat()).isFile());
  } finally {
    await f.close();
  }
});

test('existing final remains unchanged and the new encrypted physical partial is retained', linux, async () => {
  const f = await fixture();
  try {
    await writeFile(f.destination, 'RETAINED_EXISTING_PUBLIC_MARKER', { mode: 0o600, flag: 'wx' });
    await assert.rejects(f.seal(), { code: 'EEXIST' });
    assert.equal(await readFile(f.destination, 'utf8'), 'RETAINED_EXISTING_PUBLIC_MARKER');
    const partials = (await readdir(join(f.root, 'published'))).filter((name) => name.includes('.partial-'));
    assert.equal(partials.length, 1);
    assert.equal((await readFile(join(f.root, 'published', partials[0]))).subarray(0, 8).toString('ascii'), 'GAIAPV01');
  } finally {
    await f.close();
  }
});

test('same held ciphertext replacement during authentication cannot be accepted', linux, async (context) => {
  const f = await fixture();
  try {
    await f.seal();
    const probe = await open(f.destination, 'r'),
      prototype: FileHandle = Object.getPrototypeOf(probe),
      native = prototype.read;
    await probe.close();
    let changed = false;
    context.mock.method(prototype, 'read', async function (this: FileHandle, ...args: Parameters<FileHandle['read']>) {
      const result = await Reflect.apply(native, this, args);
      if (!changed) {
        changed = true;
        await rename(f.destination, f.destination + '.retained');
        await writeFile(f.destination, await readFile(f.destination + '.retained'), { mode: 0o600, flag: 'wx' });
      }
      return result;
    });
    await assert.rejects(f.verify(), /changed during verification/);
    assert(changed);
  } finally {
    context.mock.restoreAll();
    await f.close();
  }
});

function compositeFor(payloads: readonly Buffer[]): RecoveryCurrentCompositePhysicalManifest {
  const native = manifestFor([payloads[1], payloads[2]]),
    execution = parseRecoveryExecutionPhysicalManifest({
      format: 'gaia-current-execution-source-export',
      version: 1,
      operationId: id,
      instructionSha256: '1'.repeat(64),
      nativeSelectionSha256: '2'.repeat(64),
      hostUuid: id,
      sourceOriginalSha256: '3'.repeat(64),
      sourceIdentitySha256: '4'.repeat(64),
      bindingSha256: '5'.repeat(64),
      exclusionSha256: '6'.repeat(64),
      capturedAt: native.capturedAt,
      consistency: 'crash-consistent',
      original: native.originals[0],
      coverage: native.coverage[0],
      files: native.files
    });
  const files = payloads.map((bytes, ordinal) => ({
    ordinal,
    relativeName: [
      'backend/0.vhd',
      'execution/vm/config.vmcx',
      'execution/vm/disk.vhdx',
      'blobs/sealed.capture',
      'first/runtime.json'
    ][ordinal],
    participant: (['azure-backend', 'execution', 'execution', 'blobs', 'source-first'] as const)[ordinal],
    kind: (
      ['backend-disk', 'execution-configuration', 'execution-disk', 'sealed-blobs', 'source-first-runtime'] as const
    )[ordinal],
    bytes: bytes.length,
    sha256: sha(bytes)
  }));
  return {
    format: 'gaia-current-composite-physical-capture',
    version: 1,
    backupId: id,
    machineId: id,
    computerId: id,
    assignmentGeneration: 1,
    operationId: id,
    instructionSha256: '1'.repeat(64),
    enrollmentSha256: '7'.repeat(64),
    bindingSha256: 'a'.repeat(64),
    capturedAt: native.capturedAt,
    consistency: 'crash-consistent',
    backend: {
      sourceCutSha256: '8'.repeat(64),
      sourceImagesSha256: '9'.repeat(64),
      authorityEtag: '"actual-test-head"',
      blobSeal: { account: 'testaccount', generation: 1, authorityEtag: '"actual-test-seal"', pendingCount: 0 },
      snapshots: [
        {
          resourceId: '/test/snapshot',
          sourceDiskResourceId: '/test/original-disk',
          sourceDiskUniqueId: id,
          snapshotUniqueId: id,
          diskBytes: 512,
          fileOrdinal: 0
        }
      ]
    },
    execution,
    sourceFirstRuntimeSha256: files[4].sha256,
    components: components.map((component) => {
      const participant =
        component === 'machine-data'
          ? ('execution' as const)
          : component === 'blob-data'
            ? ('blobs' as const)
            : ('azure-backend' as const);
      return {
        component,
        participant,
        fileOrdinals: files.filter((f) => f.participant === participant).map((f) => f.ordinal)
      };
    }),
    files
  };
}

async function compositeFixture() {
  const root = await mkdtemp(join(tmpdir(), 'gaia-current-composite-physical-'));
  await mkdir(join(root, 'published'), { mode: 0o700 });
  const payloads = [
      Buffer.alloc(1024, 0x71),
      Buffer.from('CONFIG'),
      Buffer.from('DISK'),
      Buffer.from('SEALED-CANONICAL-OBJECTS'),
      Buffer.from('GENUINE-FIRST-RUNTIME-BYTES')
    ],
    files = new Map<number, FileHandle>();
  for (const [ordinal, bytes] of payloads.entries()) {
    const path = join(root, 'payload-' + ordinal);
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
    files.set(ordinal, await open(path, 'r'));
  }
  const manifest = compositeFor(payloads),
    key = Buffer.alloc(32, 0x53),
    path = join(root, 'published', 'current-composite');

  return {
    root,
    payloads,
    files,
    manifest,
    key,
    path,
    seal: () =>
      sealCurrentCompositePhysicalBundle({
        exported: { manifest, files },
        destination: path,
        key,
        expectedBindingSha256: manifest.bindingSha256
      }),
    verify: (target = path, supplied = key) =>
      verifyCurrentCompositePhysicalBundle({
        path: target,
        key: supplied,
        expected: manifest,
        expectedBindingSha256: manifest.bindingSha256
      }),
    async close() {
      for (const file of files.values()) await file.close();
      key.fill(0);
    }
  };
}
test('current composite requires both complete physical participants, sealed Blob bytes and genuine FIRST payload', () => {
  const original = compositeFor([
    Buffer.alloc(1024),
    Buffer.from('CONFIG'),
    Buffer.from('DISK'),
    Buffer.from('BLOBS'),
    Buffer.from('FIRST')
  ]);
  assert.deepEqual(parseCurrentCompositePhysicalManifest(original), original);
  const mutations: Array<(v: RecoveryCurrentCompositePhysicalManifest) => void> = [
    (v) => {
      v.backend.snapshots = [];
    },
    (v) => {
      v.execution.files.pop();
    },
    (v) => {
      v.files.pop();
    },
    (v) => {
      v.components.pop();
    },
    (v) => {
      v.components[1].participant = 'execution';
      v.components[1].fileOrdinals = [1, 2];
    },
    (v) => {
      v.backend.snapshots[0].fileOrdinal = 2;
    },
    (v) => {
      v.files[2].sha256 = 'f'.repeat(64);
    },
    (v) => {
      v.execution.coverage.diskFileIds = ['f'.repeat(16)];
    },
    (v) => {
      v.sourceFirstRuntimeSha256 = 'f'.repeat(64);
    },
    (v) => {
      v.files[4].participant = 'execution';
    },
    (v) => {
      v.files[3].kind = 'backend-disk';
    },
    (v) => {
      v.files[1].relativeName = '../outside';
    },
    (v) => {
      v.backend.blobSeal.pendingCount = 1 as 0;
    },
    (v) => {
      v.instructionSha256 = 'f'.repeat(64);
    },
    (v) => {
      v.files[0].bytes = 512;
    },
    (v) => {
      v.components[1].fileOrdinals = [0, 0];
    }
  ];
  for (const mutate of mutations) {
    const changed = structuredClone(original);
    mutate(changed);
    assert.throws(() => parseCurrentCompositePhysicalManifest(changed));
  }
  // Current native mode cannot be passed off as the strict old five-domain VM topology.
  assert.throws(() => parseRecoveryPhysicalManifest(original));
  assert.throws(() => parseCurrentCompositePhysicalManifest(manifestFor([Buffer.from('C'), Buffer.from('D')])));
});
test(
  'current physical stream authenticates all participant bytes through original held FDs and a disjoint AEAD domain',
  linux,
  async () => {
    const f = await compositeFixture();
    try {
      const before = await Promise.all([...f.files.values()].map((file) => file.stat({ bigint: true })));
      assert.deepEqual(await f.seal(), f.manifest);
      const verified = await f.verify(),
        cipher = await readFile(f.path);
      assert.deepEqual(verified.manifest, f.manifest);
      assert.equal(verified.sha256, sha(cipher));
      assert.equal(cipher.subarray(0, 8).toString(), 'GAIACQ01');
      assert.equal(cipher.includes(f.payloads[4]), false);
      await assert.rejects(
        verifyRecoveryPhysicalBundle({
          path: f.path,
          key: f.key,
          expected: f.manifest,
          expectedBindingSha256: f.manifest.bindingSha256
        })
      );
      await assert.rejects(f.verify(f.path, Buffer.alloc(32, 0x54)));
      for (const [index, file] of [...f.files.values()].entries()) {
        const after = await file.stat({ bigint: true });
        for (const field of ['dev', 'ino', 'size', 'ctimeNs', 'mtimeNs', 'mode', 'uid', 'gid', 'nlink'] as const)
          assert.equal(after[field], before[index][field]);
      }
    } finally {
      await f.close();
    }
  }
);
test(
  'current physical tampering, incomplete payload census and replaced borrowed bytes cannot publish accepted capture',
  linux,
  async () => {
    const f = await compositeFixture();
    try {
      const held = f.files.get(4)!;
      f.files.delete(4);
      await assert.rejects(f.seal());
      assert.deepEqual(await readdir(join(f.root, 'published')), []);
      f.files.set(4, held);
      await f.seal();
      const original = await readFile(f.path);
      for (const [index, bytes] of [
        original.subarray(0, -1),
        Buffer.concat([original, Buffer.from([0])]),
        Buffer.from(original)
      ].entries()) {
        if (index === 2) bytes[bytes.length - 10] ^= 1;
        const path = join(f.root, 'tampered-' + index);
        await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
        await assert.rejects(f.verify(path));
      }
      assert.deepEqual(await readdir(join(f.root, 'published')), ['current-composite']);
    } finally {
      await f.close();
    }
    const changed = await compositeFixture();
    try {
      await appendFile(join(changed.root, 'payload-2'), Buffer.from([0]));
      await assert.rejects(changed.seal());
      assert.deepEqual(await readdir(join(changed.root, 'published')), []);
      for (const file of changed.files.values()) assert((await file.stat()).isFile());
    } finally {
      await changed.close();
    }
  }
);

function withSourceInspection(
  original: RecoveryCurrentCompositePhysicalManifest,
  payload: Buffer
): RecoveryCurrentCompositePhysicalManifest {
  const file = {
      ordinal: original.files.length,
      relativeName: 'source/current-observation.wire',
      participant: 'source-inspection' as const,
      kind: 'source-semantic-records' as const,
      bytes: payload.length,
      sha256: sha(payload)
    },
    sourceInspection: RecoveryCurrentSourceInspectionReference = {
      version: 1,
      profile: 'gaia-current-composite-source-inspection-v1',
      physicalManifestSha256: recoveryDeploymentDigest(original),
      physicalBindingSha256: original.bindingSha256,
      fileOrdinal: file.ordinal,
      streamSha256: 'b'.repeat(64),
      nativeBindingSha256: 'c'.repeat(64),
      sourceSha256: 'd'.repeat(64),
      roots: {
        sqlSha256: '1'.repeat(64),
        filesystemSha256: '2'.repeat(64),
        effectsSha256: '3'.repeat(64),
        historySha256: '4'.repeat(64)
      }
    };
  return {
    ...original,
    sourceInspection,
    files: [...original.files, file],
    bindingSha256: recoveryDeploymentDigest({
      domain: 'GAIA-CURRENT-COMPOSITE-WITH-SOURCE-V1',
      physicalBindingSha256: original.bindingSha256,
      physicalManifestSha256: sourceInspection.physicalManifestSha256,
      sourceInspection,
      file
    })
  };
}
test('current semantic reference binds the complete original physical union without reinterpreting an old physical result', () => {
  const original = compositeFor([
      Buffer.alloc(1024),
      Buffer.from('CONFIG'),
      Buffer.from('DISK'),
      Buffer.from('BLOBS'),
      Buffer.from('FIRST')
    ]),
    inspected = withSourceInspection(original, Buffer.from('PRIVATE-TEST-OWNED-CURRENT-SEMANTIC-WIRE'));
  assert.deepEqual(parseCurrentCompositePhysicalManifest(original), original);
  assert.deepEqual(parseCurrentCompositePhysicalManifest(inspected), inspected);
  for (const change of [
    (value: RecoveryCurrentCompositePhysicalManifest) => {
      value.sourceInspection!.physicalManifestSha256 = 'f'.repeat(64);
    },
    (value: RecoveryCurrentCompositePhysicalManifest) => {
      value.sourceInspection!.physicalBindingSha256 = 'f'.repeat(64);
    },
    (value: RecoveryCurrentCompositePhysicalManifest) => {
      value.sourceInspection!.fileOrdinal = 0;
    },
    (value: RecoveryCurrentCompositePhysicalManifest) => {
      value.sourceInspection!.roots.historySha256 = 'f'.repeat(64);
    },
    (value: RecoveryCurrentCompositePhysicalManifest) => {
      value.files.at(-1)!.sha256 = 'f'.repeat(64);
    },
    (value: RecoveryCurrentCompositePhysicalManifest) => {
      value.files.at(-1)!.participant = 'execution';
    },
    (value: RecoveryCurrentCompositePhysicalManifest) => {
      value.components[0].fileOrdinals.push(value.files.length - 1);
    },
    (value: RecoveryCurrentCompositePhysicalManifest) => {
      value.files.pop();
    },
    (value: RecoveryCurrentCompositePhysicalManifest) => {
      delete value.sourceInspection;
    }
  ]) {
    const changed = structuredClone(inspected);
    change(changed);
    assert.throws(() => parseCurrentCompositePhysicalManifest(changed));
  }
  assert.throws(() =>
    parseCurrentCompositePhysicalManifest({ ...original, sourceInspection: inspected.sourceInspection })
  );
});
test(
  'current Q records are included in the actual encrypted complete bundle and cannot be omitted or replaced',
  linux,
  async () => {
    const f = await compositeFixture(),
      payload = Buffer.from('PRIVATE-TEST-OWNED-SOURCE-Q-COMPLETE-WIRE');
    const manifest = withSourceInspection(f.manifest, payload),
      path = join(f.root, 'semantic-payload');
    await writeFile(path, payload, { flag: 'wx', mode: 0o600 });
    const file = await open(path, 'r');
    f.files.set(f.files.size, file);
    const seal = () =>
      sealCurrentCompositePhysicalBundle({
        exported: { manifest, files: f.files },
        destination: f.path,
        key: f.key,
        expectedBindingSha256: manifest.bindingSha256
      });
    try {
      f.files.delete(manifest.files.length - 1);
      await assert.rejects(seal());
      assert.deepEqual(await readdir(join(f.root, 'published')), []);
      f.files.set(manifest.files.length - 1, file);
      assert.deepEqual(await seal(), manifest);
      const verified = await verifyCurrentCompositePhysicalBundle({
        path: f.path,
        key: f.key,
        expected: manifest,
        expectedBindingSha256: manifest.bindingSha256
      });
      assert.deepEqual(verified.manifest, manifest);
      assert.equal((await readFile(f.path)).includes(payload), false);
      await assert.rejects(
        verifyCurrentCompositePhysicalBundle({
          path: f.path,
          key: f.key,
          expected: f.manifest,
          expectedBindingSha256: f.manifest.bindingSha256
        })
      );
      const bytes = await readFile(f.path);
      bytes[bytes.length - 20] ^= 1;
      const changed = join(f.root, 'tampered-semantic');
      await writeFile(changed, bytes, { flag: 'wx', mode: 0o600 });
      await assert.rejects(
        verifyCurrentCompositePhysicalBundle({
          path: changed,
          key: f.key,
          expected: manifest,
          expectedBindingSha256: manifest.bindingSha256
        })
      );
    } finally {
      await f.close();
    }
  }
);

async function restoreInputFixture() {
  const f = await compositeFixture(),
    wire = Buffer.from('CONTROLLED-OWNING-TEST-SOURCE-Q-WIRE'),
    manifest = withSourceInspection(f.manifest, wire);
  const path = join(f.root, 'source-wire');
  await writeFile(path, wire, { flag: 'wx', mode: 0o600 });
  f.files.set(f.files.size, await open(path, 'r'));
  await sealCurrentCompositePhysicalBundle({
    exported: { manifest, files: f.files },
    destination: f.path,
    key: f.key,
    expectedBindingSha256: manifest.bindingSha256
  });
  const parentPath = join(f.root, 'restore');
  await mkdir(parentPath, { mode: 0o700 });
  const parent = await bindRecoveryDirectory(parentPath);
  const input = {
    path: f.path,
    key: f.key,
    expected: manifest,
    expectedBindingSha256: manifest.bindingSha256,
    expectedBundleSha256: sha(await readFile(f.path)),
    expectedManifestSha256: recoveryDeploymentDigest(manifest),
    stagingParent: parent,
    operationId: manifest.operationId,
    assertCurrent: async () => {}
  };

  return {
    ...f,
    manifest,
    parent,
    input,
    payloads: [...f.payloads, wire],
    async close() {
      await parent.file.close();
      await f.close();
    }
  };
}
test(
  'current restore inputs authenticate both whole passes and retain exact private FDs only inside the original callback',
  linux,
  async () => {
    const f = await restoreInputFixture();
    let original: RecoveryHeldCurrentCompositeRestoreStage | undefined;
    try {
      const result = await withStagedCurrentCompositePhysicalBundle(f.input, async (stage) => {
        original = stage;
        await assertOriginalCurrentCompositeRestoreStage(stage);
        assert.equal(stage.files.size, f.payloads.length);
        await assert.rejects(assertOriginalCurrentCompositeRestoreStage({ ...stage }));
        for (const [index, payload] of f.payloads.entries()) {
          const file = stage.files.get(index);
          assert(file);
          assert.deepEqual(await readFile(file), payload);
          const stat = await file.stat();
          assert.equal(stat.mode & 0o777, 0o600);
          assert.equal(stat.nlink, 1);
        }
        assert.deepEqual(stage.manifest, f.manifest);
        return { staged: true, recipientImport: 'not-performed', admissionGranted: false };
      });
      assert.deepEqual(result, { staged: true, recipientImport: 'not-performed', admissionGranted: false });
      assert(original);
      await assert.rejects(assertOriginalCurrentCompositeRestoreStage(original));
      await assert.rejects(
        withStagedCurrentCompositePhysicalBundle(f.input, async () => {
          throw new Error('Occupied stage must not be adopted');
        })
      );
    } finally {
      await f.close();
    }
  }
);
test(
  'current restore refuses wrong key, source identity, manifest and damaged ciphertext before ANY plaintext namespace',
  linux,
  async () => {
    const f = await restoreInputFixture();
    let entered = false;
    try {
      const changed = Buffer.from(await readFile(f.path));
      changed[changed.length - 1] ^= 1;
      const bad = join(f.root, 'damaged');
      await writeFile(bad, changed, { flag: 'wx', mode: 0o600 });
      for (const input of [
        { ...f.input, key: Buffer.alloc(32, 0x72) },
        { ...f.input, expected: { ...f.manifest, machineId: '00000000-0000-4000-8000-000000000999' } },
        { ...f.input, expectedManifestSha256: 'f'.repeat(64) },
        { ...f.input, path: bad }
      ]) {
        await assert.rejects(
          withStagedCurrentCompositePhysicalBundle(input, async () => {
            entered = true;
          })
        );
        assert.deepEqual(await readdir(f.parent.path), []);
      }
      assert.equal(entered, false);
    } finally {
      await f.close();
    }
  }
);
test(
  'current restore preserves denied/interrupted prefixes and refuses named-file or directory-census substitution',
  linux,
  async () => {
    for (const mode of ['deny', 'file', 'extra'] as const) {
      const f = await restoreInputFixture();
      let original: RecoveryHeldCurrentCompositeRestoreStage | undefined;
      try {
        await assert.rejects(
          withStagedCurrentCompositePhysicalBundle(f.input, async (stage) => {
            original = stage;
            if (mode === 'deny') throw new Error('Recipient not independently authorized');
            if (mode === 'file') {
              const name = join(stage.directoryPath, 'payload-000.bin');
              await rename(name, name + '.retained');
              await writeFile(name, Buffer.from('foreign'), { flag: 'wx', mode: 0o600 });
            } else
              await writeFile(join(stage.directoryPath, 'extra'), Buffer.from('foreign'), { flag: 'wx', mode: 0o600 });
          })
        );
        assert(original);
        assert((await readdir(f.parent.path)).includes('current-restore-inputs-' + f.manifest.operationId));
        await assert.rejects(assertOriginalCurrentCompositeRestoreStage(original));
      } finally {
        await f.close();
      }
    }
  }
);
