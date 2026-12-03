import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, readlink, symlink, type FileHandle } from 'node:fs/promises';
import { dirname, isAbsolute, join, posix, relative } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { extract, pack, type Headers } from 'tar-stream';
import { assertReleaseRelativePath, MAX_RELEASE_ENTRIES, MAX_RELEASE_FILE_BYTES, MAX_RELEASE_MANIFEST_BYTES,
  parseMachineAgentReleaseManifest, RELEASE_MANIFEST_NAME, type MachineAgentReleaseManifest, type MachineReleaseEntry } from '../manifest/MachineAgentReleaseManifest.js';
import { digest, readProtectedReleaseFile } from '../manifest/MachineReleaseInventory.js';
import { syncReleasePath, syncReleasePayload } from '../installation/MachineReleaseDurability.js';
import { assertCompatibleRuntime, verifyReleaseTree } from '../verifyMachineAgentRelease.js';
import { assertArchiveDirectory, assertArchiveFile, assertArchiveOperator, assertSameDirectory, assertUnchanged,
  createArchiveFile, openArchiveInput, writeArchiveChunks } from './MachineReleaseArchiveFiles.js';
import { assertArchiveCommitment, assertUstarRepresentable, MAX_RELEASE_ARCHIVE_BYTES, strictReleaseUstarFrames,
  type ReleaseArchiveCommitment, type ReleaseUstarHeader } from './MachineReleaseUstar.js';

interface ArchivePlan {
  manifest: MachineAgentReleaseManifest;
  manifestBytes: Buffer;
  manifestSha256: string;
  entries: Map<string, MachineReleaseEntry>;
}
type BodyConsumer = (entry: MachineReleaseEntry | null, input: Readable) => Promise<void>;

/** Source-only draft: strict tree-to-bytes export; never signs, admits, selects, installs or starts. */
export async function exportMachineReleaseArchive(sourceRoot: string, manifestSha256: string, outputDirectory: string) {
  assertArchiveOperator();
  const directory = await assertArchiveDirectory(outputDirectory, true);
  const manifest = await verifyReleaseTree(sourceRoot, manifestSha256);
  const outputRelativeToSource = relative(sourceRoot, outputDirectory);
  if (!outputRelativeToSource || outputRelativeToSource !== '..' && !outputRelativeToSource.startsWith('../')
    && !isAbsolute(outputRelativeToSource)) invalid();
  const bytes = await readProtectedReleaseFile(join(sourceRoot, RELEASE_MANIFEST_NAME), MAX_RELEASE_MANIFEST_BYTES);
  const plan = archivePlan(bytes, manifestSha256);
  if (JSON.stringify(plan.manifest) !== JSON.stringify(manifest)) invalid();
  const outputPath = join(outputDirectory, 'native-payload.tar');
  const output = await createArchiveFile(outputPath);
  try {
    const result = await writeArchive(sourceRoot, output, plan);
    await output.sync();
    const outputIdentity = await assertArchiveFile(output, outputPath, MAX_RELEASE_ARCHIVE_BYTES);
    if (outputIdentity.size !== BigInt(result.bytes)) invalid();
    assertSameDirectory(directory, await assertArchiveDirectory(outputDirectory, true));
    await verifyReleaseTree(sourceRoot, manifestSha256);
    await syncReleasePath(outputDirectory, true);
    return { status: 'EXPORTED_FLAT_USTAR_BYTES_ONLY' as const, path: outputPath, ...result,
      manifestSha256, publisherAdmissionGranted: false as const };
  } finally { await output.close(); }
}

/**
 * Same-open protected input, two passes. All archive/member bytes validate before creating output.
 * Mutation during the writing pass leaves an unadmitted retained partial; no cleanup or retry.
 */
export async function extractMachineReleaseArchive(inputPath: string, commitment: ReleaseArchiveCommitment,
  manifestBytes: Buffer, manifestSha256: string, outputDirectory: string) {
  assertArchiveOperator();
  assertArchiveCommitment(commitment);
  const plan = archivePlan(manifestBytes, manifestSha256);
  assertCompatibleRuntime(plan.manifest);
  const parent = await assertArchiveDirectory(outputDirectory, true);
  const input = await openArchiveInput(inputPath);
  try {
    const identity = await assertArchiveFile(input, inputPath, MAX_RELEASE_ARCHIVE_BYTES);
    if (identity.size !== BigInt(commitment.bytes)) invalid();
    await consumeArchive(input, commitment, plan, drainVerifiedBody);
    assertUnchanged(identity, await assertArchiveFile(input, inputPath, MAX_RELEASE_ARCHIVE_BYTES));
    assertSameDirectory(parent, await assertArchiveDirectory(outputDirectory, true));
    const root = join(outputDirectory, 'payload');
    await mkdir(root, { mode: 0o700 }); // Exclusive namespace; EEXIST is a refusal.
    const rootIdentity = await assertArchiveDirectory(root, true);
    await createDirectories(root, plan.manifest.entries);
    await consumeArchive(input, commitment, plan, (entry, body) => writeBody(root, entry, body));
    assertUnchanged(identity, await assertArchiveFile(input, inputPath, MAX_RELEASE_ARCHIVE_BYTES));
    assertSameDirectory(parent, await assertArchiveDirectory(outputDirectory, true));
    assertSameDirectory(rootIdentity, await assertArchiveDirectory(root, true));
    await createLinks(root, plan.manifest.entries);
    await finishDirectoryModes(root, plan.manifest.entries);
    await verifyReleaseTree(root, manifestSha256);
    await syncReleasePayload(root, plan.manifest);
    await syncReleasePath(outputDirectory, true);
    return { status: 'VERIFIED_EXTRACTED_TREE_ONLY_NO_PUBLISHER_ADMISSION' as const,
      root, manifestSha256, archiveSha256: commitment.sha256, archiveBytes: commitment.bytes,
      publisherAdmissionGranted: false as const, installed: false as const, selected: false as const, started: false as const };
  } finally { await input.close(); }
}

function archivePlan(bytes: Buffer, expected: string): ArchivePlan {
  if (bytes.length > MAX_RELEASE_MANIFEST_BYTES || !/^[a-f0-9]{64}$/.test(expected) || digest(bytes) !== expected) invalid();
  const manifest = parseMachineAgentReleaseManifest(bytes.toString('utf8'));
  const entries = new Map(manifest.entries.map(entry => [entry.path, entry]));
  for (const entry of manifest.entries) {
    const name = entry.path + (entry.kind === 'directory' ? '/' : '');
    assertUstarRepresentable(name, entry.kind === 'symlink' ? entry.target : '');
    assertDeclaredParents(entry.path, entries);
    assertInternalArchiveLink(entry);
  }

  return { manifest, manifestBytes: Buffer.from(bytes), manifestSha256: expected, entries };
}

function assertDeclaredParents(path: string, entries: Map<string, MachineReleaseEntry>): void {
  for (let parent = posix.dirname(path); parent !== '.'; parent = posix.dirname(parent)) {
    if (entries.get(parent)?.kind !== 'directory') invalid();
  }
}

function assertInternalArchiveLink(entry: MachineReleaseEntry): void {
  if (entry.kind === 'symlink') {
    const target = posix.normalize(posix.join(posix.dirname(entry.path), entry.target));
    if (target === '.' || target === '..' || target.startsWith('../') || posix.isAbsolute(target)) invalid();
  }
}

async function consumeArchive(file: FileHandle, commitment: ReleaseArchiveCommitment, plan: ArchivePlan,
  consumer: BodyConsumer): Promise<void> {
  const raw: ReleaseUstarHeader[] = [], seen = new Set<string>();
  let cursor = 0;
  const parser = extract();
  parser.on('entry', (header: Headers, stream: Readable, next: () => void) => {
    void consumeEntry(header, stream, raw[cursor++], plan, seen, consumer).then(() => next(), error => parser.destroy(error));
  });
  await pipeline(Readable.from(strictReleaseUstarFrames(file, commitment, raw, MAX_RELEASE_ENTRIES + 1)), parser);
  if (cursor !== raw.length || seen.size !== plan.entries.size + 1 || !seen.has(RELEASE_MANIFEST_NAME)) invalid();
}

async function consumeEntry(header: Headers, body: Readable, raw: ReleaseUstarHeader | undefined,
  plan: ArchivePlan, seen: Set<string>, consumer: BodyConsumer): Promise<void> {
  assertDecodedArchiveHeader(header, raw);
  const name = archiveEntryPath(raw);
  if (seen.has(name)) invalid();
  seen.add(name); // Refuse duplicate effective paths before any consumer receives this member.
  if (name === RELEASE_MANIFEST_NAME) {
    assertEmbeddedManifestHeader(raw, plan, seen.size);
    await consumer(null, verifiedBody(body, plan.manifestBytes.length, plan.manifestSha256));
    return;
  }
  const entry = plan.entries.get(name);
  if (entry?.kind !== raw.type) invalid();
  if (entry.kind === 'file') {
    assertFileMemberHeader(raw, entry);
    await consumer(entry, verifiedBody(body, entry.bytes, entry.sha256));
    return;
  }
  assertEmptyMemberHeader(raw, entry);
  await consumer(entry, verifiedBody(body, 0, digest(Buffer.alloc(0))));
}

function assertDecodedArchiveHeader(header: Headers, raw: ReleaseUstarHeader | undefined): asserts raw is ReleaseUstarHeader {
  if (!raw || header.name !== raw.name || header.type !== raw.type || header.size !== raw.size
    || header.mode !== raw.mode || (header.linkname ?? '') !== raw.linkname) invalid();
}

function assertEmbeddedManifestHeader(raw: ReleaseUstarHeader, plan: ArchivePlan, seenCount: number): void {
  if (raw.type !== 'file' || raw.mode !== 0o600 || raw.size !== plan.manifestBytes.length || seenCount !== 1) invalid();
}

function assertFileMemberHeader(raw: ReleaseUstarHeader, entry: Extract<MachineReleaseEntry, { kind: 'file' }>): void {
  if (raw.mode !== entry.mode || raw.size !== entry.bytes) invalid();
}

function assertEmptyMemberHeader(raw: ReleaseUstarHeader, entry: Exclude<MachineReleaseEntry, { kind: 'file' }>): void {
  if (raw.size || raw.mode !== (entry.kind === 'directory' ? entry.mode : 0o777)
    || entry.kind === 'symlink' && raw.linkname !== entry.target) invalid();
}

function archiveEntryPath(header: ReleaseUstarHeader): string {
  let name = header.name;
  if (header.type === 'directory') {
    if (!name.endsWith('/')) invalid();
    name = name.slice(0, -1);
  }
  if (name !== RELEASE_MANIFEST_NAME) assertReleaseRelativePath(name);
  else if (header.type !== 'file') invalid();
  return name;
}

function verifiedBody(body: Readable, expectedBytes: number, expectedHash: string): Readable {
  return Readable.from((async function* () {
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const value of body) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value as Uint8Array);
      bytes += chunk.length;
      if (bytes > expectedBytes) invalid();
      hash.update(chunk);
      yield chunk;
    }
    if (bytes !== expectedBytes || hash.digest('hex') !== expectedHash) invalid();
  })());
}

async function drainVerifiedBody(_entry: MachineReleaseEntry | null, body: Readable): Promise<void> {
  for await (const _chunk of body) { /* Consume through EOF to validate the verified body's length and digest. */ }
}

async function createDirectories(root: string, entries: MachineReleaseEntry[]): Promise<void> {
  const directories = entries.filter(entry => entry.kind === 'directory');
  directories.sort((left, right) => left.path.split('/').length - right.path.split('/').length);
  for (const entry of directories) {
    await assertArchiveDirectory(dirname(join(root, entry.path)));
    await mkdir(join(root, entry.path), { mode: 0o700 });
  }
}

async function writeBody(root: string, entry: MachineReleaseEntry | null, body: Readable): Promise<void> {
  if (entry && entry.kind !== 'file') {
    await drainVerifiedBody(entry, body);
    return;
  }
  const path = join(root, entry?.path ?? RELEASE_MANIFEST_NAME);
  await assertArchiveDirectory(dirname(path));
  const output = await createArchiveFile(path);
  try {
    for await (const chunk of body) await output.writeFile(chunk as Buffer);
    await output.chmod(entry?.kind === 'file' ? entry.mode : 0o600);
    await output.sync();
    await assertArchiveFile(output, path, MAX_RELEASE_FILE_BYTES);
  } finally { await output.close(); }
}

async function createLinks(root: string, entries: MachineReleaseEntry[]): Promise<void> {
  for (const entry of entries) {
    if (entry.kind !== 'symlink') continue;
    await assertArchiveDirectory(dirname(join(root, entry.path)));
    await symlink(entry.target, join(root, entry.path));
    await syncReleasePath(dirname(join(root, entry.path)), true);
  }
}

async function finishDirectoryModes(root: string, entries: MachineReleaseEntry[]): Promise<void> {
  const directories = entries.filter((entry): entry is Extract<MachineReleaseEntry, { kind: 'directory' }> => entry.kind === 'directory');
  directories.sort((left, right) => right.path.split('/').length - left.path.split('/').length);
  for (const entry of directories) {
    const path = join(root, entry.path), directory = await openArchiveInput(path);
    try {
      await directory.chmod(entry.mode);
      await directory.sync();
    } finally { await directory.close(); }
  }
}

async function writeArchive(root: string, output: FileHandle, plan: ArchivePlan): Promise<ReleaseArchiveCommitment> {
  const archive = pack(), hash = createHash('sha256'), failure = new AbortController();
  let bytes = 0;
  const meter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
    bytes += chunk.length;
    if (bytes > MAX_RELEASE_ARCHIVE_BYTES) {
      callback(new Error('Machine release archive is too large'));
      return;
    }
    hash.update(chunk);
    callback(null, chunk);
  } });
  const pumping = pipeline(archive, meter,
    (chunks: AsyncIterable<Uint8Array>) => writeArchiveChunks(output, chunks, failure.signal));
  // Attach rejection handler immediately; production faults also interrupt an awaiting pack entry.
  void pumping.catch(error => {
    failure.abort(error);
    archive.destroy(error);
  });
  try {
    await packBuffer(archive, header(RELEASE_MANIFEST_NAME, 'file', 0o600, plan.manifestBytes.length), plan.manifestBytes, failure.signal);
    for (const entry of plan.manifest.entries) await packSourceEntry(archive, root, entry, failure.signal);
    archive.finalize();
    await pumping;
    const result = { sha256: hash.digest('hex'), bytes };
    assertArchiveCommitment(result);
    return result;
  } catch (error) {
    archive.destroy(error as Error);
    await pumping.catch(() => undefined);
    throw error;
  }
}
type ArchivePack = ReturnType<typeof pack>;
function packBuffer(archive: ArchivePack, fields: Headers, bytes: Buffer, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const complete = (error: Error | null = null) => {
      if (settled) return;
      settled = true;
      archive.off('error', onError);
      archive.off('close', onClose);
      signal.removeEventListener('abort', onAbort);
      if (error) reject(error); else resolve();
    };
    const onError = (error: Error) => complete(error);
    const onClose = () => complete(new Error('Machine release archive output closed before entry completion'));
    const onAbort = () => complete(signal.reason instanceof Error ? signal.reason : new Error('Machine release archive output failed'));
    archive.once('error', onError);
    archive.once('close', onClose);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }
    try {
      if (!archive.entry(fields, bytes, complete)) onClose();
    } catch (error) { complete(error as Error); }
  });
}

async function packSourceEntry(archive: ArchivePack, root: string, entry: MachineReleaseEntry, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (entry.kind === 'directory') {
    await packBuffer(archive, header(entry.path + '/', 'directory', entry.mode, 0), Buffer.alloc(0), signal);
    return;
  }
  if (entry.kind === 'symlink') {
    if (await readlink(join(root, entry.path)) !== entry.target) invalid();
    await packBuffer(archive, { ...header(entry.path, 'symlink', 0o777, 0), linkname: entry.target }, Buffer.alloc(0), signal);
    return;
  }
  const path = join(root, entry.path), source = await openArchiveInput(path);
  try {
    const identity = await assertArchiveFile(source, path, MAX_RELEASE_FILE_BYTES);
    if (identity.size !== BigInt(entry.bytes) || Number(identity.mode & 0o7777n) !== entry.mode) invalid();
    const sink = archive.entry(header(entry.path, 'file', entry.mode, entry.bytes));
    if (!sink) invalid();
    await pipeline(verifiedBody(source.createReadStream({ autoClose: false, start: 0 }), entry.bytes, entry.sha256), sink, { signal });
    assertUnchanged(identity, await assertArchiveFile(source, path, MAX_RELEASE_FILE_BYTES));
  } finally { await source.close(); }
}

function header(name: string, type: ReleaseUstarHeader['type'], mode: number, size: number): Headers {
  assertUstarRepresentable(name);
  // Conventional full POSIX st_mode includes its real file-type bits and permission bits.
  // Explicit matching type avoids inference; tar-stream 2.2.0 encodes the permission mask.
  const typeModes = { file: constants.S_IFREG, directory: constants.S_IFDIR, symlink: constants.S_IFLNK };
  return { name, type, mode: typeModes[type] | mode, size, uid: 0, gid: 0, mtime: new Date(0), uname: '', gname: '', devmajor: 0, devminor: 0 };
}

function invalid(): never { throw new Error('Machine release archive does not match the complete manifest'); }
