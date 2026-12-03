import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import crypto from 'node:crypto';
import { recoveryDeploymentDigest } from '../deployment/RecoveryDeploymentPlan.js';
import { EventEmitter } from 'node:events';
import { assertRecoveryDirectory, recoveryDirectoryPath, type RecoveryHeldDirectory } from './RecoveryPrivateFiles.js';
import { lstat, mkdir, open, readdir, realpath, statfs, type FileHandle } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { constants, type BigIntStats } from 'node:fs';
import {
  publishRecoveryCiphertextInternal,
  recoveryPublicationDirectoryInternal,
  assertRecoveryCiphertextInternal,
  type RecoveryBundleIdentity,
  type RecoveryComponent
} from './RecoveryBundle.js';

export const PHYSICAL_PAYLOAD_LIMIT = 2 ** 40;
export const PHYSICAL_MANIFEST_LIMIT = 65536;
export const PHYSICAL_SEGMENT_BYTES = 1048576;
const MAGIC = Buffer.from('GAIAPV01'),
  HEADER_BYTES = 40,
  TAG_BYTES = 16;
const FIRST_BYTES = PHYSICAL_SEGMENT_BYTES - HEADER_BYTES - TAG_BYTES;
const LATER_BYTES = PHYSICAL_SEGMENT_BYTES - TAG_BYTES;
const MAX_PLAINTEXT = PHYSICAL_PAYLOAD_LIMIT + PHYSICAL_MANIFEST_LIMIT + 4;
const MAX_SEGMENTS = 1 + Math.ceil((MAX_PLAINTEXT - FIRST_BYTES) / LATER_BYTES);
const MAX_CIPHERTEXT = MAGIC.length + HEADER_BYTES + MAX_PLAINTEXT + TAG_BYTES * MAX_SEGMENTS;
const COMPONENTS: readonly RecoveryComponent[] = [
  'machine-data',
  'application-database',
  'redis-data',
  'backend-config',
  'blob-data'
];
const DOMAIN = Buffer.from('GAIA-HYPERV-OFFLINE-V1\0', 'ascii');

export interface RecoveryPhysicalNativeIdentity {
  volume: string;
  fileId: string;
  created: string;
}
export interface RecoveryPhysicalOriginalDisk extends RecoveryPhysicalNativeIdentity {
  diskIdentifier: string;
  controllerType: 'SCSI' | 'IDE';
  controllerNumber: number;
  controllerLocation: number;
}
export interface RecoveryPhysicalOriginalVm {
  id: string;
  configurationId: string;
  creationTime: string;
  disks: RecoveryPhysicalOriginalDisk[];
}
export interface RecoveryPhysicalCoverage {
  component: RecoveryComponent;
  vmId: string;
  diskFileIds: string[];
}
export interface RecoveryPhysicalFile {
  ordinal: number;
  relativeName: string;
  sourceVmId: string;
  kind: 'configuration' | 'disk' | 'runtime';
  sourceDiskFileId: string;
  bytes: number;
  sha256: string;
  nativeFileIdentity: RecoveryPhysicalNativeIdentity;
}
export interface RecoveryPhysicalManifest extends RecoveryBundleIdentity {
  format: 'gaia-hyperv-offline-recovery';
  version: 1;
  bindingSha256: string;
  capturedAt: string;
  consistency: 'crash-consistent';
  originals: RecoveryPhysicalOriginalVm[];
  coverage: RecoveryPhysicalCoverage[];
  files: RecoveryPhysicalFile[];
}
export interface RecoveryHeldPhysicalExport {
  readonly manifest: Readonly<RecoveryPhysicalManifest>;
  readonly files: ReadonlyMap<number, FileHandle>;
}

interface PhysicalSourceManifest {
  files: readonly { ordinal: number; bytes: number; sha256: string }[];
}
interface SourceObservation {
  file: FileHandle;
  original: BigIntStats;
  entry: { ordinal: number; bytes: number; sha256: string };
}

// A rejected promise alone does not retain a completed async frame or keep Node alive.
// This owner holds actual objects and a REFERENCED positive-cadence keeper until the
// ORIGINAL accepted close promise SUCCEEDS. Node invalidates fd/emits close
// before its underlying close promise settles: neither observation grants closure.
const retainedCiphertext = new Set<PhysicalCiphertextOwner>();
class PhysicalCiphertextOwner {
  private opening?: Promise<FileHandle>;
  private actual?: FileHandle;
  private closing?: Promise<void>;
  private firstError?: { actual: unknown };
  private readonly observation = { logicalCloseObserved: false };
  private readonly observeClose: () => void;
  private readonly keeper: ReturnType<typeof setInterval>;

  constructor() {
    this.observeClose = () => {
      this.observation.logicalCloseObserved = true;
    };
    this.keeper = setInterval(() => {
      /* Retain this original owner; no retry or acceptance clock. */
    }, 250);
    retainedCiphertext.add(this);
  }

  async acquire(path: string, flags: string | number, mode?: number): Promise<FileHandle> {
    this.opening = open(path, flags, mode);
    this.actual = await this.opening; // Actual handle before listeners, stat or crypto can fail.
    check(this.actual instanceof EventEmitter, 'Original FileHandle must be a Node EventEmitter');
    this.actual.once('close', this.observeClose);
    return this.actual;
  }

  fail(error: unknown): void {
    this.firstError ??= { actual: error };
  }

  async settle(): Promise<void> {
    if (this.actual) {
      let closeSucceeded = false;
      try {
        this.closing = this.actual.close(); // Exactly one accepted close attempt, no reopen/adoption.
        await this.closing; // Even an earlier close event does not shorten this promise's lifetime.
        closeSucceeded = true;
      } catch (error) {
        this.fail(error);
      }
      // No independent OS closure authority exists at this interface after rejection.
      // Keep the exact handle, original promise/error and REFERENCED keeper permanently.
      if (!closeSucceeded) await new Promise<never>(() => {});
    }
    try {
      clearInterval(this.keeper);
    } catch (error) {
      this.fail(error);
    }
    retainedCiphertext.delete(this);
    if (this.firstError) throw this.firstError.actual;
  }
}

async function openPhysicalCiphertext(owner: PhysicalCiphertextOwner, path: string): Promise<FileHandle> {
  check(
    isAbsolute(path) && (await realpath(path)) === resolve(path),
    'Recovery file must have a canonical absolute path'
  );
  const file = await owner.acquire(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  );
  const info = await file.stat(),
    named = await lstat(path);
  check(
    info.isFile() && !named.isSymbolicLink() && info.ino === named.ino && info.dev === named.dev && info.nlink === 1,
    'Recovery input must be a single-link regular file'
  );
  if (process.platform !== 'win32')
    check(info.uid === process.getuid!() && (info.mode & 0o077) === 0, 'Recovery input must be private');

  return file;
}

/** RAW AES256-GCM-HKDF-SHA256 Streaming, fixed 1MiB segments, offset zero (Tink formal spec).
 * Public format magic precedes the RAW stream. No Tink keyset/dependency or bespoke crypto chain.
 */
export async function sealRecoveryPhysicalBundle(input: {
  exported: RecoveryHeldPhysicalExport;
  destination: string;
  key: Uint8Array;
  expectedBindingSha256: string;
  assertCurrent?: () => Promise<void>;
}): Promise<RecoveryPhysicalManifest> {
  requireKey(input.key);
  requireDigest(input.expectedBindingSha256);
  check(process.platform === 'linux', 'Physical capture requires the protected Linux keeper');
  const manifest = parseRecoveryPhysicalManifest(input.exported.manifest);
  check(manifest.bindingSha256 === input.expectedBindingSha256, 'Physical capture binding differs');
  const sources = await originalSources(manifest, input.exported.files);
  check(!/\.partial-[a-f0-9-]+$/i.test(basename(input.destination)), 'Reserved physical partial name');
  const parent = await recoveryPublicationDirectoryInternal(input.destination);
  const partial = input.destination + '.partial-' + crypto.randomUUID();
  const owner = new PhysicalCiphertextOwner();
  let derived: Buffer | undefined;
  try {
    const output = await owner.acquire(partial, 'wx', 0o600);
    const salt = crypto.randomBytes(32),
      prefix = crypto.randomBytes(7);
    const header = Buffer.concat([Buffer.from([HEADER_BYTES]), salt, prefix]);
    derived = deriveKey(input.key, header, input.expectedBindingSha256);
    const created = await output.stat({ bigint: true });
    await output.writeFile(MAGIC);
    await output.writeFile(header);
    const bytes = await encryptStream(output, header, derived, plaintext(manifest, sources));
    await output.sync();
    await input.assertCurrent?.();
    await publishRecoveryCiphertextInternal(
      output,
      partial,
      input.destination,
      created,
      parent,
      MAGIC.length + HEADER_BYTES + bytes
    );
    await input.assertCurrent?.();
    return manifest;
  } catch (error) {
    owner.fail(error);
    throw error;
  } finally {
    try {
      derived?.fill(0);
    } catch (error) {
      owner.fail(error);
    }
    await owner.settle();
  }
}

/** Authenticates the ENTIRE same held ciphertext, final flag, manifest, payload hashes and EOF.
 * Does not create plaintext output or imply import/admission authority.
 */
export async function verifyRecoveryPhysicalBundle(input: {
  path: string;
  key: Uint8Array;
  expected: RecoveryBundleIdentity;
  expectedBindingSha256: string;
}): Promise<{ manifest: RecoveryPhysicalManifest; sha256: string }> {
  requireKey(input.key);
  requireDigest(input.expectedBindingSha256);
  check(!/\.partial-[a-f0-9-]+$/i.test(basename(input.path)), 'Incomplete physical bundle');
  await recoveryPublicationDirectoryInternal(input.path);
  const owner = new PhysicalCiphertextOwner();
  let derived: Buffer | undefined;
  try {
    const file = await openPhysicalCiphertext(owner, input.path);
    const before = await file.stat();
    check(
      before.size >= MAGIC.length + HEADER_BYTES + TAG_BYTES && before.size <= MAX_CIPHERTEXT,
      'Invalid physical envelope size'
    );
    const magic = await readExact(file, MAGIC.length, 0);
    check(magic.equals(MAGIC), 'Unsupported physical bundle');
    const header = await readExact(file, HEADER_BYTES, MAGIC.length);
    derived = deriveKey(input.key, header, input.expectedBindingSha256);
    const parser = new PhysicalPlaintextVerifier(parseRecoveryPhysicalManifest),
      hash = crypto.createHash('sha256');
    hash.update(magic);
    hash.update(header);
    await decryptStream(file, before.size, header, derived, parser, hash);
    const manifest = parser.finish();
    requireIdentity(manifest, input.expected);
    check(manifest.bindingSha256 === input.expectedBindingSha256, 'Authenticated physical binding differs');
    await assertRecoveryCiphertextInternal(file, input.path, before);
    return { manifest, sha256: hash.digest('hex') };
  } catch (error) {
    owner.fail(error);
    throw error;
  } finally {
    try {
      derived?.fill(0);
    } catch (error) {
      owner.fail(error);
    }
    await owner.settle();
  }
}

function deriveKey(key: Uint8Array, header: Buffer, binding: string, domain: Buffer = DOMAIN): Buffer {
  check(header.length === HEADER_BYTES && header[0] === HEADER_BYTES, 'Invalid physical streaming header');
  return Buffer.from(
    crypto.hkdfSync('sha256', key, header.subarray(1, 33), Buffer.concat([domain, Buffer.from(binding, 'hex')]), 32)
  );
}

function nonce(header: Buffer, index: number, final: boolean, maximum: number = MAX_SEGMENTS): Buffer {
  check(Number.isSafeInteger(index) && index >= 0 && index < maximum, 'Physical segment index exceeds supported size');
  const iv = Buffer.alloc(12);
  header.copy(iv, 0, 33, 40);
  iv.writeUInt32BE(index, 7);
  iv[11] = final ? 1 : 0;
  return iv;
}

function encryptSegment(
  header: Buffer,
  key: Buffer,
  index: number,
  final: boolean,
  value: Buffer,
  maximum = MAX_SEGMENTS
): Buffer {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce(header, index, final, maximum));
  return Buffer.concat([cipher.update(value), cipher.final(), cipher.getAuthTag()]);
}

async function encryptStream(
  output: FileHandle,
  header: Buffer,
  key: Buffer,
  source: AsyncIterable<Buffer>,
  maximum = MAX_SEGMENTS
): Promise<number> {
  let pending = Buffer.alloc(FIRST_BYTES),
    used = 0,
    index = 0,
    written = 0;
  for await (const chunk of source) {
    let offset = 0;
    while (offset < chunk.length) {
      if (used === pending.length) {
        const encrypted = encryptSegment(header, key, index++, false, pending, maximum);
        await output.writeFile(encrypted);
        written += encrypted.length;
        pending = Buffer.alloc(LATER_BYTES);
        used = 0;
      }
      const size = Math.min(pending.length - used, chunk.length - offset);
      chunk.copy(pending, used, offset, offset + size);
      used += size;
      offset += size;
    }
  }
  // A full last segment is final itself; never append an extra empty final segment.
  const encrypted = encryptSegment(header, key, index, true, pending.subarray(0, used), maximum);
  await output.writeFile(encrypted);
  return written + encrypted.length;
}

async function decryptStream(
  file: FileHandle,
  bytes: number,
  header: Buffer,
  key: Buffer,
  parser: { consume(plaintext: Buffer): void },
  hash: ReturnType<typeof crypto.createHash>,
  consume?: (plaintext: Buffer) => Promise<void>,
  maximum = MAX_SEGMENTS
): Promise<void> {
  let offset = MAGIC.length + HEADER_BYTES,
    index = 0;
  while (offset < bytes) {
    const capacity = index === 0 ? PHYSICAL_SEGMENT_BYTES - HEADER_BYTES : PHYSICAL_SEGMENT_BYTES;
    const size = Math.min(capacity, bytes - offset),
      final = offset + size === bytes;
    check(size >= TAG_BYTES && (final || size === capacity), 'Truncated physical segment');
    const encrypted = await readExact(file, size, offset);
    hash.update(encrypted);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce(header, index, final, maximum));
    decipher.setAuthTag(encrypted.subarray(size - TAG_BYTES));
    let plaintext: Buffer;
    try {
      plaintext = Buffer.concat([decipher.update(encrypted.subarray(0, size - TAG_BYTES)), decipher.final()]);
    } catch {
      throw new Error('Physical bundle authentication refused');
    }
    check(index === 0 || plaintext.length > 0, 'Unexpected empty physical segment');
    parser.consume(plaintext);
    if (consume) {
      await consume(plaintext);
    }
    offset += size;
    index++;
  }
  check(index > 0 && offset === bytes, 'Physical final segment is absent');
}

async function originalSources(
  manifest: PhysicalSourceManifest,
  files: ReadonlyMap<number, FileHandle>
): Promise<SourceObservation[]> {
  check(files.size === manifest.files.length, 'Exact held physical payload membership required');
  const sources: SourceObservation[] = [],
    identities = new Set<string>();
  for (const entry of manifest.files) {
    const file = files.get(entry.ordinal);
    check(file !== undefined, 'Held physical payload absent');
    const original = await file.stat({ bigint: true });
    check(
      original.isFile() &&
        original.nlink === 1n &&
        original.size === BigInt(entry.bytes) &&
        original.uid === BigInt(process.getuid!()) &&
        (original.mode & 0o077n) === 0n,
      'Physical payload descriptor differs'
    );
    const identity = original.dev + ':' + original.ino;
    check(!identities.has(identity), 'Aliased held physical payload');
    identities.add(identity);
    sources.push({ file, original, entry });
  }
  return sources;
}

async function* plaintext(manifest: PhysicalSourceManifest, sources: SourceObservation[]): AsyncIterable<Buffer> {
  const encoded = Buffer.from(JSON.stringify(manifest)),
    prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(encoded.length);
  yield prefix;
  yield encoded;
  for (const source of sources) {
    let bytes = 0;
    const hash = crypto.createHash('sha256');
    while (bytes < source.entry.bytes) {
      const chunk = await readExact(source.file, Math.min(65536, source.entry.bytes - bytes), bytes);
      bytes += chunk.length;
      hash.update(chunk);
      yield chunk;
    }
    check(
      bytes === source.entry.bytes && hash.digest('hex') === source.entry.sha256,
      'Physical source content differs'
    );
    const after = await source.file.stat({ bigint: true });
    check(
      ['dev', 'ino', 'size', 'ctimeNs', 'mtimeNs', 'mode', 'uid', 'gid', 'nlink'].every(
        (name) => Reflect.get(source.original, name) === Reflect.get(after, name)
      ),
      'Original physical descriptor changed'
    );
  }
}

class PhysicalPlaintextVerifier<M extends PhysicalSourceManifest> {
  constructor(private readonly decode: (input: unknown) => M) {}
  private prefix = Buffer.alloc(0);
  private manifest?: M;
  private index = 0;
  private bytes = 0;
  private total = 0;
  private hash = crypto.createHash('sha256');

  consume(chunk: Buffer): void {
    this.total += chunk.length;
    check(this.total <= MAX_PLAINTEXT, 'Physical plaintext exceeds supported size');
    let offset = this.readManifest(chunk);
    if (!this.manifest) return;
    while (offset < chunk.length) {
      const entry = this.manifest.files[this.index];
      check(entry !== undefined, 'Extra physical payload bytes');
      const size = Math.min(entry.bytes - this.bytes, chunk.length - offset);
      this.hash.update(chunk.subarray(offset, offset + size));
      this.bytes += size;
      offset += size;
      if (this.bytes === entry.bytes) {
        check(this.hash.digest('hex') === entry.sha256, 'Authenticated physical payload checksum differs');
        this.index++;
        this.bytes = 0;
        this.hash = crypto.createHash('sha256');
      }
    }
  }

  private readManifest(chunk: Buffer): number {
    if (this.manifest) return 0;
    let offset = 0;
    while (offset < chunk.length && !this.manifest) {
      const expected = this.prefix.length < 4 ? 4 : 4 + this.prefix.readUInt32BE(0);
      check(expected >= 4 && expected <= PHYSICAL_MANIFEST_LIMIT + 4, 'Invalid physical manifest length');
      const size = Math.min(expected - this.prefix.length, chunk.length - offset);
      this.prefix = Buffer.concat([this.prefix, chunk.subarray(offset, offset + size)]);
      offset += size;
      if (this.prefix.length >= 4) {
        const length = this.prefix.readUInt32BE(0);
        check(length > 0 && length <= PHYSICAL_MANIFEST_LIMIT, 'Invalid physical manifest length');
        if (this.prefix.length === length + 4) {
          const encoded = this.prefix.subarray(4);
          const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(encoded));
          this.manifest = this.decode(parsed);
          check(Buffer.from(JSON.stringify(this.manifest)).equals(encoded), 'Noncanonical physical manifest');
          this.prefix = Buffer.alloc(0);
        }
      }
    }
    return offset;
  }

  finish(): M {
    check(this.manifest?.files.length === this.index && this.bytes === 0, 'Truncated physical plaintext');
    check(
      this.total ===
        4 +
          Buffer.byteLength(JSON.stringify(this.manifest)) +
          this.manifest.files.reduce((sum, entry) => sum + entry.bytes, 0),
      'Physical plaintext length differs'
    );
    return this.manifest;
  }
}

export function parseRecoveryPhysicalManifest(input: unknown): RecoveryPhysicalManifest {
  const row = record(input, [
    'format',
    'version',
    'backupId',
    'machineId',
    'computerId',
    'assignmentGeneration',
    'bindingSha256',
    'capturedAt',
    'consistency',
    'originals',
    'coverage',
    'files'
  ]);
  check(
    row.format === 'gaia-hyperv-offline-recovery' && row.version === 1 && row.consistency === 'crash-consistent',
    'Unsupported physical capture mode'
  );
  const originals = array(row.originals, 8).map(originalVm),
    coverage = array(row.coverage, 5).map(coverageRow);
  const files = array(row.files, 256).map(fileRow);
  const manifest: RecoveryPhysicalManifest = {
    format: 'gaia-hyperv-offline-recovery',
    version: 1,
    backupId: uuid(row.backupId),
    machineId: uuid(row.machineId),
    computerId: uuid(row.computerId),
    assignmentGeneration: integer(row.assignmentGeneration, 1, Number.MAX_SAFE_INTEGER),
    bindingSha256: digest(row.bindingSha256),
    capturedAt: timestamp(row.capturedAt),
    consistency: 'crash-consistent',
    originals,
    coverage,
    files
  };
  validateInventory(manifest);
  check(
    Buffer.byteLength(JSON.stringify(manifest)) <= PHYSICAL_MANIFEST_LIMIT,
    'Physical manifest exceeds supported size'
  );
  return manifest;
}

function originalVm(input: unknown): RecoveryPhysicalOriginalVm {
  const row = record(input, ['id', 'configurationId', 'creationTime', 'disks']);
  return {
    ...originalVmHeader({ id: row.id, configurationId: row.configurationId, creationTime: row.creationTime }),
    disks: array(row.disks, 256).map(originalDisk)
  };
}

function originalVmHeader(input: unknown): Omit<RecoveryPhysicalOriginalVm, 'disks'> {
  const row = record(input, ['id', 'configurationId', 'creationTime']);
  return {
    id: uuid(row.id),
    configurationId: text(row.configurationId, 512),
    creationTime: originalTimestamp(row.creationTime)
  };
}
export {
  fileRow as parsePhysicalExportFileInternal,
  originalDisk as parsePhysicalOriginalDiskInternal,
  originalVmHeader as parsePhysicalOriginalVmHeaderInternal
};
function originalDisk(input: unknown): RecoveryPhysicalOriginalDisk {
  const row = record(input, [
    'volume',
    'fileId',
    'created',
    'diskIdentifier',
    'controllerType',
    'controllerNumber',
    'controllerLocation'
  ]);
  check(row.controllerType === 'SCSI' || row.controllerType === 'IDE', 'Unknown physical controller');
  return {
    ...nativeIdentity({ volume: row.volume, fileId: row.fileId, created: row.created }),
    diskIdentifier: uuid(row.diskIdentifier),
    controllerType: row.controllerType,
    controllerNumber: integer(row.controllerNumber, 0, 255),
    controllerLocation: integer(row.controllerLocation, 0, 255)
  };
}

function coverageRow(input: unknown): RecoveryPhysicalCoverage {
  const row = record(input, ['component', 'vmId', 'diskFileIds']);
  return {
    component: component(row.component),
    vmId: uuid(row.vmId),
    diskFileIds: array(row.diskFileIds, 256).map((value) => hexadecimal(value, 16))
  };
}

function fileRow(input: unknown): RecoveryPhysicalFile {
  const row = record(input, [
    'ordinal',
    'relativeName',
    'sourceVmId',
    'kind',
    'sourceDiskFileId',
    'bytes',
    'sha256',
    'nativeFileIdentity'
  ]);
  check(row.kind === 'configuration' || row.kind === 'disk' || row.kind === 'runtime', 'Unknown physical export file');
  const name = text(row.relativeName, 1024);
  check(
    !name.startsWith('/') &&
      name
        .split('/')
        .every(
          (segment) =>
            segment.length > 0 &&
            segment !== '.' &&
            segment !== '..' &&
            !/[\\:"<>|?*]/.test(segment) &&
            !/[. ]$/.test(segment)
        ),
    'Unsafe physical relative name'
  );
  const sourceDiskFileId = row.kind === 'disk' ? hexadecimal(row.sourceDiskFileId, 16) : text(row.sourceDiskFileId, 4);
  check(row.kind === 'disk' || sourceDiskFileId === 'none', 'Unexpected source disk association');

  return {
    ordinal: integer(row.ordinal, 0, 255),
    relativeName: name,
    sourceVmId: uuid(row.sourceVmId),
    kind: row.kind,
    sourceDiskFileId,
    bytes: integer(row.bytes, 1, PHYSICAL_PAYLOAD_LIMIT),
    sha256: digest(row.sha256),
    nativeFileIdentity: nativeIdentity(row.nativeFileIdentity)
  };
}

function nativeIdentity(input: unknown): RecoveryPhysicalNativeIdentity {
  const row = record(input, ['volume', 'fileId', 'created']);
  return {
    volume: hexadecimal(row.volume, 8),
    fileId: hexadecimal(row.fileId, 16),
    created: hexadecimal(row.created, 16)
  };
}

function validateInventory(manifest: RecoveryPhysicalManifest): void {
  check(new Set(manifest.originals.map((vm) => vm.id)).size === manifest.originals.length, 'Duplicate original VM');
  check(
    manifest.coverage.length === 5 && manifest.coverage.every((row, index) => row.component === COMPONENTS[index]),
    'Complete ordered physical domain coverage required'
  );
  const names = new Set<string>(),
    native = new Set<string>();
  let total = 0;
  for (const [index, file] of manifest.files.entries()) {
    check(
      file.ordinal === index && !names.has(file.relativeName.toLowerCase()),
      'Physical file order or alias differs'
    );
    names.add(file.relativeName.toLowerCase());
    const key = file.nativeFileIdentity.volume + ':' + file.nativeFileIdentity.fileId;
    check(!native.has(key), 'Aliased physical export file');
    native.add(key);
    const vm = manifest.originals.find((value) => value.id === file.sourceVmId);
    check(vm !== undefined, 'Foreign export VM');
    if (file.kind === 'disk')
      check(
        vm.disks.some((disk) => disk.fileId === file.sourceDiskFileId),
        'Foreign exported disk'
      );
    total += file.bytes;
    check(total <= PHYSICAL_PAYLOAD_LIMIT, 'Physical capture exceeds supported size');
  }
  for (const vm of manifest.originals) {
    check(
      manifest.files.filter((file) => file.sourceVmId === vm.id && file.kind === 'configuration').length === 1,
      'Exact original configuration payload required'
    );
    check(
      new Set(vm.disks.map((disk) => disk.volume + ':' + disk.fileId)).size === vm.disks.length,
      'Duplicate source disk'
    );
    check(new Set(vm.disks.map((disk) => disk.fileId)).size === vm.disks.length, 'Ambiguous source disk association');
    for (const disk of vm.disks)
      check(
        manifest.files.filter(
          (file) => file.sourceVmId === vm.id && file.kind === 'disk' && file.sourceDiskFileId === disk.fileId
        ).length === 1,
        'Every original disk must be exported exactly once'
      );
  }
  for (const row of manifest.coverage) {
    const vm = manifest.originals.find((value) => value.id === row.vmId);
    check(vm !== undefined, 'Foreign physical coverage VM');
    check(
      new Set(row.diskFileIds).size === row.diskFileIds.length &&
        row.diskFileIds.every((id) => vm.disks.some((disk) => disk.fileId === id)),
      'Physical coverage disk differs'
    );
  }
}

function requireIdentity(actual: RecoveryBundleIdentity, expected: RecoveryBundleIdentity): void {
  for (const name of ['backupId', 'machineId', 'computerId', 'assignmentGeneration'] as const)
    check(actual[name] === expected[name], 'Physical identity or assignment differs');
}

async function readExact(file: FileHandle, bytes: number, position: number): Promise<Buffer> {
  const buffer = Buffer.alloc(bytes);
  let used = 0;
  while (used < bytes) {
    const value = await file.read(buffer, used, bytes - used, position + used);
    check(value.bytesRead > 0 && value.bytesRead <= bytes - used, 'Truncated physical envelope');
    used += value.bytesRead;
  }
  return buffer;
}

function record(input: unknown, fields: readonly string[]): Record<string, unknown> {
  check(input !== null && typeof input === 'object' && !Array.isArray(input), 'Physical object required');
  check(
    Object.getPrototypeOf(input) === Object.prototype || Object.getPrototypeOf(input) === null,
    'Plain physical object required'
  );
  const row = input as Record<string, unknown>;
  check(
    Object.keys(row).length === fields.length && Object.keys(row).every((name) => fields.includes(name)),
    'Physical object fields differ'
  );
  return row;
}

function array(input: unknown, maximum: number): unknown[] {
  check(Array.isArray(input) && input.length > 0 && input.length <= maximum, 'Invalid physical inventory bound');
  return input;
}

function text(input: unknown, maximum: number): string {
  check(
    typeof input === 'string' &&
      input.length > 0 &&
      Buffer.byteLength(input) <= maximum &&
      // eslint-disable-next-line no-control-regex -- Physical inventory identifiers must reject control characters.
      !/[\u0000-\u001f\u007f]/.test(input),
    'Invalid physical text'
  );
  return input;
}

function hexadecimal(input: unknown, length: number): string {
  const value = text(input, length);
  check(value.length === length && /^[a-f0-9]+$/.test(value), 'Invalid physical native identity');
  return value;
}

function digest(input: unknown): string {
  const value = text(input, 64);
  requireDigest(value);
  return value;
}

function requireDigest(value: string): void {
  check(/^[a-f0-9]{64}$/.test(value), 'Invalid physical digest');
}

function uuid(input: unknown): string {
  const value = text(input, 36);
  check(/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value), 'Invalid physical UUID');
  return value;
}

function timestamp(input: unknown): string {
  const value = text(input, 32);
  check(!Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value, 'Invalid physical timestamp');
  return value;
}

function originalTimestamp(input: unknown): string {
  const value = text(input, 32);
  check(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(?:\d{4})?Z$/.test(value) && !Number.isNaN(Date.parse(value)),
    'Invalid original VM timestamp'
  );
  return value;
}

function integer(input: unknown, minimum: number, maximum: number): number {
  check(
    typeof input === 'number' && Number.isSafeInteger(input) && input >= minimum && input <= maximum,
    'Invalid physical integer'
  );
  return input;
}

function component(input: unknown): RecoveryComponent {
  for (const name of COMPONENTS) {
    if (input === name) return name;
  }
  throw new Error('Unknown physical domain');
}

function requireKey(key: Uint8Array): void {
  check(key.byteLength === 32, 'Physical encryption requires an externally escrowed32-byte key');
}

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export interface RecoveryExecutionPhysicalManifest {
  format: 'gaia-current-execution-source-export';
  version: 1;
  operationId: string;
  instructionSha256: string;
  nativeSelectionSha256: string;
  hostUuid: string;
  sourceOriginalSha256: string;
  sourceIdentitySha256: string;
  bindingSha256: string;
  exclusionSha256: string;
  capturedAt: string;
  consistency: 'crash-consistent';
  original: RecoveryPhysicalOriginalVm;
  coverage: { component: 'machine-data'; vmId: string; diskFileIds: string[] };
  files: RecoveryPhysicalFile[];
}
export interface RecoveryCurrentCompositeFile {
  ordinal: number;
  relativeName: string;
  participant: 'azure-backend' | 'execution' | 'blobs' | 'source-first' | 'source-inspection';
  kind:
    | 'backend-disk'
    | 'execution-configuration'
    | 'execution-disk'
    | 'execution-runtime'
    | 'sealed-blobs'
    | 'source-first-runtime'
    | 'source-semantic-records';
  bytes: number;
  sha256: string;
}
export interface RecoveryCurrentSourceInspectionReference {
  version: 1;
  profile: 'gaia-current-composite-source-inspection-v1';
  physicalManifestSha256: string;
  physicalBindingSha256: string;
  fileOrdinal: number;
  streamSha256: string;
  nativeBindingSha256: string;
  sourceSha256: string;
  roots: { sqlSha256: string; filesystemSha256: string; effectsSha256: string; historySha256: string };
}
export interface RecoveryCurrentCompositePhysicalManifest extends RecoveryBundleIdentity {
  format: 'gaia-current-composite-physical-capture';
  version: 1;
  operationId: string;
  instructionSha256: string;
  enrollmentSha256: string;
  bindingSha256: string;
  capturedAt: string;
  consistency: 'crash-consistent';
  backend: {
    sourceCutSha256: string;
    sourceImagesSha256: string;
    authorityEtag: string;
    blobSeal: { account: string; generation: number; authorityEtag: string; pendingCount: 0 };
    snapshots: {
      resourceId: string;
      sourceDiskResourceId: string;
      sourceDiskUniqueId: string;
      snapshotUniqueId: string;
      diskBytes: number;
      fileOrdinal: number;
    }[];
  };
  execution: RecoveryExecutionPhysicalManifest;
  sourceFirstRuntimeSha256: string;
  sourceInspection?: RecoveryCurrentSourceInspectionReference;
  components: {
    component: RecoveryComponent;
    participant: 'azure-backend' | 'execution' | 'blobs';
    fileOrdinals: number[];
  }[];
  files: RecoveryCurrentCompositeFile[];
}
export interface RecoveryHeldCurrentCompositePhysicalExport {
  manifest: RecoveryCurrentCompositePhysicalManifest;
  files: ReadonlyMap<number, FileHandle>;
}

export function parseRecoveryExecutionPhysicalManifest(input: unknown): RecoveryExecutionPhysicalManifest {
  const row = record(input, [
    'format',
    'version',
    'operationId',
    'instructionSha256',
    'nativeSelectionSha256',
    'hostUuid',
    'sourceOriginalSha256',
    'sourceIdentitySha256',
    'bindingSha256',
    'exclusionSha256',
    'capturedAt',
    'consistency',
    'original',
    'coverage',
    'files'
  ]);
  check(
    row.format === 'gaia-current-execution-source-export' &&
      row.version === 1 &&
      row.consistency === 'crash-consistent',
    'Only explicit current execution physical source DATA'
  );
  const original = originalVm(row.original),
    coverage = record(row.coverage, ['component', 'vmId', 'diskFileIds']),
    files = array(row.files, 256).map(fileRow);
  check(
    coverage.component === 'machine-data' && coverage.vmId === original.id,
    'Execution participant covers exactly its original machine-data'
  );
  const diskFileIds = array(coverage.diskFileIds, 256).map((value) => hexadecimal(value, 16));
  check(
    new Set(diskFileIds).size === diskFileIds.length &&
      diskFileIds.length === original.disks.length &&
      original.disks.every((disk) => diskFileIds.includes(disk.fileId)),
    'Complete execution disk coverage required'
  );
  const names = new Set<string>(),
    native = new Set<string>();
  let total = 0;
  for (const [index, file] of files.entries()) {
    check(
      file.ordinal === index && file.sourceVmId === original.id && !names.has(file.relativeName.toLowerCase()),
      'Execution file ordinal/name/VM differs'
    );
    names.add(file.relativeName.toLowerCase());
    const identity = file.nativeFileIdentity.volume + ':' + file.nativeFileIdentity.fileId;
    check(!native.has(identity), 'Aliased execution export file');
    native.add(identity);
    total += file.bytes;
    check(total <= PHYSICAL_PAYLOAD_LIMIT, 'Execution export exceeds bound');
  }
  check(files.filter((file) => file.kind === 'configuration').length === 1, 'Exactly one original VM configuration');
  check(
    new Set(original.disks.map((disk) => disk.fileId)).size === original.disks.length,
    'Ambiguous source disk identity'
  );
  for (const disk of original.disks)
    check(
      files.filter((file) => file.kind === 'disk' && file.sourceDiskFileId === disk.fileId).length === 1,
      'Each original disk exported exactly once'
    );
  check(
    files.every((file) => file.kind !== 'disk' || original.disks.some((disk) => disk.fileId === file.sourceDiskFileId)),
    'Foreign execution disk'
  );
  const value: RecoveryExecutionPhysicalManifest = {
    format: row.format,
    version: 1,
    operationId: uuid(row.operationId),
    instructionSha256: digest(row.instructionSha256),
    nativeSelectionSha256: digest(row.nativeSelectionSha256),
    hostUuid: uuid(row.hostUuid),
    sourceOriginalSha256: digest(row.sourceOriginalSha256),
    sourceIdentitySha256: digest(row.sourceIdentitySha256),
    bindingSha256: digest(row.bindingSha256),
    exclusionSha256: digest(row.exclusionSha256),
    capturedAt: timestamp(row.capturedAt),
    consistency: 'crash-consistent',
    original,
    coverage: { component: 'machine-data', vmId: original.id, diskFileIds },
    files
  };
  check(Buffer.byteLength(JSON.stringify(value)) <= PHYSICAL_MANIFEST_LIMIT, 'Current execution manifest overflow');
  return value;
}

export function parseCurrentCompositePhysicalManifest(input: unknown): RecoveryCurrentCompositePhysicalManifest {
  const row = record(input, [
    'format',
    'version',
    'backupId',
    'machineId',
    'computerId',
    'assignmentGeneration',
    'operationId',
    'instructionSha256',
    'enrollmentSha256',
    'bindingSha256',
    'capturedAt',
    'consistency',
    'backend',
    'execution',
    'sourceFirstRuntimeSha256',
    'components',
    'files',
    ...(input !== null && typeof input === 'object' && Object.hasOwn(input, 'sourceInspection')
      ? ['sourceInspection']
      : [])
  ]);
  check(
    row.format === 'gaia-current-composite-physical-capture' &&
      row.version === 1 &&
      row.consistency === 'crash-consistent',
    'Explicit current composite physical DATA required'
  );
  const execution = parseRecoveryExecutionPhysicalManifest(row.execution),
    backend = record(row.backend, ['sourceCutSha256', 'sourceImagesSha256', 'authorityEtag', 'blobSeal', 'snapshots']);
  const seal = record(backend.blobSeal, ['account', 'generation', 'authorityEtag', 'pendingCount']);
  check(
    seal.pendingCount === 0 && typeof seal.account === 'string' && /^[a-z0-9]{3,24}$/.test(seal.account),
    'Actual sealed original account required'
  );
  const strong = (value: unknown) => {
    const v = text(value, 256);
    check(/^"[^"\r\n]{1,254}"$/.test(v), 'Actual strong source ETag');
    return v;
  };
  const files = array(row.files, 512).map((input) => {
    const f = record(input, ['ordinal', 'relativeName', 'participant', 'kind', 'bytes', 'sha256']);
    const relativeName = text(f.relativeName, 1024);
    check(
      !relativeName.startsWith('/') &&
        relativeName.split('/').every((p) => p && p !== '.' && p !== '..' && !/[\\:"<>|?*]/.test(p)),
      'Closed composite relative name'
    );
    check(
      ['azure-backend', 'execution', 'blobs', 'source-first', 'source-inspection'].includes(String(f.participant)) &&
        [
          'backend-disk',
          'execution-configuration',
          'execution-disk',
          'execution-runtime',
          'sealed-blobs',
          'source-first-runtime',
          'source-semantic-records'
        ].includes(String(f.kind)),
      'Exact composite file role'
    );
    return {
      ordinal: integer(f.ordinal, 0, 511),
      relativeName,
      participant: f.participant as RecoveryCurrentCompositeFile['participant'],
      kind: f.kind as RecoveryCurrentCompositeFile['kind'],
      bytes: integer(f.bytes, 1, PHYSICAL_PAYLOAD_LIMIT),
      sha256: digest(f.sha256)
    };
  });
  check(
    files.every((file, index) => file.ordinal === index) &&
      new Set(files.map((file) => file.relativeName.toLowerCase())).size === files.length,
    'Composite file census/order/alias differs'
  );
  check(
    files.reduce((sum, file) => sum + file.bytes, 0) <= PHYSICAL_PAYLOAD_LIMIT,
    'Combined physical payload exceeds original one-TiB bound'
  );
  const snapshots = array(backend.snapshots, 64).map((input) => {
    const r = record(input, [
      'resourceId',
      'sourceDiskResourceId',
      'sourceDiskUniqueId',
      'snapshotUniqueId',
      'diskBytes',
      'fileOrdinal'
    ]);
    const ordinal = integer(r.fileOrdinal, 0, files.length - 1),
      file = files[ordinal],
      diskBytes = integer(r.diskBytes, 512, PHYSICAL_PAYLOAD_LIMIT);
    check(
      file.participant === 'azure-backend' && file.kind === 'backend-disk' && file.bytes === diskBytes + 512,
      'Exact original fixed-VHD source payload'
    );
    return {
      resourceId: text(r.resourceId, 2048),
      sourceDiskResourceId: text(r.sourceDiskResourceId, 2048),
      sourceDiskUniqueId: uuid(r.sourceDiskUniqueId),
      snapshotUniqueId: uuid(r.snapshotUniqueId),
      diskBytes,
      fileOrdinal: ordinal
    };
  });
  check(
    new Set(snapshots.map((r) => r.resourceId)).size === snapshots.length &&
      new Set(snapshots.map((r) => r.sourceDiskResourceId)).size === snapshots.length &&
      new Set(snapshots.map((r) => r.fileOrdinal)).size === snapshots.length,
    'Aliased backend source/snapshot/payload'
  );
  check(
    files.filter((f) => f.participant === 'azure-backend').length === snapshots.length,
    'Missing/extra backend payload'
  );
  const native = files.filter((f) => f.participant === 'execution');
  check(native.length === execution.files.length, 'Complete execution export payload required');
  native.forEach((file, index) => {
    const original = execution.files[index];
    check(
      file.kind === 'execution-' + original.kind && file.bytes === original.bytes && file.sha256 === original.sha256,
      'Execution payload differs from original native export'
    );
  });
  const first = files.filter((f) => f.participant === 'source-first'),
    blobs = files.filter((f) => f.participant === 'blobs');
  check(
    first.length === 1 &&
      first[0].kind === 'source-first-runtime' &&
      first[0].sha256 === digest(row.sourceFirstRuntimeSha256) &&
      first[0].bytes <= 262144 &&
      blobs.length === 1 &&
      blobs[0].kind === 'sealed-blobs',
    'Exact genuine FIRST runtime and sealed Blob archive'
  );
  const components = array(row.components, 5).map(
    (input): RecoveryCurrentCompositePhysicalManifest['components'][number] => {
      const c = record(input, ['component', 'participant', 'fileOrdinals']),
        comp = component(c.component);
      check(
        c.participant === 'azure-backend' || c.participant === 'execution' || c.participant === 'blobs',
        'Composite participant'
      );
      const ordinals = array(c.fileOrdinals, 512).map((v) => integer(v, 0, files.length - 1));
      check(new Set(ordinals).size === ordinals.length, 'Duplicate coverage file');
      const expected = files.filter((f) => f.participant === c.participant).map((f) => f.ordinal);
      check(JSON.stringify(ordinals) === JSON.stringify(expected), 'Complete participant coverage only');
      check(
        (comp === 'machine-data') === (c.participant === 'execution') &&
          (comp === 'blob-data') === (c.participant === 'blobs'),
        'Domain/participant substitution refused'
      );
      return { component: comp, participant: c.participant, fileOrdinals: ordinals };
    }
  );
  check(
    components.length === 5 && components.every((c, index) => c.component === COMPONENTS[index]),
    'Complete ordered five-component physical coverage'
  );
  const value: RecoveryCurrentCompositePhysicalManifest = {
    format: row.format,
    version: 1,
    backupId: uuid(row.backupId),
    machineId: uuid(row.machineId),
    computerId: uuid(row.computerId),
    assignmentGeneration: integer(row.assignmentGeneration, 1, Number.MAX_SAFE_INTEGER),
    operationId: uuid(row.operationId),
    instructionSha256: digest(row.instructionSha256),
    enrollmentSha256: digest(row.enrollmentSha256),
    bindingSha256: digest(row.bindingSha256),
    capturedAt: timestamp(row.capturedAt),
    consistency: 'crash-consistent',
    backend: {
      sourceCutSha256: digest(backend.sourceCutSha256),
      sourceImagesSha256: digest(backend.sourceImagesSha256),
      authorityEtag: strong(backend.authorityEtag),
      blobSeal: {
        account: seal.account,
        generation: integer(seal.generation, 1, Number.MAX_SAFE_INTEGER),
        authorityEtag: strong(seal.authorityEtag),
        pendingCount: 0
      },
      snapshots
    },
    execution,
    sourceFirstRuntimeSha256: digest(row.sourceFirstRuntimeSha256),
    components,
    files
  };
  const semantic = files.filter((file) => file.participant === 'source-inspection');
  if (Object.hasOwn(row, 'sourceInspection')) {
    const x = record(row.sourceInspection, [
        'version',
        'profile',
        'physicalManifestSha256',
        'physicalBindingSha256',
        'fileOrdinal',
        'streamSha256',
        'nativeBindingSha256',
        'sourceSha256',
        'roots'
      ]),
      roots = record(x.roots, ['sqlSha256', 'filesystemSha256', 'effectsSha256', 'historySha256']);
    check(
      x.version === 1 && x.profile === 'gaia-current-composite-source-inspection-v1' && semantic.length === 1,
      'One explicit authenticated source inspection'
    );
    const fileOrdinal = integer(x.fileOrdinal, 0, files.length - 1),
      file = files[fileOrdinal];
    check(
      fileOrdinal === files.length - 1 &&
        file === semantic[0] &&
        file.kind === 'source-semantic-records' &&
        file.relativeName === 'source/current-observation.wire' &&
        file.bytes <= 16777216,
      'Sole complete source observation file must be last'
    );
    const reference: RecoveryCurrentSourceInspectionReference = {
      version: 1,
      profile: 'gaia-current-composite-source-inspection-v1',
      physicalManifestSha256: digest(x.physicalManifestSha256),
      physicalBindingSha256: digest(x.physicalBindingSha256),
      fileOrdinal,
      streamSha256: digest(x.streamSha256),
      nativeBindingSha256: digest(x.nativeBindingSha256),
      sourceSha256: digest(x.sourceSha256),
      roots: {
        sqlSha256: digest(roots.sqlSha256),
        filesystemSha256: digest(roots.filesystemSha256),
        effectsSha256: digest(roots.effectsSha256),
        historySha256: digest(roots.historySha256)
      }
    };
    // Reconstruct only pre-inspection physical DATA. No old native/HTTP response
    // or original closed-owner capability is reconstructed or adopted here.
    const physical = parseCurrentCompositePhysicalManifest({
      ...value,
      bindingSha256: reference.physicalBindingSha256,
      files: files.slice(0, -1)
    });
    check(
      recoveryDeploymentDigest(physical) === reference.physicalManifestSha256,
      'Source-Q binds exact complete original physical manifest'
    );
    check(
      value.bindingSha256 ===
        recoveryDeploymentDigest({
          domain: 'GAIA-CURRENT-COMPOSITE-WITH-SOURCE-V1',
          physicalBindingSha256: reference.physicalBindingSha256,
          physicalManifestSha256: reference.physicalManifestSha256,
          sourceInspection: reference,
          file
        }),
      'Whole physical and semantic source binding differs'
    );
    value.sourceInspection = reference;
  } else
    check(
      semantic.length === 0 && files.every((file) => file.kind !== 'source-semantic-records'),
      'No unbound semantic source payload'
    );
  check(
    files.every((file) =>
      file.kind === 'source-semantic-records'
        ? file.participant === 'source-inspection'
        : file.participant !== 'source-inspection'
    ),
    'Source inspection participant/kind substitution'
  );
  check(
    value.operationId === execution.operationId && value.instructionSha256 === execution.instructionSha256,
    'Same original composite/execution operation'
  );
  check(
    Buffer.byteLength(JSON.stringify(value)) <= PHYSICAL_MANIFEST_LIMIT,
    'Composite manifest exceeds original bound'
  );
  return value;
}
const CURRENT_MAGIC = Buffer.from('GAIACQ01'),
  CURRENT_DOMAIN = Buffer.from('GAIA-CURRENT-COMPOSITE-PHYSICAL-CAPTURE-V1\0', 'ascii');

export async function sealCurrentCompositePhysicalBundle(input: {
  exported: RecoveryHeldCurrentCompositePhysicalExport;
  destination: string;
  key: Uint8Array;
  expectedBindingSha256: string;
  assertCurrent?: () => Promise<void>;
}): Promise<RecoveryCurrentCompositePhysicalManifest> {
  requireKey(input.key);
  requireDigest(input.expectedBindingSha256);
  check(process.platform === 'linux', 'Physical capture requires the protected Linux keeper');
  const manifest = parseCurrentCompositePhysicalManifest(input.exported.manifest);
  check(manifest.bindingSha256 === input.expectedBindingSha256, 'Physical capture binding differs');
  const sources = await originalSources(manifest, input.exported.files);
  check(!/\.partial-[a-f0-9-]+$/i.test(basename(input.destination)), 'Reserved physical partial name');
  const parent = await recoveryPublicationDirectoryInternal(input.destination);
  const partial = input.destination + '.partial-' + crypto.randomUUID();
  const owner = new PhysicalCiphertextOwner();
  let derived: Buffer | undefined;
  try {
    const output = await owner.acquire(partial, 'wx', 0o600);
    const salt = crypto.randomBytes(32),
      prefix = crypto.randomBytes(7);
    const header = Buffer.concat([Buffer.from([HEADER_BYTES]), salt, prefix]);
    derived = deriveKey(input.key, header, input.expectedBindingSha256, CURRENT_DOMAIN);
    const created = await output.stat({ bigint: true });
    await output.writeFile(CURRENT_MAGIC);
    await output.writeFile(header);
    const bytes = await encryptStream(output, header, derived, plaintext(manifest, sources));
    await output.sync();
    await input.assertCurrent?.();
    await publishRecoveryCiphertextInternal(
      output,
      partial,
      input.destination,
      created,
      parent,
      CURRENT_MAGIC.length + HEADER_BYTES + bytes
    );
    await input.assertCurrent?.();
    return manifest;
  } catch (error) {
    owner.fail(error);
    throw error;
  } finally {
    try {
      derived?.fill(0);
    } catch (error) {
      owner.fail(error);
    }
    await owner.settle();
  }
}

/** Authenticates the ENTIRE same held ciphertext, final flag, manifest, payload hashes and EOF.
 * Does not create plaintext output or imply import/admission authority.
 */
export async function verifyCurrentCompositePhysicalBundle(input: {
  path: string;
  key: Uint8Array;
  expected: RecoveryBundleIdentity;
  expectedBindingSha256: string;
}): Promise<{ manifest: RecoveryCurrentCompositePhysicalManifest; sha256: string }> {
  requireKey(input.key);
  requireDigest(input.expectedBindingSha256);
  check(!/\.partial-[a-f0-9-]+$/i.test(basename(input.path)), 'Incomplete physical bundle');
  await recoveryPublicationDirectoryInternal(input.path);
  const owner = new PhysicalCiphertextOwner();
  let derived: Buffer | undefined;
  try {
    const file = await openPhysicalCiphertext(owner, input.path);
    const before = await file.stat();
    check(
      before.size >= CURRENT_MAGIC.length + HEADER_BYTES + TAG_BYTES && before.size <= MAX_CIPHERTEXT,
      'Invalid physical envelope size'
    );
    const magic = await readExact(file, CURRENT_MAGIC.length, 0);
    check(magic.equals(CURRENT_MAGIC), 'Unsupported physical bundle');
    const header = await readExact(file, HEADER_BYTES, CURRENT_MAGIC.length);
    derived = deriveKey(input.key, header, input.expectedBindingSha256, CURRENT_DOMAIN);
    const parser = new PhysicalPlaintextVerifier(parseCurrentCompositePhysicalManifest),
      hash = crypto.createHash('sha256');
    hash.update(magic);
    hash.update(header);
    await decryptStream(file, before.size, header, derived, parser, hash);
    const manifest = parser.finish();
    requireIdentity(manifest, input.expected);
    check(manifest.bindingSha256 === input.expectedBindingSha256, 'Authenticated physical binding differs');
    await assertRecoveryCiphertextInternal(file, input.path, before);
    return { manifest, sha256: hash.digest('hex') };
  } catch (error) {
    owner.fail(error);
    throw error;
  } finally {
    try {
      derived?.fill(0);
    } catch (error) {
      owner.fail(error);
    }
    await owner.settle();
  }
}

/** Authenticated restore INPUTS only. This keeper-side staging cannot prove an
 * independent recipient import, create an executable map or grant admission. */
export interface RecoveryHeldCurrentCompositeRestoreStage {
  readonly kind: 'authenticated-current-composite-restore-inputs';
  readonly manifest: Readonly<RecoveryCurrentCompositePhysicalManifest>;
  readonly directoryPath: string;
  readonly files: ReadonlyMap<number, FileHandle>;
}
interface CurrentCompositeStageLifetime {
  live: boolean;
  manifest: string;
  parent: RecoveryHeldDirectory;
  directory: FileHandle;
  directoryPath: string;
  directoryIdentity: BigIntStats;
  files: readonly { file: FileHandle; path: string; original: BigIntStats }[];
}
const currentCompositeStages = new WeakMap<RecoveryHeldCurrentCompositeRestoreStage, CurrentCompositeStageLifetime>();
function freezeRestoreManifest(value: unknown): void {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) {
      freezeRestoreManifest(child);
    }
    Object.freeze(value);
  }
}

function sameStageIdentity(before: BigIntStats, after: BigIntStats): void {
  for (const key of ['dev', 'ino', 'uid', 'gid', 'mode', 'nlink', 'size', 'mtimeNs', 'ctimeNs'] as const)
    check(before[key] === after[key], 'Original authenticated restore input changed');
}

/** A serialized file map never acquires these original plaintext FD memberships. */
export async function assertOriginalCurrentCompositeRestoreStage(
  stage: RecoveryHeldCurrentCompositeRestoreStage
): Promise<void> {
  const original = currentCompositeStages.get(stage);
  check(original !== undefined && original.live, 'SAME live authenticated restore stage before caller fields');
  check(
    JSON.stringify(stage.manifest) === original.manifest && stage.files.size === original.files.length,
    'Restore manifest/file membership changed'
  );
  await assertRecoveryDirectory(original.parent);
  const names = await readdir('/proc/self/fd/' + original.directory.fd);
  check(
    JSON.stringify(names.sort(compareOrdinalStrings)) ===
      JSON.stringify(
        original.files
          .map((_, index) => 'payload-' + String(index).padStart(3, '0') + '.bin')
          .sort(compareOrdinalStrings)
      ),
    'Complete original restore directory census differs'
  );
  const held = await original.directory.stat({ bigint: true }),
    named = await lstat(original.directoryPath, { bigint: true });
  check(held.isDirectory() && !named.isSymbolicLink(), 'Restore input directory differs');
  for (const key of ['dev', 'ino', 'uid', 'gid', 'mode'] as const)
    check(
      original.directoryIdentity[key] === held[key] && held[key] === named[key],
      'Restore input directory was replaced'
    );
  for (const [index, row] of original.files.entries()) {
    check(stage.files.get(index) === row.file, 'SAME original plaintext FD required');
    sameStageIdentity(row.original, await row.file.stat({ bigint: true }));
    const actual = await lstat(row.path, { bigint: true });
    check(!actual.isSymbolicLink(), 'Aliased restore input refused');
    sameStageIdentity(row.original, actual);
  }
  check(original.live, 'Original restore callback ended');
}

/** Reuses the maintained two-pass physical restore contract. Complete same-FD
 * authentication precedes ANY plaintext directory/file allocation. Unknown and
 * failed prefixes remain in place; no replay, adoption, unlink or activation. */
export async function withStagedCurrentCompositePhysicalBundle<T>(
  input: {
    path: string;
    key: Uint8Array;
    expected: RecoveryBundleIdentity;
    expectedBindingSha256: string;
    expectedBundleSha256: string;
    expectedManifestSha256: string;
    stagingParent: RecoveryHeldDirectory;
    operationId: string;
    assertCurrent: () => Promise<void>;
  },
  use: (stage: RecoveryHeldCurrentCompositeRestoreStage) => T | Promise<T>
): Promise<T> {
  check(process.platform === 'linux', 'Protected Linux original restore keeper required');
  requireKey(input.key);
  for (const value of [input.expectedBindingSha256, input.expectedBundleSha256, input.expectedManifestSha256])
    requireDigest(value);
  uuid(input.operationId);
  check(!/\.partial-[a-f0-9-]+$/i.test(basename(input.path)), 'Incomplete physical bundle');
  await input.assertCurrent();
  await assertRecoveryDirectory(input.stagingParent);
  await recoveryPublicationDirectoryInternal(input.path);
  const owners: PhysicalCiphertextOwner[] = [],
    cipherOwner = new PhysicalCiphertextOwner();
  owners.push(cipherOwner);
  let derived: Buffer | undefined,
    lifetime: CurrentCompositeStageLifetime | undefined,
    result: { value: T } | undefined,
    failed: { actual: unknown } | undefined;
  try {
    const cipher = await openPhysicalCiphertext(cipherOwner, input.path),
      before = await cipher.stat();
    check(
      before.size >= CURRENT_MAGIC.length + HEADER_BYTES + TAG_BYTES && before.size <= MAX_CIPHERTEXT,
      'Invalid current physical envelope size'
    );
    const magic = await readExact(cipher, CURRENT_MAGIC.length, 0);
    check(magic.equals(CURRENT_MAGIC), 'Unsupported restore bundle');
    const header = await readExact(cipher, HEADER_BYTES, CURRENT_MAGIC.length);
    derived = deriveKey(input.key, header, input.expectedBindingSha256, CURRENT_DOMAIN);
    const first = new PhysicalPlaintextVerifier(parseCurrentCompositePhysicalManifest),
      firstHash = crypto.createHash('sha256');
    firstHash.update(magic);
    firstHash.update(header);
    await decryptStream(cipher, before.size, header, derived, first, firstHash);
    const manifest = first.finish();
    requireIdentity(manifest, input.expected);
    freezeRestoreManifest(manifest);
    check(
      manifest.sourceInspection !== undefined &&
        manifest.operationId === input.operationId &&
        manifest.bindingSha256 === input.expectedBindingSha256 &&
        recoveryDeploymentDigest(manifest) === input.expectedManifestSha256 &&
        firstHash.digest('hex') === input.expectedBundleSha256,
      'Complete physical/semantic backup authentication differs'
    );
    await assertRecoveryCiphertextInternal(cipher, input.path, before);
    await input.assertCurrent();
    await assertRecoveryDirectory(input.stagingParent);
    const space = await statfs(recoveryDirectoryPath(input.stagingParent), { bigint: true }),
      needed = manifest.files.reduce((sum, file) => sum + BigInt(file.bytes), 0n);
    check(space.bavail * space.bsize >= needed, 'Actual restore staging volume lacks complete payload space');
    await assertRecoveryDirectory(input.stagingParent);
    await input.assertCurrent();
    const name = 'current-restore-inputs-' + input.operationId,
      stagePath = join(input.stagingParent.path, name);
    await mkdir(join(recoveryDirectoryPath(input.stagingParent), name), { mode: 0o700 });
    const directoryOwner = new PhysicalCiphertextOwner();
    owners.push(directoryOwner);
    const directory = await directoryOwner.acquire(
      join(recoveryDirectoryPath(input.stagingParent), name),
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
    );
    const directoryIdentity = await directory.stat({ bigint: true });
    check(
      directoryIdentity.isDirectory() &&
        directoryIdentity.uid === BigInt(process.getuid!()) &&
        (directoryIdentity.mode & 0o077n) === 0n,
      'Private original restore stage required'
    );
    await assertRecoveryDirectory(input.stagingParent);
    const files = new Map<number, FileHandle>(),
      rows: { file: FileHandle; path: string; original: BigIntStats }[] = [];
    for (const entry of manifest.files) {
      await input.assertCurrent();
      const owner = new PhysicalCiphertextOwner();
      owners.push(owner);
      const name = 'payload-' + String(entry.ordinal).padStart(3, '0') + '.bin',
        file = await owner.acquire('/proc/self/fd/' + directory.fd + '/' + name, 'wx+', 0o600);
      files.set(entry.ordinal, file);
      rows.push({ file, path: join(stagePath, name), original: await file.stat({ bigint: true }) });
    }
    let prefixRemaining = 4 + Buffer.byteLength(JSON.stringify(manifest)),
      index = 0,
      position = 0;
    const second = new PhysicalPlaintextVerifier(parseCurrentCompositePhysicalManifest),
      secondHash = crypto.createHash('sha256');
    secondHash.update(magic);
    secondHash.update(header);
    await decryptStream(cipher, before.size, header, derived, second, secondHash, async (chunk) => {
      let at = Math.min(prefixRemaining, chunk.length);
      prefixRemaining -= at;
      while (at < chunk.length) {
        while (index < manifest.files.length && position === manifest.files[index].bytes) {
          index++;
          position = 0;
        }
        check(index < manifest.files.length, 'Restore payload exceeded complete inventory');
        const count = Math.min(chunk.length - at, manifest.files[index].bytes - position),
          file = files.get(index);
        check(file !== undefined && count > 0, 'Original restore FD unavailable');
        let written = 0;
        while (written < count) {
          const value = await file.write(chunk, at + written, count - written, position + written);
          check(value.bytesWritten > 0 && value.bytesWritten <= count - written, 'Restore payload short write');
          written += value.bytesWritten;
        }
        at += count;
        position += count;
      }
    });
    check(
      JSON.stringify(second.finish()) === JSON.stringify(manifest) &&
        secondHash.digest('hex') === input.expectedBundleSha256 &&
        prefixRemaining === 0,
      'Repeated same-FD restore authentication differs'
    );
    await assertRecoveryCiphertextInternal(cipher, input.path, before);
    await input.assertCurrent();
    for (const [index, row] of rows.entries()) {
      await row.file.sync();
      row.original = await row.file.stat({ bigint: true });
      check(
        row.original.isFile() &&
          row.original.nlink === 1n &&
          row.original.uid === BigInt(process.getuid!()) &&
          (row.original.mode & 0o077n) === 0n &&
          row.original.size === BigInt(manifest.files[index].bytes),
        'Complete protected plaintext file differs'
      );
    }
    await directory.sync();
    await input.stagingParent.file.sync();
    lifetime = {
      live: true,
      manifest: JSON.stringify(manifest),
      parent: input.stagingParent,
      directory,
      directoryPath: stagePath,
      directoryIdentity,
      files: rows
    };
    const stage: RecoveryHeldCurrentCompositeRestoreStage = Object.freeze({
      kind: 'authenticated-current-composite-restore-inputs',
      manifest,
      directoryPath: stagePath,
      files
    });
    currentCompositeStages.set(stage, lifetime);
    await assertOriginalCurrentCompositeRestoreStage(stage);
    await input.assertCurrent();
    result = { value: await use(stage) };
    await assertOriginalCurrentCompositeRestoreStage(stage);
    await input.assertCurrent();
  } catch (error_) {
    failed = { actual: error_ };
  }
  if (lifetime) lifetime.live = false;
  try {
    derived?.fill(0);
  } catch (error_) {
    failed ??= { actual: error_ };
  }
  for (const owner of owners.reverse()) {
    try {
      await owner.settle();
    } catch (error_) {
      failed ??= { actual: error_ };
    }
  }
  if (failed) throw failed.actual;
  check(result !== undefined, 'Original restore stage callback did not return');
  return result.value;
}
