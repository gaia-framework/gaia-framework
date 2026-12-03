import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, link, mkdir, mkdtemp, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { exportMachineReleaseArchive, extractMachineReleaseArchive } from './MachineReleaseArchive.js';
import { assertUstarRepresentable, readReleaseUstarHeader } from './MachineReleaseUstar.js';
import { RELEASE_ENTRYPOINT, RELEASE_MANIFEST_NAME, type MachineAgentReleaseManifest, type MachineReleaseEntry } from '../manifest/MachineAgentReleaseManifest.js';
import { verifyReleaseTree } from '../verifyMachineAgentRelease.js';

// SOURCE-ONLY DRAFT: never run by the author. Linux/root/Node24 tests deliberately do not mock guards.
const nativePrerequisite = process.platform !== 'linux' || process.getuid?.() !== 0
  || Number(process.versions.node.split('.')[0]) !== 24 || !['x64', 'arm64'].includes(process.arch);
const nativeOptions = { skip: nativePrerequisite ? 'requires actual Linux root + Node24; no weakened filesystem guards' : false };
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
interface RecordFixture { name: string; type: '0' | '2' | '5'; mode: number; body: Buffer; target?: string }

test('strict export profile supports current-style USTAR prefix names and rejects silent PAX fallback', () => {
  assert.doesNotThrow(() => assertUstarRepresentable('node_modules/' + 'a'.repeat(80) + '/' + 'b'.repeat(80)));
  assert.doesNotThrow(() => assertUstarRepresentable('vendor/link', '../vendor/data'));
  assert.throws(() => assertUstarRepresentable('a'.repeat(101)));
  assert.throws(() => assertUstarRepresentable('vendor/link', 'a'.repeat(101)));
  assert.throws(() => assertUstarRepresentable('vendor/é'));
});

test('raw framing profile refuses unsupported types and non-ASCII aliases rather than masking high bits', () => {
  const good = fixtureHeader({ name: 'vendor/data', type: '0', mode: 0o644, body: Buffer.alloc(0) });
  assert.equal(readReleaseUstarHeader(good).name, 'vendor/data');
  for (const flag of ['x', 'g', 'L', 'K', 'S', '1', '3', '4', '6', '7', '\0']) {
    const bad = Buffer.from(good); bad[156] = flag.charCodeAt(0); fixChecksum(bad);
    assert.throws(() => readReleaseUstarHeader(bad), 'must refuse type ' + JSON.stringify(flag));
  }
  const highBit = Buffer.from(good); highBit[0] |= 0x80; fixChecksum(highBit);
  assert.throws(() => readReleaseUstarHeader(highBit));
});

test('real exporter -> same-open adapter -> existing complete tree validator round trip; no executable admission', nativeOptions, async () => {
  const fixture = await makeFixture('roundtrip');
  const source = join(fixture.root, 'source'); await mkdir(source, { mode: 0o700 });
  await writeSource(source, fixture.manifest, fixture.manifestBytes);
  const output = await privateChild(fixture.root, 'export');
  const exported = await exportMachineReleaseArchive(source, fixture.manifestHash, output);
  assert.equal(exported.status, 'EXPORTED_FLAT_USTAR_BYTES_ONLY');
  assert.equal(exported.publisherAdmissionGranted, false);
  const destination = await privateChild(fixture.root, 'extract');
  const extracted = await extractMachineReleaseArchive(exported.path, exported, fixture.manifestBytes, fixture.manifestHash, destination);
  assert.equal(extracted.publisherAdmissionGranted, false);
  assert.equal(extracted.installed, false); assert.equal(extracted.selected, false); assert.equal(extracted.started, false);
  assert.deepEqual(await verifyReleaseTree(extracted.root, fixture.manifestHash), fixture.manifest);
  assert.equal((await readFile(join(extracted.root, 'vendor/.hidden'))).toString(), 'hidden fixture\n');
  await retain(fixture.root, 'roundtrip-observation.json', { exported, extracted });
});

test('signed exact zero padding is permitted; nonzero post-termination content is refused before a payload exists', nativeOptions, async () => {
  const fixture = await makeFixture('padding');
  const padded = Buffer.concat([archive(fixture.records), Buffer.alloc(1024)]);
  const input = await retainArchive(fixture.root, 'padded.tar', padded);
  const destination = await privateChild(fixture.root, 'accepted');
  await extractMachineReleaseArchive(input, commitment(padded), fixture.manifestBytes, fixture.manifestHash, destination);
  const trailing = Buffer.concat([archive(fixture.records), fixtureHeader(fixture.records[0]), Buffer.alloc(512)]);
  await refusalBeforePayload(fixture, 'nonzero-after-end', trailing);
});

test('duplicates, path escape, missing/extra members and parent-through-link cannot write output during preflight', nativeOptions, async () => {
  const fixture = await makeFixture('membership');
  const data = fixture.records.find(record => record.name === 'vendor/data'); assert.ok(data);
  const sentinel = join(fixture.root, 'outside-sentinel'); await writeFile(sentinel, 'unchanged\n', { flag: 'wx', mode: 0o600 });
  const malicious: Array<[string, RecordFixture[]]> = [
    ['duplicate-identical-file', [...fixture.records, data]],
    ['duplicate-directory-with-effective-alias', [...fixture.records, { name: 'vendor/', type: '5', mode: 0o755, body: Buffer.alloc(0) }]],
    ['dot-segment', [...fixture.records, { ...data, name: 'vendor/../outside-sentinel' }]],
    ['absolute-name', [...fixture.records, { ...data, name: '/outside-sentinel' }]],
    ['double-separator', [...fixture.records, { ...data, name: 'vendor//data' }]],
    ['dot-wrapper', fixture.records.map(record => ({ ...record, name: './' + record.name }))],
    ['link-as-parent', [...fixture.records, { ...data, name: 'vendor/link/escape' }]],
    ['missing-file', fixture.records.filter(record => record.name !== 'vendor/data')],
    ['extra-file', [...fixture.records, { ...data, name: 'vendor/extra' }]],
    ['duplicate-manifest', [...fixture.records, fixture.records[0]]],
  ];
  for (const [name, records] of malicious) await refusalBeforePayload(fixture, name, archive(records));
  assert.equal((await readFile(sentinel)).toString(), 'unchanged\n');
});

test('real framing/checksum/termination/extension faults with truthful whole-archive hashes refuse before output', nativeOptions, async () => {
  const fixture = await makeFixture('framing');
  const original = archive(fixture.records);
  const mutations: Array<[string, Buffer]> = [];
  for (const flag of ['x', 'g', 'L', 'K', 'S', '1', '3', '4', '6']) {
    const bad = Buffer.from(original); bad[156] = flag.charCodeAt(0); fixChecksum(bad.subarray(0, 512));
    mutations.push(['type-' + flag, bad]);
  }
  const checksum = Buffer.from(original); checksum[148] = 55; mutations.push(['bad-checksum', checksum]);
  const base256 = Buffer.from(original); base256[124] = 128; fixChecksum(base256.subarray(0, 512)); mutations.push(['binary-size', base256]);
  const magic = Buffer.from(original); magic[257] = 88; fixChecksum(magic.subarray(0, 512)); mutations.push(['bad-magic', magic]);
  const highBit = Buffer.from(original); highBit[0] |= 128; fixChecksum(highBit.subarray(0, 512)); mutations.push(['high-bit-name', highBit]);
  const hiddenSuffix = Buffer.from(original); hiddenSuffix[RELEASE_MANIFEST_NAME.length + 1] = 120;
  fixChecksum(hiddenSuffix.subarray(0, 512)); mutations.push(['nonzero-after-name-nul', hiddenSuffix]);
  mutations.push(['only-one-terminal-zero', original.subarray(0, original.length - 512)]);
  mutations.push(['no-terminal-zero', original.subarray(0, original.length - 1024)]);
  const embedded = fixture.records.map((record, index) => index === 0 ? { ...record, body: Buffer.from('{}\n') } : record);
  mutations.push(['wrong-embedded-manifest', archive(embedded)]);
  const badContent = fixture.records.map(record => record.name === 'vendor/data' ? { ...record, body: Buffer.from('corrupt fixture\n') } : record);
  mutations.push(['regular-content-hash', archive(badContent)]);
  for (const [name, bytes] of mutations) await refusalBeforePayload(fixture, name, bytes);
});

test('wrong signed digest/size and nonprotected input identities refuse without creating payload', nativeOptions, async () => {
  const fixture = await makeFixture('input-identity');
  const bytes = archive(fixture.records), input = await retainArchive(fixture.root, 'input.tar', bytes);
  const wrongDigest = { ...commitment(bytes), sha256: '0'.repeat(64) };
  const wrongSize = { ...commitment(bytes), bytes: bytes.length + 512 };
  for (const [name, value] of [['digest', wrongDigest], ['size', wrongSize]] as const) {
    const destination = await privateChild(fixture.root, name);
    await assert.rejects(extractMachineReleaseArchive(input, value, fixture.manifestBytes, fixture.manifestHash, destination));
    assert.deepEqual(await readdir(destination), []);
  }
  const alias = join(fixture.root, 'input-link.tar'); await symlink('input.tar', alias);
  const symlinkDestination = await privateChild(fixture.root, 'symlink-refusal');
  await assert.rejects(extractMachineReleaseArchive(alias, commitment(bytes), fixture.manifestBytes, fixture.manifestHash, symlinkDestination));
  assert.deepEqual(await readdir(symlinkDestination), []);
  await link(input, join(fixture.root, 'input-hardlink.tar'));
  const hardlinkDestination = await privateChild(fixture.root, 'hardlink-refusal');
  await assert.rejects(extractMachineReleaseArchive(input, commitment(bytes), fixture.manifestBytes, fixture.manifestHash, hardlinkDestination));
  assert.deepEqual(await readdir(hardlinkDestination), []);
});

test('existing output/archive identities are retained and never overwritten', nativeOptions, async () => {
  const fixture = await makeFixture('exclusive-output');
  const source = await privateChild(fixture.root, 'source'); await writeSource(source, fixture.manifest, fixture.manifestBytes);
  const output = await privateChild(fixture.root, 'export');
  const existing = join(output, 'native-payload.tar'); await writeFile(existing, 'retained\n', { flag: 'wx', mode: 0o600 });
  await assert.rejects(exportMachineReleaseArchive(source, fixture.manifestHash, output));
  assert.equal((await readFile(existing)).toString(), 'retained\n');
  await assert.rejects(exportMachineReleaseArchive(source, fixture.manifestHash, source));
  assert.equal((await readdir(source)).includes('native-payload.tar'), false, 'export must not alter its source tree');
  const bytes = archive(fixture.records), input = await retainArchive(fixture.root, 'input.tar', bytes);
  const destination = await privateChild(fixture.root, 'extract');
  await mkdir(join(destination, 'payload'), { mode: 0o700 });
  await writeFile(join(destination, 'payload/retained'), 'retained\n', { flag: 'wx', mode: 0o600 });
  await assert.rejects(extractMachineReleaseArchive(input, commitment(bytes), fixture.manifestBytes, fixture.manifestHash, destination));
  assert.equal((await readFile(join(destination, 'payload/retained'))).toString(), 'retained\n');
});

test('codec mode=0 default is defeated on wire and original zero file permissions survive round trip', nativeOptions, async () => {
  const fixture = await makeFixture('zero-mode');
  const entry = fixture.manifest.entries.find(row => row.path === 'vendor/data'); assert.ok(entry?.kind === 'file');
  entry.mode = 0;
  const manifestBytes = Buffer.from(JSON.stringify(fixture.manifest, null, 2) + '\n'), manifestHash = hash(manifestBytes);
  await writeFile(join(fixture.root, 'zero-mode-manifest.json'), manifestBytes, { flag: 'wx', mode: 0o600 });
  const source = await privateChild(fixture.root, 'source'); await writeSource(source, fixture.manifest, manifestBytes);
  const output = await privateChild(fixture.root, 'export');
  const exported = await exportMachineReleaseArchive(source, manifestHash, output);
  const destination = await privateChild(fixture.root, 'extract');
  const extracted = await extractMachineReleaseArchive(exported.path, exported, manifestBytes, manifestHash, destination);
  assert.equal((await stat(join(extracted.root, 'vendor/data'))).mode & 0o7777, 0);
});

test('manifest-authorized escaping link and link/file parent conflicts refuse before any payload exists', nativeOptions, async () => {
  const fixture = await makeFixture('manifest-graph');
  const variants: Array<[string, MachineReleaseEntry[]]> = [
    ['escaping-link', fixture.manifest.entries.map(entry => entry.kind === 'symlink' ? { ...entry, target: '../../outside' } : entry)],
    ['link-parent', [...fixture.manifest.entries, { kind: 'file', path: 'vendor/link/child', mode: 0o600, bytes: 0, sha256: hash(Buffer.alloc(0)) }]],
    ['file-parent', [...fixture.manifest.entries, { kind: 'file', path: 'vendor/data/child', mode: 0o600, bytes: 0, sha256: hash(Buffer.alloc(0)) }]],
  ];
  for (const [name, entries] of variants) {
    const directory = await privateChild(fixture.root, name), destination = await privateChild(directory, 'output');
    const manifestBytes = Buffer.from(JSON.stringify({ ...fixture.manifest, entries }, null, 2) + '\n');
    await writeFile(join(directory, 'manifest.json'), manifestBytes, { flag: 'wx', mode: 0o600 });
    const inputBytes = archive(fixture.records), input = await retainArchive(directory, 'input.tar', inputBytes);
    await assert.rejects(extractMachineReleaseArchive(input, commitment(inputBytes), manifestBytes, hash(manifestBytes), destination));
    assert.deepEqual(await readdir(destination), []);
  }
});

async function makeFixture(label: string) {
  const root = await mkdtemp('/root/gaia-release-archive-' + label + '-'); await chmod(root, 0o700);
  const directories: MachineReleaseEntry[] = ['apps', 'apps/workspace-machine-agent', 'apps/workspace-machine-agent/dist', 'vendor']
    .map(path => ({ kind: 'directory', path, mode: 0o755 }));
  const files = new Map<string, Buffer>([
    [RELEASE_ENTRYPOINT, Buffer.from('export const syntheticFixture = true;\n')],
    ['vendor/data', Buffer.from('regular fixture\n')], ['vendor/.hidden', Buffer.from('hidden fixture\n')],
  ]);
  const fileEntries: MachineReleaseEntry[] = [...files].map(([path, body]) => ({ kind: 'file', path, mode: 0o644, bytes: body.length, sha256: hash(body) }));
  const manifest: MachineAgentReleaseManifest = {
    formatVersion: 1, protocolVersion: 1, agentStateVersion: 1, nodeMajor: 24,
    architecture: process.arch === 'x64' ? 'linux/amd64' : 'linux/arm64',
    sourceRevision: 'fdd3ff60d2952096ff2413b6de17bf49c55766d2', imageId: 'sha256:' + 'a'.repeat(64),
    entrypoint: RELEASE_ENTRYPOINT, entries: [...directories, ...fileEntries, { kind: 'symlink', path: 'vendor/link', target: 'data' }],
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  const records: RecordFixture[] = [{ name: RELEASE_MANIFEST_NAME, type: '0', mode: 0o600, body: manifestBytes }];
  for (const entry of manifest.entries) {
    records.push(entry.kind === 'directory' ? { name: entry.path + '/', type: '5', mode: entry.mode, body: Buffer.alloc(0) }
      : entry.kind === 'symlink' ? { name: entry.path, type: '2', mode: 0o777, body: Buffer.alloc(0), target: entry.target }
        : { name: entry.path, type: '0', mode: entry.mode, body: files.get(entry.path) as Buffer });
  }
  await writeFile(join(root, 'fixture-manifest.json'), manifestBytes, { flag: 'wx', mode: 0o600 });

  return { root, files, manifest, manifestBytes, manifestHash: hash(manifestBytes), records };
}
type Fixture = Awaited<ReturnType<typeof makeFixture>>;
async function refusalBeforePayload(fixture: Fixture, name: string, bytes: Buffer): Promise<void> {
  const directory = await privateChild(fixture.root, name), destination = await privateChild(directory, 'output');
  const input = await retainArchive(directory, 'input.tar', bytes);
  await retain(directory, 'input-commitment.json', commitment(bytes));
  await assert.rejects(extractMachineReleaseArchive(input, commitment(bytes), fixture.manifestBytes, fixture.manifestHash, destination));
  assert.deepEqual(await readdir(destination), [], name + ' must refuse before a payload tree is created');
}

async function writeSource(root: string, manifest: MachineAgentReleaseManifest, manifestBytes: Buffer): Promise<void> {
  for (const entry of manifest.entries) {
    const path = join(root, entry.path);
    if (entry.kind === 'directory') { await mkdir(path, { mode: entry.mode }); continue; }
    if (entry.kind === 'symlink') { await symlink(entry.target, path); continue; }
    const body = entry.path === RELEASE_ENTRYPOINT ? Buffer.from('export const syntheticFixture = true;\n')
      : Buffer.from(entry.path === 'vendor/data' ? 'regular fixture\n' : 'hidden fixture\n');
    await writeFile(path, body, { flag: 'wx', mode: entry.mode }); await chmod(path, entry.mode);
  }
  await writeFile(join(root, RELEASE_MANIFEST_NAME), manifestBytes, { flag: 'wx', mode: 0o600 });
}

async function privateChild(root: string, name: string): Promise<string> {
  const path = join(root, name); await mkdir(path, { mode: 0o700 }); return path;
}

async function retainArchive(root: string, name: string, bytes: Buffer): Promise<string> {
  const path = join(root, name); await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
  assert.equal((await stat(path)).size, bytes.length); return path;
}

async function retain(root: string, name: string, value: object): Promise<void> {
  await writeFile(join(root, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}

function commitment(bytes: Buffer) { return { sha256: hash(bytes), bytes: bytes.length }; }

function archive(records: RecordFixture[]): Buffer {
  const chunks: Buffer[] = [];
  for (const record of records) chunks.push(fixtureHeader(record), record.body, Buffer.alloc((512 - record.body.length % 512) % 512));
  return Buffer.concat([...chunks, Buffer.alloc(1024)]);
}

/** Independent minimal fixture header writer, deliberately not the production exporter/codec. */
function fixtureHeader(record: RecordFixture): Buffer {
  const bytes = Buffer.alloc(512); let name = record.name, prefix = '';
  while (Buffer.byteLength(name) > 100) {
    const slash = name.indexOf('/'); assert.ok(slash >= 0);
    prefix += (prefix ? '/' : '') + name.slice(0, slash); name = name.slice(slash + 1);
  }
  assert.ok(Buffer.byteLength(prefix) <= 155); bytes.write(name, 0); bytes.write(prefix, 345);
  octal(bytes, 100, 8, record.mode); octal(bytes, 108, 8, 0); octal(bytes, 116, 8, 0);
  octal(bytes, 124, 12, record.body.length); octal(bytes, 136, 12, 0); bytes[156] = record.type.charCodeAt(0);
  if (record.target) bytes.write(record.target, 157);
  bytes.write('ustar\0', 257, 'binary'); bytes.write('00', 263); octal(bytes, 329, 8, 0); octal(bytes, 337, 8, 0);
  fixChecksum(bytes); return bytes;
}

function octal(bytes: Buffer, offset: number, width: number, value: number): void {
  bytes.write(value.toString(8).padStart(width - 1, '0') + ' ', offset);
}

function fixChecksum(bytes: Buffer): void {
  bytes.fill(32, 148, 156); let sum = 0; for (const byte of bytes) sum += byte;
  bytes.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
}
