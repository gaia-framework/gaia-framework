import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdtemp, open, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { test } from 'node:test';
import { extract, pack, type Headers } from 'tar-stream';
import { assertArchiveCommitment, MAX_RELEASE_ARCHIVE_BYTES, readReleaseUstarHeader, strictReleaseUstarFrames,
  type ReleaseArchiveCommitment, type ReleaseUstarHeader } from './MachineReleaseUstar.js';

// Portable byte/codec tests only. Protected Linux/root archive adapter tests keep their real guards.
interface FixtureRecord { name: string; type: '0' | '2' | '5'; body: Buffer; mode?: number; target?: string }
const hash = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const commitment = (bytes: Buffer): ReleaseArchiveCommitment => ({ bytes: bytes.length, sha256: hash(bytes) });
const record = (body = Buffer.alloc(0)): FixtureRecord => ({ name: 'vendor/data', type: '0', body, mode: 0o644 });

test('portable strict framing preserves every actual chunk and committed byte across the 64 KiB boundary', async () => {
  const body = Buffer.alloc(65_537, 97), bytes = archive([record(body)]);
  await fixture('chunk-boundary', bytes, async path => {
    const observed = await frames(path, commitment(bytes));
    assert.deepEqual(Buffer.concat(observed.chunks), bytes);
    assert.deepEqual(observed.headers, [{ name: 'vendor/data', type: 'file', mode: 0o644, size: body.length, linkname: '' }]);
    assert.equal(observed.chunks[1].length, 65_536); assert.equal(observed.chunks[2].length, 1);
  });
});
test('portable strict framing accepts independently committed zero padding after exactly two end blocks', async () => {
  const bytes = Buffer.concat([archive([record()]), Buffer.alloc(1024)]);
  await fixture('zero-padding', bytes, async path => assert.deepEqual(Buffer.concat((await frames(path, commitment(bytes))).chunks), bytes));
});
test('portable strict framing rejects actual nonzero member padding with a truthful recomputed whole hash', async () => {
  const bytes = archive([record(Buffer.from('x'))]); bytes[513] = 1;
  await fixture('nonzero-member-padding', bytes, path => assert.rejects(frames(path, commitment(bytes))));
});
test('portable strict framing rejects a single terminal zero block rather than accepting physical EOF', async () => {
  const bytes = archive([record()]).subarray(0, 1024);
  await fixture('single-end-block', bytes, path => assert.rejects(frames(path, commitment(bytes))));
});
test('portable strict framing rejects a complete header and body without any termination blocks', async () => {
  const bytes = archive([record(Buffer.alloc(512))]).subarray(0, 1024);
  await fixture('missing-end-blocks', bytes, path => assert.rejects(frames(path, commitment(bytes))));
});
test('portable strict framing refuses an octal body extent beyond the actual independently committed archive', async () => {
  const bytes = archive([record()]); octal(bytes, 124, 12, 4096); checksum(bytes.subarray(0, 512));
  await fixture('oversized-body-extent', bytes, path => assert.rejects(frames(path, commitment(bytes))));
});
test('portable strict framing rejects an actual nonzero header after its terminal blocks even with a truthful hash', async () => {
  const bytes = Buffer.concat([archive([record()]), header(record())]);
  await fixture('trailing-header', bytes, path => assert.rejects(frames(path, commitment(bytes))));
});
test('portable framing consumes exact bytes before rejecting a different independent archive digest', async () => {
  const bytes = archive([record(Buffer.from('digest-input'))]);
  await fixture('wrong-digest', bytes, path => assert.rejects(frames(path, { ...commitment(bytes), sha256: '0'.repeat(64) })));
});
test('portable commitment bounds reject nonaligned unsafe oversized and incomplete lengths without allocation', () => {
  for (const bytes of [0, 512, 1025, Number.NaN, Number.MAX_SAFE_INTEGER, MAX_RELEASE_ARCHIVE_BYTES + 512]) {
    assert.throws(() => assertArchiveCommitment({ sha256: 'a'.repeat(64), bytes }));
  }
  assert.throws(() => assertArchiveCommitment({ sha256: 'A'.repeat(64), bytes: 1024 }));
  assert.doesNotThrow(() => assertArchiveCommitment({ sha256: 'a'.repeat(64), bytes: 1024 }));
});
test('portable member ceiling refuses the second actual header before it is forwarded', async () => {
  const bytes = archive([record(), { ...record(), name: 'vendor/second' }]);
  await fixture('member-ceiling', bytes, async path => {
    const file = await open(path, 'r'), headers: ReleaseUstarHeader[] = [];
    try {
      await assert.rejects(async () => { for await (const chunk of strictReleaseUstarFrames(file, commitment(bytes), headers, 1)) { void chunk; } });
      assert.equal(headers.length, 1); assert.equal(headers[0].name, 'vendor/data');
    } finally { await file.close(); }
  });
});
test('portable framing and actual tar-stream codec agree on an independently authored USTAR prefix record', async () => {
  const name = 'node_modules/' + 'a'.repeat(80) + '/' + 'b'.repeat(80), body = Buffer.from('prefix-body');
  const bytes = archive([{ ...record(body), name }]);
  await fixture('prefix-codec', bytes, async path => {
    const observed = await decode(path, commitment(bytes));
    assert.equal(observed.length, 1); assert.equal(observed[0].header.name, name); assert.deepEqual(observed[0].body, body);
  });
});
test('actual tar-stream codec rejects a checksum fault which the framing gate deliberately delegates', async () => {
  const bytes = archive([record()]); bytes[148] = bytes[148] === 48 ? 49 : 48;
  await fixture('codec-checksum', bytes, async path => {
    assert.deepEqual(Buffer.concat((await frames(path, commitment(bytes))).chunks), bytes, 'framing is not a substitute checksum implementation');
    await assert.rejects(decode(path, commitment(bytes)));
  });
});
test('portable numeric profile rejects base256 nonoctal hidden suffix and nonzero owner fields', () => {
  const original = header(record());
  for (const [offset, value] of [[124, 128], [100, 56], [108, 49], [110, 88]] as const) {
    const bytes = Buffer.from(original); bytes[offset] = value; checksum(bytes);
    assert.throws(() => readReleaseUstarHeader(bytes));
  }
  const suffix = Buffer.from(original); suffix['vendor/data'.length + 1] = 120; checksum(suffix);
  assert.throws(() => readReleaseUstarHeader(suffix));
});
test('actual tar-stream conventional full POSIX modes preserve zero and normal permissions for all three types', async () => {
  const ordinary = await codecBytes(0);
  assert.equal(readReleaseUstarHeader(ordinary.subarray(0, 512)).mode, 0o644, 'document the codec bare-zero default');
  const kinds: Array<[ReleaseUstarHeader['type'], number, number]> = [
    ['file', constants.S_IFREG, 0o644], ['directory', constants.S_IFDIR, 0o755], ['symlink', constants.S_IFLNK, 0o777],
  ];
  for (const [type, typeMode, normal] of kinds) {
    assert.ok(typeMode > 0 && (typeMode & 0o7777) === 0, 'actual conventional file-type constants required');
    for (const mode of [0, normal]) {
      const bytes = await codecBytes(typeMode | mode, type), wire = readReleaseUstarHeader(bytes.subarray(0, 512));
      assert.equal(wire.type, type); assert.equal(wire.mode, mode);
      await fixture('codec-posix-mode-' + type + '-' + mode, bytes, async path => {
        const observed = await decode(path, commitment(bytes));
        assert.equal(observed.length, 1); assert.equal(observed[0].header.type, type); assert.equal(observed[0].header.mode, mode);
      });
    }
  }
});
test('portable actual codec preserves explicit empty directory and symlink bodies without following links', async () => {
  const bytes = archive([{ name: 'vendor/', type: '5', body: Buffer.alloc(0), mode: 0o755 },
    { name: 'vendor/link', type: '2', body: Buffer.alloc(0), mode: 0o777, target: 'data' }]);
  await fixture('empty-records-codec', bytes, async path => {
    const observed = await decode(path, commitment(bytes));
    assert.equal(observed.length, 2); assert.equal(observed[0].header.type, 'directory'); assert.equal(observed[0].body.length, 0);
    assert.equal(observed[1].header.type, 'symlink'); assert.equal(observed[1].header.linkname, 'data'); assert.equal(observed[1].body.length, 0);
  });
});

async function fixture(label: string, bytes: Buffer, action: (path: string) => Promise<unknown>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'gaia-release-ustar-' + label + '-')), path = join(root, 'input.tar');
  await writeFile(join(root, 'fixture-intent.json'), JSON.stringify({ label, commitment: commitment(bytes), portableBytesOnly: true, retained: true }) + '\n', { flag: 'wx', mode: 0o600 });
  await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
  let passed = false;
  try { await action(path); passed = true; }
  finally { await writeFile(join(root, 'fixture-result.json'), JSON.stringify({ passed, retained: true, noNativeAdapterCalled: true }) + '\n', { flag: 'wx', mode: 0o600 }); }
}

async function frames(path: string, value: ReleaseArchiveCommitment) {
  const file = await open(path, 'r'), headers: ReleaseUstarHeader[] = [], chunks: Buffer[] = [];
  try { for await (const chunk of strictReleaseUstarFrames(file, value, headers, 10)) chunks.push(chunk); }
  finally { await file.close(); }
  return { headers, chunks };
}

async function decode(path: string, value: ReleaseArchiveCommitment) {
  const file = await open(path, 'r'), headers: ReleaseUstarHeader[] = [];
  const observed: Array<{ header: Headers; body: Buffer }> = [], parser = extract();
  parser.on('entry', (fields: Headers, stream: Readable, next: () => void) => {
    void collect(stream).then(body => { observed.push({ header: { ...fields }, body }); next(); }, error => parser.destroy(error as Error));
  });
  try { await pipeline(Readable.from(strictReleaseUstarFrames(file, value, headers, 10)), parser); }
  finally { await file.close(); }

  return observed;
}

async function collect(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const value of stream) chunks.push(Buffer.isBuffer(value) ? value : Buffer.from(value as Uint8Array));
  return Buffer.concat(chunks);
}

async function codecBytes(mode: number, type: ReleaseUstarHeader['type'] = 'file'): Promise<Buffer> {
  const writer = pack(), output = collect(writer); void output.catch(() => undefined);
  await new Promise<void>((resolve, reject) => {
    const name = type === 'directory' ? 'vendor/' : 'vendor/data';
    const entry = writer.entry({ name, type, linkname: type === 'symlink' ? 'data' : '', mode, uid: 0, gid: 0, size: 0,
      mtime: new Date(0), uname: '', gname: '', devmajor: 0, devminor: 0 }, Buffer.alloc(0), error => { if (error) reject(error); else resolve(); });
    assert.ok(entry);
  });
  writer.finalize(); return output;
}

function archive(records: FixtureRecord[]): Buffer {
  const chunks: Buffer[] = [];
  for (const value of records) chunks.push(header(value), value.body, Buffer.alloc((512 - value.body.length % 512) % 512));
  return Buffer.concat([...chunks, Buffer.alloc(1024)]);
}

/** Independent fixture encoding, not the production exporter or tar-stream writer. */
function header(value: FixtureRecord): Buffer {
  const bytes = Buffer.alloc(512); let name = value.name, prefix = '';
  while (Buffer.byteLength(name) > 100) {
    const slash = name.indexOf('/'); assert.ok(slash >= 0);
    prefix += (prefix ? '/' : '') + name.slice(0, slash); name = name.slice(slash + 1);
  }
  assert.ok(Buffer.byteLength(prefix) <= 155); bytes.write(name, 0); bytes.write(prefix, 345);
  octal(bytes, 100, 8, value.mode ?? 0o644); octal(bytes, 108, 8, 0); octal(bytes, 116, 8, 0);
  octal(bytes, 124, 12, value.body.length); octal(bytes, 136, 12, 0); bytes[156] = value.type.charCodeAt(0);
  if (value.target) bytes.write(value.target, 157);
  bytes.write('ustar\0', 257, 'binary'); bytes.write('00', 263); octal(bytes, 329, 8, 0); octal(bytes, 337, 8, 0);
  checksum(bytes); return bytes;
}

function octal(bytes: Buffer, offset: number, width: number, value: number): void {
  bytes.write(value.toString(8).padStart(width - 1, '0') + ' ', offset);
}

function checksum(bytes: Buffer): void {
  bytes.fill(32, 148, 156); let value = 0; for (const byte of bytes) value += byte;
  bytes.write(value.toString(8).padStart(6, '0') + '\0 ', 148);
}
