import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { once } from 'node:events';
import childProcesses, { spawn, ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { PassThrough, Writable } from 'node:stream';
import { mkdtemp, open, readFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { Script, createContext } from 'node:vm';
import { createRequire } from 'node:module';
import {
  parseCurrentSourceSemanticRecords,
  recoveryColdSourceObserverLibrarySource,
  recoveryColdSourceObserverProgram,
  withOriginalCurrentSourceInspection
} from '../authority/RecoveryColdSourceObserver.js';
import { HyperVColdOriginalCollectorSession } from './HyperVRecoveryPhysicalRestore.js';
import {
  HyperVExportFrameDecoder,
  HyperVPhysicalExportReaderInternal,
  type HyperVRecoveryExportStatus,
  type HyperVRecoveryOriginalExportControl
} from './HyperVRecoveryPhysicalCapture.js';
import type { RecoveryPhysicalFile } from '../bundle/RecoveryPhysicalBundle.js';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const status: HyperVRecoveryExportStatus = {
  exportReference: 'SYNTHETIC_EXPORT',
  bindingSha256: 'b'.repeat(64),
  exportEffectSha256: 'c'.repeat(64),
  readerScriptSha256: 'd'.repeat(64),
  state: 'completed',
  capturedAt: '2026-10-30T00:00:00.000Z',
  inventorySha256: 'e'.repeat(64),
  entryCount: 1,
  totalBytes: '4'
};
const selectionSha256 = 'a'.repeat(64);
const entryFor = (payload: Buffer): RecoveryPhysicalFile => ({
  ordinal: 0,
  relativeName: 'SYNTHETIC_PUBLIC_CONFIG.vmcx',
  sourceVmId: '11111111-1111-4111-8111-111111111111',
  kind: 'configuration',
  sourceDiskFileId: 'none',
  bytes: payload.length,
  sha256: sha(payload),
  nativeFileIdentity: { volume: '00000001', fileId: '0000000000000002', created: '0000000000000003' }
});
function header(entry: RecoveryPhysicalFile) {
  return {
    version: 1,
    selectionSha256,
    exportEffectSha256: status.exportEffectSha256,
    inventorySha256: status.inventorySha256,
    ordinal: entry.ordinal,
    bytes: String(entry.bytes),
    sha256: entry.sha256,
    nativeFileIdentity: entry.nativeFileIdentity
  };
}

function frame(payload: Buffer, value: unknown = header(entryFor(payload))): Buffer {
  const encoded = Buffer.from(JSON.stringify(value)),
    length = Buffer.alloc(4);
  length.writeUInt32BE(encoded.length);
  return Buffer.concat([Buffer.from('GAIAHVE1'), length, encoded, payload]);
}

async function output() {
  const root = await mkdtemp(join(tmpdir(), 'gaia-physical-reader-public-')),
    path = join(root, 'test-owned-raw-output');
  return { root, path, file: await open(path, 'wx+', 0o600) };
}

test('raw decoder preserves NUL/nonUTF8 payload at every prefix split and coalesced header/body boundary', async () => {
  const payload = Buffer.from([0, 255, 128, 195, 40, 1, 0]),
    encoded = frame(payload),
    headerEnd = encoded.length - payload.length;
  for (const split of [0, 1, 7, 8, 9, 11, 12, headerEnd - 1, headerEnd, headerEnd + 1, encoded.length]) {
    const owned = await output();
    try {
      const decoder = new HyperVExportFrameDecoder(selectionSha256, status, entryFor(payload), owned.file);
      await decoder.consume(encoded.subarray(0, split));
      await decoder.consume(encoded.subarray(split));
      decoder.finish();
      assert.deepEqual(await readFile(owned.path), payload);
      assert((await owned.file.stat()).isFile());
    } finally {
      await owned.file.close();
    }
  }
});

test('binary header identity/selection/length/schema mismatches refuse before writing body bytes', async () => {
  const payload = Buffer.from([0, 255, 128, 1]),
    entry = entryFor(payload);
  const mutants = [
    { ...header(entry), selectionSha256: 'f'.repeat(64) },
    { ...header(entry), bytes: payload.length },
    { ...header(entry), exportEffectSha256: 'f'.repeat(64) },
    { ...header(entry), ordinal: 1 },
    { ...header(entry), nativeFileIdentity: { ...entry.nativeFileIdentity, fileId: 'f'.repeat(16) } },
    { ...header(entry), unexpected: true }
  ];
  for (const mutant of mutants) {
    const owned = await output();
    try {
      const decoder = new HyperVExportFrameDecoder(selectionSha256, status, entry, owned.file);
      await assert.rejects(decoder.consume(frame(payload, mutant)));
      assert.equal((await owned.file.stat()).size, 0);
      assert.throws(() => decoder.finish());
    } finally {
      await owned.file.close();
    }
  }
});

test('binary header oversize, invalid UTF8, short body, overrun, checksum and trailing data never pass', async () => {
  const payload = Buffer.from([0, 255, 128, 1]),
    original = frame(payload),
    oversized = Buffer.from(original),
    badUtf8 = Buffer.from(original);
  oversized.writeUInt32BE(16385, 8);
  badUtf8[12] = 255;
  for (const value of [
    oversized,
    badUtf8,
    original.subarray(0, original.length - 1),
    Buffer.concat([original, Buffer.from([0])]),
    Buffer.concat([original.subarray(0, original.length - 1), Buffer.from([2])])
  ]) {
    const owned = await output();
    try {
      const decoder = new HyperVExportFrameDecoder(selectionSha256, status, entryFor(payload), owned.file);
      await assert.rejects(async () => {
        await decoder.consume(value);
        decoder.finish();
      });
    } finally {
      await owned.file.close();
    }
  }
});

test('raw decoder awaits positive short writes and never requests more than64KiB', async (context) => {
  const payload = Buffer.alloc(150000, 0xa5),
    owned = await output();
  const native = owned.file.write;
  let writes = 0,
    pending = false;
  context.mock.method(owned.file, 'write', async function (this: FileHandle, ...args: unknown[]) {
    assert.equal(pending, false);
    pending = true;
    writes++;
    const [buffer, offset, length, position] = args;
    assert(Buffer.isBuffer(buffer) && typeof offset === 'number' && typeof length === 'number');
    assert(length <= 65536);
    const result = await Reflect.apply(native, this, [buffer, offset, Math.min(length, 127), position]);
    pending = false;
    return result;
  });
  try {
    const decoder = new HyperVExportFrameDecoder(selectionSha256, status, entryFor(payload), owned.file);
    await decoder.consume(frame(payload));
    decoder.finish();
    assert(writes > 1000);
    assert.equal(pending, false);
    assert.deepEqual(await readFile(owned.path), payload);
  } finally {
    context.mock.restoreAll();
    await owned.file.close();
  }
});

test('zero-progress actual target write refuses instead of looping or authenticating an incomplete target', async (context) => {
  const payload = Buffer.from([0, 255, 128, 1]),
    owned = await output();
  let calls = 0;
  context.mock.method(owned.file, 'write', async (buffer: Buffer) => {
    calls++;
    return { bytesWritten: 0, buffer };
  });
  try {
    const decoder = new HyperVExportFrameDecoder(selectionSha256, status, entryFor(payload), owned.file);
    await assert.rejects(decoder.consume(frame(payload)));
    assert.equal(calls, 1);
    assert.throws(() => decoder.finish());
  } finally {
    context.mock.restoreAll();
    await owned.file.close();
  }
});

function originalControl(onRefusal: () => void): HyperVRecoveryOriginalExportControl {
  return {
    selectionSha256,
    readerScriptSha256: status.readerScriptSha256,
    originalSourceCounts: () => ({ sourceCount: 1, diskCount: 1 }),
    async assertOriginal() {},
    async assertTransport() {},
    originalReaderArguments: () => ['SYNTHETIC_FIXED_ARGS'],
    async beginExport() {
      return status;
    },
    async observeExport() {
      return status;
    },
    async inventoryPage() {
      throw new Error('No provider inventory called by reader component');
    },
    async completeExport() {
      throw new Error('Reader cannot complete a physical campaign');
    },
    retainUnknown: onRefusal
  };
}

function mockOriginalReader(context: TestContext, fixture: () => ChildProcess) {
  const original = childProcesses.spawn;
  context.mock.method(childProcesses, 'spawn', (...args: Parameters<typeof spawn>) => {
    const [command, argv] = args;
    if (command === '/usr/bin/ssh' && Array.isArray(argv) && argv.length === 1 && argv[0] === 'SYNTHETIC_FIXED_ARGS')
      return fixture();
    return Reflect.apply(original, childProcesses, args);
  });
}

test('reader fixture leaves unrelated executable, arguments and options intact', async (context) => {
  const fixture = new ChildProcess();
  mockOriginalReader(context, () => fixture);
  assert.equal(childProcesses.spawn('/usr/bin/ssh', ['SYNTHETIC_FIXED_ARGS']), fixture);
  const other = childProcesses.spawn(process.execPath, ['-e', 'process.exit(Number(process.env.READER_TEST_EXIT))'], {
    env: { ...process.env, READER_TEST_EXIT: '17' },
    stdio: 'ignore'
  });
  assert.deepEqual(await once(other, 'close'), [17, null]);
});

function closed(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => child.once('close', () => resolve()));
}

function ended(stream: ChildProcess['stdout']): Promise<void> {
  assert(stream);
  return new Promise((resolve) => stream.once('end', () => resolve()));
}

test('fixed reader owns one real finite child and both original EOFs without killing or closing the borrowed output', async (context) => {
  const payload = Buffer.from([0, 255, 128, 1]),
    owned = await output();
  let child: ChildProcess | undefined,
    created = 0,
    refused = 0;
  let actualClosed: Promise<void> | undefined,
    outputEof: Promise<void> | undefined,
    errorEof: Promise<void> | undefined;
  mockOriginalReader(context, () => {
    created++;
    // This new fixture child alone has a finite self-exit ceiling. It never invokes SSH/VM/provider code.
    const code = `const fail=setTimeout(()=>process.exit(97),2000);process.stdin.resume();process.stdin.once('end',()=>{process.stdout.end(Buffer.from('${frame(payload).toString('base64')}','base64'));clearTimeout(fail)});`;
    child = spawn(process.execPath, ['--eval', code], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    actualClosed = closed(child);
    outputEof = ended(child.stdout);
    errorEof = ended(child.stderr);
    return child;
  });
  try {
    const reader = new HyperVPhysicalExportReaderInternal(
      originalControl(() => {
        refused++;
      }),
      status,
      entryFor(payload),
      owned.file,
      performance.now() + 5000
    );
    await reader.run();
    assert.equal(created, 1);
    assert.equal(refused, 0);
    assert(child);
    assert.equal(child.killed, false);
    const observed = reader.custodyObservation();
    assert(observed.childRetained && observed.stdinRetained && observed.stdoutRetained && observed.stderrRetained);
    assert(observed.outputEof && observed.errorEof);
    assert.equal(observed.closed?.code, 0);
    assert.equal(observed.closed?.signal, null);
    assert.deepEqual(await readFile(owned.path), payload);
    assert((await owned.file.stat()).isFile());
  } finally {
    // Test-owned actual objects are kept even when an earlier assertion or product call fails.
    if (child) {
      if (!actualClosed || !outputEof || !errorEof) await new Promise<void>(() => {});
      child.stdout?.resume();
      child.stderr?.resume();
      await actualClosed;
      await outputEof;
      await errorEof;
    }
    context.mock.restoreAll();
    await owned.file.close();
  }
});

test('postreturn close-listener failure retains the SAME real child/pipes/output and later natural closure cannot clear refusal', async (context) => {
  const payload = Buffer.from([0, 255, 128, 1]),
    owned = await output();
  let child: ChildProcess | undefined;
  let actualClosed: Promise<void> | undefined,
    outputEof: Promise<void> | undefined,
    errorEof: Promise<void> | undefined,
    created = 0;
  mockOriginalReader(context, () => {
    created++;
    child = spawn(process.execPath, ['--eval', 'setTimeout(()=>process.exit(0),100)'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    actualClosed = closed(child);
    outputEof = ended(child.stdout);
    errorEof = ended(child.stderr);
    const native = child.on;
    context.mock.method(
      child,
      'on',
      function (this: ChildProcess, event: string, listener: (...args: unknown[]) => void) {
        if (event === 'close') throw new Error('SYNTHETIC_CLOSE_REGISTRATION_REFUSAL');
        return Reflect.apply(native, this, [event, listener]);
      }
    );
    return child;
  });
  try {
    const reader = new HyperVPhysicalExportReaderInternal(
      originalControl(() => {}),
      status,
      entryFor(payload),
      owned.file,
      performance.now() + 5000
    );
    await assert.rejects(reader.run());
    const failed = reader.custodyObservation();
    assert(failed.childRetained && failed.stdinRetained && failed.stdoutRetained && failed.stderrRetained);
    assert(failed.refused && failed.firstErrorRetained);
    await actualClosed;
    await outputEof;
    await errorEof;
    assert(child);
    assert.equal(child.killed, false);
    assert.equal(reader.custodyObservation().refused, true);
    await assert.rejects(reader.run());
    assert.equal(created, 1);
    assert((await owned.file.stat()).isFile());
  } finally {
    // Test-owned actual objects are kept even when an earlier assertion or product call fails.
    if (child) {
      if (!actualClosed || !outputEof || !errorEof) await new Promise<void>(() => {});
      child.stdout?.resume();
      child.stderr?.resume();
      await actualClosed;
      await outputEof;
      await errorEof;
    }
    context.mock.restoreAll();
    await owned.file.close();
  }
});

test('an actual undefined first error event is retained as an observation rather than treated as absence', async (context) => {
  const payload = Buffer.from([0, 255, 128, 1]),
    owned = await output(),
    child = new ChildProcess();
  const stdout = new PassThrough(),
    stderr = new PassThrough();
  child.stdout = stdout;
  child.stderr = stderr;
  child.stdin = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
      queueMicrotask(() => child.emit('error', undefined));
    }
  });
  mockOriginalReader(context, () => child);
  try {
    const reader = new HyperVPhysicalExportReaderInternal(
      originalControl(() => {}),
      status,
      entryFor(payload),
      owned.file,
      performance.now() + 5000
    );
    await assert.rejects(reader.run());
    assert.equal(reader.custodyObservation().refused, true);
    assert.equal(reader.custodyObservation().firstErrorRetained, true);
    assert.equal(reader.custodyObservation().childRetained, true);
    assert.equal(child.killed, false);
    stdout.end();
    stderr.end();
    child.emit('close', 0, null);
    assert.equal(reader.custodyObservation().firstErrorRetained, true);
    await assert.rejects(reader.run());
  } finally {
    stdout.resume();
    stderr.resume();
    context.mock.restoreAll();
    await owned.file.close();
  }
});
function rawPhysicalFrame(payload: Buffer, text: string): Buffer {
  const bytes = Buffer.from(text, 'utf8'),
    length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([Buffer.from('GAIAHVE1'), length, bytes, payload]);
}

test('raw physical header rejects every repeated decoded root/native key before any payload write', async () => {
  const payload = Buffer.from([0, 255, 128, 1]),
    entry = entryFor(payload),
    value = header(entry),
    original = JSON.stringify(value);
  const actualValues: Readonly<Record<string, unknown>> = value;
  const variants: string[] = [];
  const rootValues: Record<string, unknown> = {
    version: 0,
    selectionSha256: 'f'.repeat(64),
    exportEffectSha256: 'f'.repeat(64),
    inventorySha256: 'f'.repeat(64),
    ordinal: 1,
    bytes: '5',
    sha256: 'f'.repeat(64),
    nativeFileIdentity: { ...entry.nativeFileIdentity, fileId: 'f'.repeat(16) }
  };
  for (const [key, wrong] of Object.entries(rootValues)) {
    const marker = JSON.stringify(key) + ':',
      actual = JSON.stringify(actualValues[key]);
    const escaped = '"\\u' + key.charCodeAt(0).toString(16).padStart(4, '0') + key.slice(1) + '":';
    variants.push(original.replace(marker, marker + JSON.stringify(wrong) + ',' + marker));
    variants.push(original.replace(marker, marker + actual + ',' + marker));
    variants.push(original.replace(marker, escaped + actual + ',' + marker));
    variants.push(original.replace(marker, marker + actual + ',' + escaped));
  }
  for (const key of ['volume', 'fileId', 'created'] as const) {
    const marker = JSON.stringify(key) + ':',
      actual = JSON.stringify(entry.nativeFileIdentity[key]);
    const escaped = '"\\u' + key.charCodeAt(0).toString(16).padStart(4, '0') + key.slice(1) + '":';
    variants.push(original.replace(marker, marker + '"FOREIGN",' + marker));
    variants.push(original.replace(marker, marker + actual + ',' + marker));
    variants.push(original.replace(marker, escaped + actual + ',' + marker));
    variants.push(original.replace(marker, marker + actual + ',' + escaped));
  }
  assert.equal(variants.length, 44);
  for (const text of variants) {
    const owned = await output();
    try {
      const decoder = new HyperVExportFrameDecoder(selectionSha256, status, entry, owned.file);
      await assert.rejects(decoder.consume(rawPhysicalFrame(payload, text)), /duplicate decoded/);
      assert.equal((await owned.file.stat()).size, 0);
      assert.throws(() => decoder.finish());
    } finally {
      await owned.file.close();
    }
  }
});

test('closed header preserves unique escaped keys, JSON whitespace/number spelling and coalesced binary payload', async () => {
  const payload = Buffer.from([0, 255, 128, 1]),
    original = JSON.stringify(header(entryFor(payload)));
  const texts = [
    original,
    ' \t\r\n' +
      original
        .replace('"version":1', '"\\u0076ersion":1.00e0')
        .replace('"ordinal":0', '"ordinal":-0')
        .replace('"volume":', '"\\u0076olume":') +
      '\n\t '
  ];
  for (const text of texts) {
    const owned = await output();
    try {
      const decoder = new HyperVExportFrameDecoder(selectionSha256, status, entryFor(payload), owned.file);
      await decoder.consume(rawPhysicalFrame(payload, text));
      decoder.finish();
      assert.deepEqual(await readFile(owned.path), payload);
    } finally {
      await owned.file.close();
    }
  }
});

test('fixed header grammar refuses malformed tokens, unknown nested data and trailing bytes before payload', async () => {
  const payload = Buffer.from([0, 255, 128, 1]),
    original = JSON.stringify(header(entryFor(payload)));
  const texts = [
    original.replace('"version":1', '"version":01'),
    original.replace('"version":1', '"version":1e'),
    original.replace('"version":1', '"version":[1]'),
    original.replace('"ordinal":0', '"ordinal":{}'),
    original.replace('"volume":', '"unknown":'),
    original.replace('"volume":"00000001"', '"volume":{"value":"00000001"}'),
    original.replace('"volume":', '"\\uZZZZolume":'),
    original.slice(0, -1) + ',}',
    original + '{}'
  ];
  for (const text of texts) {
    const owned = await output();
    try {
      const decoder = new HyperVExportFrameDecoder(selectionSha256, status, entryFor(payload), owned.file);
      await assert.rejects(decoder.consume(rawPhysicalFrame(payload, text)));
      assert.equal((await owned.file.stat()).size, 0);
      assert.throws(() => decoder.finish());
    } finally {
      await owned.file.close();
    }
  }
});

function currentCollectorWire(values: readonly unknown[]): Buffer {
  const ordered = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(ordered)
        : value && typeof value === 'object'
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((key) => [key, ordered(Reflect.get(value, key))])
            )
          : value,
    canonical = (value: unknown) => Buffer.from(JSON.stringify(ordered(value))),
    packet = (tag: number, payload: Buffer) => {
      const prefix = Buffer.alloc(5);
      prefix.writeUInt32BE(payload.length + 1);
      prefix[4] = tag;
      return Buffer.concat([prefix, payload]);
    };
  const output = [Buffer.from('GCOBS002')],
    kinds = ['engine', 'catalog', 'indices', 'slots', 'effects'],
    names = [
      'actual-original-collector',
      'sourceProjection.catalog',
      'sourceProjection.indices',
      'sourceProjection.slots',
      'sourceProjection.effects'
    ];
  let total = 0;
  for (const [index, value] of values.entries()) {
    const raw = canonical(value),
      ordinal = index + 1,
      prefix = Buffer.alloc(4);
    prefix.writeUInt32BE(ordinal);
    total += raw.length;
    output.push(
      packet(1, canonical({ version: 2, ordinal, kind: kinds[index], identity: names[index] })),
      packet(2, Buffer.concat([prefix, raw])),
      packet(3, canonical({ version: 2, ordinal, bytes: String(raw.length), sha256: sha(raw) }))
    );
  }
  const digest = sha(Buffer.concat(output));
  output.push(packet(4, canonical({ version: 2, records: 5, totalBytes: String(total), sha256: digest })));
  return Buffer.concat(output);
}
test('current source collector preserves exact five-record identity/hash/count and rejects omission, mutation and trailing data', () => {
  const values = [
      { profile: 'source-engine' },
      { relations: [] },
      [],
      { native: { sqlState: 'prepared', sqlCode: null, guestState: 'outcome_unknown', guestCode: null } },
      []
    ],
    wire = currentCollectorWire(values);
  assert.deepEqual(parseCurrentSourceSemanticRecords(wire).records, values);
  for (const changed of [
    wire.subarray(0, -1),
    Buffer.concat([wire, Buffer.from([0])]),
    currentCollectorWire(values.slice(0, 4)),
    Buffer.from(wire)
  ]) {
    if (changed.length === wire.length) changed[changed.indexOf(Buffer.from('prepared'))] ^= 1;
    assert.throws(() => parseCurrentSourceSemanticRecords(changed));
  }
  assert.throws(() =>
    parseCurrentSourceSemanticRecords(
      Buffer.from(wire.toString().replace('sourceProjection.slots', 'sourceProjection.other'))
    )
  );
});
test('actual current collector assembly is executable source-only code with current profiles and conservative old effect semantics', () => {
  const library = recoveryColdSourceObserverLibrarySource(),
    program = recoveryColdSourceObserverProgram();
  new Script(program.toString());
  const localRequire = createRequire(import.meta.url),
    context = createContext({
      Buffer,
      TextDecoder,
      TextEncoder,
      URL,
      require: (name: string) => {
        assert(name.startsWith('node:'));
        return localRequire(name);
      }
    }),
    api = new Script(
      library.toString() + '\n({fixedCollectorLayout,originalRoutedInvocationEffect,currentSourceFileRole})'
    ).runInContext(context) as {
      fixedCollectorLayout(value: unknown): unknown;
      originalRoutedInvocationEffect(value: unknown): string;
      currentSourceFileRole(layout: unknown, native: unknown, row: unknown): unknown;
    };
  const root = {
      ordinal: 0,
      participant: 'azure-backend',
      originalMountpoint: '/',
      scope: 'source-full',
      filesystemUuid: '11111111-1111-4111-8111-111111111111',
      mountpoint: '/mnt/gaia-cold-recovery/backend',
      nativeAttachmentOrdinal: 1
    },
    execution = {
      ...root,
      ordinal: 1,
      participant: 'execution',
      originalMountpoint: '/srv/gaia-data',
      filesystemUuid: '22222222-2222-4222-8222-222222222222',
      mountpoint: '/mnt/gaia-cold-recovery/execution',
      nativeAttachmentOrdinal: 2
    },
    layout = {
      version: 3,
      profile: 'gaia-current-composite-source-layout-v1',
      roots: [root, execution],
      postgres: { rootOrdinal: 0, relativeDataDirectory: 'var/lib/postgresql/data' },
      redis: { rootOrdinal: 0, relativeDataDirectory: 'var/lib/redis' },
      protectedSourceRoles: {
        version: 1,
        profile: 'gaia-maintained-agent-retained-file-roles-v1',
        retainedData: {
          rootOrdinal: 1,
          filesystemUuid: execution.filesystemUuid,
          originalMountpoint: '/srv/gaia-data'
        },
        originalAgentConfiguration: {
          rootOrdinal: 1,
          relativePath: 'installation/input/config.json',
          bytes: 12,
          sha256: 'a'.repeat(64)
        },
        signedDistribution: {
          rootOrdinal: 1,
          descriptorRelativePath: 'signed/release-distribution.json',
          signatureRelativePath: 'signed/release-distribution.sig'
        }
      }
    };
  // JSON is deliberately decoded in the actual clean program realm, preserving its plain-object guard.
  const input = (value: unknown) =>
    new Script('JSON.parse(' + JSON.stringify(JSON.stringify(value)) + ')').runInContext(context);
  assert.equal((api.fixedCollectorLayout(input(layout)) as { version: number }).version, 3);
  for (const mutate of [
    (v: typeof layout) => {
      v.roots[1].filesystemUuid = v.roots[0].filesystemUuid;
    },
    (v: typeof layout) => {
      v.postgres.rootOrdinal = 1;
    },
    (v: typeof layout) => {
      v.roots[1].participant = 'recipient';
    }
  ]) {
    const value = structuredClone(layout);
    mutate(value);
    assert.throws(() => api.fixedCollectorLayout(input(value)));
  }
  const routed = {
    invocationId: 'original-unknown',
    requestHash: 'b'.repeat(64),
    status: 'outcome_unknown',
    resultHash: null,
    completedAt: null
  };
  for (const status of ['pending', 'dispatched', 'failed', 'timed_out', 'outcome_unknown'])
    assert.equal(api.originalRoutedInvocationEffect(input({ ...routed, status })), 'accepted-outcome-unknown');
  assert.equal(
    api.originalRoutedInvocationEffect(
      input({ ...routed, status: 'succeeded', completedAt: '2026-11-16T00:00:00.000Z' })
    ),
    'original-terminal'
  );
  assert.equal(program.includes(Buffer.from('runOriginalTargetCollector')), false);
  assert.equal(program.includes(Buffer.from('workspace_machine_native_policy_heads')), false);
});
test('current source-Q APIs refuse forged DATA before any input getter or original process entry', async (context) => {
  const checkingForgery = new AsyncLocalStorage<boolean>();
  const original = childProcesses.spawn;
  let reads = 0,
    spawns = 0,
    consumerCalls = 0;
  context.mock.method(childProcesses, 'spawn', (...args: Parameters<typeof spawn>) => {
    if (!checkingForgery.getStore()) return Reflect.apply(original, childProcesses, args);
    spawns++;
    throw new Error('Unexpected original process');
  });
  const fake = new Proxy(
    {},
    {
      get() {
        reads++;
        throw new Error('Caller getter entered');
      }
    }
  );
  await checkingForgery.run(true, async () => {
    await assert.rejects(HyperVColdOriginalCollectorSession.openOriginal(fake as never));
    await assert.rejects(
      withOriginalCurrentSourceInspection(fake as never, async () => {
        consumerCalls++;
      })
    );
  });
  assert.equal(reads, 0);
  assert.equal(spawns, 0);
  assert.equal(consumerCalls, 0);
});
