import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, realpath, unlink, mkdir, readdir, type FileHandle } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { BigIntStats, Stats } from 'node:fs';

const MAGIC = Buffer.from('GAIARCV1');
const HEADER_BYTES = MAGIC.length + 12;
const TAG_BYTES = 16;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_CAPTURE_BYTES = 1024 ** 4;
const COMPONENTS = ['machine-data', 'application-database', 'redis-data', 'backend-config', 'blob-data'] as const;
const PARTIAL_NAME = /\.partial-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export type RecoveryComponent = (typeof COMPONENTS)[number];

export interface RecoveryBundleIdentity {
  backupId: string;
  machineId: string;
  computerId: string;
  assignmentGeneration: number;
}

export interface RecoveryBundleManifest extends RecoveryBundleIdentity {
  format: 'gaia-quiesced-recovery';
  version: 1;
  capturedAt: string;
  applicationVersion: string;
  machineProtocolVersion: string;
  externalPrerequisites: string[];
  components: Array<{ name: RecoveryComponent; bytes: number; sha256: string }>;
}

interface BundleCapture extends RecoveryBundleIdentity {
  capturedAt: string;
  applicationVersion: string;
  machineProtocolVersion: string;
  externalPrerequisites: string[];
  components: Record<RecoveryComponent, string>;
}

/** Seals existing quiesced captures only. This does not quiesce writers or authorize restoration. */
export async function sealRecoveryBundle(input: {
  capture: BundleCapture;
  destination: string;
  key: Uint8Array;
}): Promise<RecoveryBundleManifest> {
  requireKey(input.key);
  requireCondition(
    !PARTIAL_NAME.test(basename(input.destination)),
    'Recovery destination uses a reserved partial name'
  );
  const publicationParent = await publicationDirectory(input.destination);
  const sources: Array<{ name: RecoveryComponent; file: FileHandle }> = [];
  try {
    for (const name of COMPONENTS) sources.push({ name, file: await sourceFile(input.capture.components[name]) });
    const manifest = await captureManifest(input.capture, sources);
    const encoded = Buffer.from(JSON.stringify(manifest));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(encoded.length);
    const header = Buffer.concat([MAGIC, randomBytes(12)]);
    const cipher = createCipheriv('aes-256-gcm', input.key, header.subarray(MAGIC.length));
    cipher.setAAD(header);
    const partial = input.destination + '.partial-' + randomUUID();
    const output = await open(partial, 'wx', 0o600);
    try {
      const created = await output.stat({ bigint: true });
      await output.writeFile(header);
      await output.writeFile(cipher.update(Buffer.concat([length, encoded])));
      for (let index = 0; index < sources.length; index++) {
        const actual = await consumeFile(sources[index].file, async (bytes) => {
          await output.writeFile(cipher.update(bytes));
        });
        const expected = manifest.components[index];
        requireCondition(
          actual.bytes === expected.bytes && actual.sha256 === expected.sha256,
          'Capture changed while sealing'
        );
      }
      await output.writeFile(cipher.final());
      await output.writeFile(cipher.getAuthTag());
      await output.sync();
      const expectedBytes =
        HEADER_BYTES +
        4 +
        encoded.length +
        TAG_BYTES +
        manifest.components.reduce((sum, component) => sum + component.bytes, 0);
      await publishRecoveryCiphertext(output, partial, input.destination, created, publicationParent, expectedBytes);
    } finally {
      await output.close();
    }
    return manifest;
  } finally {
    await Promise.all(sources.map((source) => source.file.close()));
  }
}

/** Keep the written descriptor through publication; observed conflicts leave every named object retained. */
async function publishRecoveryCiphertext(
  output: FileHandle,
  partial: string,
  destination: string,
  created: BigIntStats,
  parent: BigIntStats,
  bytes: number
): Promise<void> {
  await requirePublicationDirectory(destination, parent);
  const written = await output.stat({ bigint: true });
  const createdFields = ['dev', 'ino', 'mode', 'uid', 'gid'] as const;
  requireCondition(
    createdFields.every((field) => created[field] === written[field]) && written.size === BigInt(bytes),
    'Recovery ciphertext identity or length changed'
  );
  await requirePublicationBinding(output, partial, written, 1n);
  await link(partial, destination); // Exclusive publication; an existing destination is never replaced.
  const linked = await output.stat({ bigint: true });
  requirePublicationTransition(written, linked, 2n);
  await requirePublicationBinding(output, partial, linked, 2n);
  await requirePublicationBinding(output, destination, linked, 2n);
  await requirePublicationDirectory(destination, parent);
  await syncParent(destination);
  // Check both names before removing only the owned temporary link. No cleanup runs after a mismatch.
  await requirePublicationDirectory(destination, parent);
  await requirePublicationBinding(output, destination, linked, 2n);
  await requirePublicationBinding(output, partial, linked, 2n);
  await unlink(partial);
  const published = await output.stat({ bigint: true });
  requirePublicationTransition(linked, published, 1n);
  await requirePublicationBinding(output, destination, published, 1n);
  await syncParent(destination);
  await requirePublicationDirectory(destination, parent);
  await requirePublicationBinding(output, destination, published, 1n);
}

function requirePublicationTransition(before: BigIntStats, after: BigIntStats, links: bigint): void {
  const fields = ['dev', 'ino', 'size', 'mtimeNs', 'mode', 'uid', 'gid'] as const;
  // Link/unlink updates ctime and nlink; payload identity/security/length/mtime must stay exact.
  requireCondition(
    fields.every((field) => before[field] === after[field]) && after.nlink === links,
    'Recovery publication metadata changed'
  );
}

async function requirePublicationBinding(
  output: FileHandle,
  path: string,
  before: BigIntStats,
  links: bigint
): Promise<void> {
  const after = await output.stat({ bigint: true }),
    named = await lstat(path, { bigint: true });
  const fields = ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'nlink', 'mode', 'uid', 'gid'] as const;
  requireCondition(
    fields.every((field) => before[field] === after[field] && after[field] === named[field]) &&
      after.isFile() &&
      !named.isSymbolicLink() &&
      after.nlink === links &&
      (await realpath(path)) === resolve(path),
    'Recovery publication file binding changed'
  );
  if (process.platform !== 'win32')
    requireCondition(
      after.uid === BigInt(process.getuid!()) && (after.mode & 0o077n) === 0n,
      'Recovery ciphertext must remain private'
    );
}

async function publicationDirectory(destination: string): Promise<BigIntStats> {
  await privateParent(destination);
  const info = await lstat(dirname(destination), { bigint: true });
  requireCondition(info.isDirectory() && !info.isSymbolicLink(), 'Recovery publication parent changed');
  if (process.platform !== 'win32')
    requireCondition(
      info.uid === BigInt(process.getuid!()) && (info.mode & 0o077n) === 0n,
      'Recovery publication parent must remain private'
    );
  return info;
}

async function requirePublicationDirectory(destination: string, before: BigIntStats): Promise<void> {
  const after = await publicationDirectory(destination),
    fields = ['dev', 'ino', 'mode', 'uid', 'gid', 'nlink'] as const;
  requireCondition(
    fields.every((field) => before[field] === after[field]),
    'Recovery publication parent identity changed'
  );
}

/** Authenticates every byte without writing plaintext; expected identity comes from a trusted restore plan. */
export async function verifyRecoveryBundle(input: {
  path: string;
  key: Uint8Array;
  expected: RecoveryBundleIdentity;
}): Promise<RecoveryBundleManifest> {
  return (await verifyRecoveryBundleWithDigest(input)).manifest;
}

/** Same authenticated held-descriptor verifier; exposes its already computed ciphertext digest. */
export async function verifyRecoveryBundleWithDigest(input: {
  path: string;
  key: Uint8Array;
  expected: RecoveryBundleIdentity;
}): Promise<{ manifest: RecoveryBundleManifest; sha256: string }> {
  requireKey(input.key);
  requireCondition(!PARTIAL_NAME.test(basename(input.path)), 'Incomplete recovery bundle');
  await privateParent(input.path);
  const file = await sourceFile(input.path);
  try {
    return await verifyOpenedBundle(file, input.path, input.key, input.expected, await file.stat());
  } finally {
    await file.close();
  }
}

interface ComponentChunk {
  name: RecoveryComponent;
  bytes: Buffer;
}
interface OpenedBundle {
  manifest: RecoveryBundleManifest;
  sha256: string;
}

async function verifyOpenedBundle(
  file: FileHandle,
  path: string,
  key: Uint8Array,
  expected: RecoveryBundleIdentity,
  before: Stats,
  consume?: (part: ComponentChunk) => Promise<void>
): Promise<OpenedBundle> {
  const size = before.size;
  requireCondition(
    size >= HEADER_BYTES + TAG_BYTES + 4 && size <= MAX_CAPTURE_BYTES + MAX_MANIFEST_BYTES + 64,
    'Invalid recovery bundle size'
  );
  const header = await readAt(file, HEADER_BYTES, 0);
  requireCondition(header.subarray(0, MAGIC.length).equals(MAGIC), 'Unsupported recovery bundle version');
  const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(MAGIC.length));
  decipher.setAAD(header);
  const tag = await readAt(file, TAG_BYTES, size - TAG_BYTES);
  decipher.setAuthTag(tag);
  const verifier = new PayloadVerifier(),
    hash = createHash('sha256');
  hash.update(header);
  const stream = file.createReadStream({
    start: HEADER_BYTES,
    end: size - TAG_BYTES - 1,
    highWaterMark: 32 * 1024,
    autoClose: false
  });
  let ciphertextBytes = 0;
  try {
    for await (const bytes of stream) {
      ciphertextBytes += bytes.length;
      hash.update(bytes);
      for (const part of verifier.consume(decipher.update(bytes))) await consume?.(part);
    }
    requireCondition(ciphertextBytes === size - HEADER_BYTES - TAG_BYTES, 'Recovery ciphertext byte count changed');
    for (const part of verifier.consume(decipher.final())) await consume?.(part);
  } catch {
    throw new Error('Recovery bundle authentication or content verification failed');
  }
  const manifest = verifier.finish();
  requireIdentity(manifest, expected);
  await requireUnchangedFile(file, path, before);
  hash.update(tag);

  return { manifest, sha256: hash.digest('hex') };
}

export interface RecoveryStagedComponent {
  name: RecoveryComponent;
  path: string;
  bytes: number;
  sha256: string;
  device: string;
  inode: string;
}

export interface RecoveryAuthenticatedStage {
  kind: 'gaia-authenticated-recovery-stage';
  version: 1;
  disposition: 'unadmitted';
  operationId: string;
  directory: string;
  directoryIdentity: { device: string; inode: string };
  bundleSha256: string;
  manifest: RecoveryBundleManifest;
  components: RecoveryStagedComponent[];
  receiptPath: string;
}

/** A failed call may leave private plaintext, or a synced receipt after uncertain publication. */
export class RecoveryStagingError extends Error {
  readonly stageDirectory: string;

  constructor(directory: string) {
    super('Recovery staging did not complete; retain the private attempt without admission');
    this.name = 'RecoveryStagingError';
    this.stageDirectory = directory;
  }
}

/** Authenticated quarantine only: never extracts archives, applies data, or establishes retirement/fencing authority. */
export async function stageRecoveryBundle(input: {
  path: string;
  key: Uint8Array;
  expected: RecoveryBundleIdentity;
  expectedBundleSha256: string;
  operationId: string;
  stagingParent: string;
}): Promise<RecoveryAuthenticatedStage> {
  requireCondition(
    process.platform === 'linux',
    'Recovery plaintext staging requires Linux private-directory enforcement'
  );
  requireKey(input.key);
  requireCondition(
    typeof input.expectedBundleSha256 === 'string' && /^[a-f0-9]{64}$/.test(input.expectedBundleSha256),
    'Trusted recovery bundle digest is required'
  );
  requireCondition(
    typeof input.operationId === 'string' &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(input.operationId),
    'Invalid recovery staging operation'
  );
  requireCondition(!PARTIAL_NAME.test(basename(input.path)), 'Incomplete recovery bundle');
  await privateParent(input.path);
  await privateParent(join(input.stagingParent, 'stage-parent-check'));
  const file = await sourceFile(input.path),
    files: Array<{ name: RecoveryComponent; path: string; file: FileHandle }> = [];
  const closeAttempted = new Set<FileHandle>();
  let directory: string | undefined;
  try {
    const before = await file.stat(),
      bound = await file.stat({ bigint: true });
    await requireBoundPrivateFile(file, input.path, bound);
    // No output directory or plaintext exists until the first complete authentication and trusted digest check.
    const first = await verifyOpenedBundle(file, input.path, input.key, input.expected, before);
    requireCondition(
      first.sha256 === input.expectedBundleSha256,
      'Recovery bundle digest does not match the trusted plan'
    );
    await requireBoundPrivateFile(file, input.path, bound);
    const candidate = join(input.stagingParent, 'recovery-stage-' + input.operationId);
    await mkdir(candidate, { mode: 0o700 });
    directory = candidate;
    await privateParent(join(directory, 'stage-preparation.json'));
    const created = await lstat(directory, { bigint: true });
    await syncParent(directory);
    await writeStageRecord(join(directory, 'stage-preparation.json'), {
      kind: 'gaia-recovery-stage-preparation',
      version: 1,
      disposition: 'unadmitted',
      operationId: input.operationId,
      bundleSha256: first.sha256,
      manifest: first.manifest,
      sourceIdentity: { device: bound.dev.toString(), inode: bound.ino.toString() }
    });
    await syncParent(join(directory, 'stage-preparation.json'));
    for (const name of COMPONENTS) {
      const path = join(directory, name + '.capture');
      files.push({ name, path, file: await open(path, 'wx+', 0o600) });
    }
    const second = await verifyOpenedBundle(file, input.path, input.key, input.expected, before, async (part) => {
      const target = files.find((entry) => entry.name === part.name)!;
      await target.file.writeFile(part.bytes);
    });
    requireCondition(
      second.sha256 === input.expectedBundleSha256,
      'Recovery bundle changed between authentication passes'
    );
    await requireBoundPrivateFile(file, input.path, bound);
    const components: RecoveryStagedComponent[] = [];
    for (const entry of files) {
      await entry.file.sync();
      const info = await entry.file.stat({ bigint: true }),
        actual = await consumeFile(entry.file);
      const expected = second.manifest.components.find((component) => component.name === entry.name)!;
      requireCondition(
        actual.bytes === expected.bytes && actual.sha256 === expected.sha256,
        'Staged recovery component differs from authenticated input'
      );
      await requireBoundPrivateFile(entry.file, entry.path, info);
      components.push({
        name: entry.name,
        path: entry.path,
        ...actual,
        device: info.dev.toString(),
        inode: info.ino.toString()
      });
    }
    await privateParent(join(directory, 'verified-stage.json'));
    const entries = (await readdir(directory)).sort(compareOrdinalStrings);
    const expectedEntries = ['stage-preparation.json', ...COMPONENTS.map((name) => name + '.capture')].sort(
      compareOrdinalStrings
    );
    requireCondition(JSON.stringify(entries) === JSON.stringify(expectedEntries), 'Unexpected recovery staging entry');
    const current = await lstat(directory, { bigint: true });
    const directoryFields = ['dev', 'ino', 'mode', 'uid', 'gid', 'nlink'] as const;
    requireCondition(
      directoryFields.every((field) => created[field] === current[field]),
      'Recovery staging directory identity changed'
    );
    for (const entry of files) {
      closeAttempted.add(entry.file);
      await entry.file.close();
    }
    closeAttempted.add(file);
    await file.close();
    const staged: RecoveryAuthenticatedStage = {
      kind: 'gaia-authenticated-recovery-stage',
      version: 1,
      disposition: 'unadmitted',
      operationId: input.operationId,
      directory,
      directoryIdentity: { device: current.dev.toString(), inode: current.ino.toString() },
      bundleSha256: second.sha256,
      manifest: second.manifest,
      components,
      receiptPath: join(directory, 'verified-stage.json')
    };
    await writeStageRecord(staged.receiptPath, staged);
    await syncParent(staged.receiptPath);
    return staged;
  } catch (error) {
    if (directory !== undefined) throw new RecoveryStagingError(directory);
    throw error;
  } finally {
    // Cleanup only means closing descriptors: plaintext, originals and every failed attempt stay retained.
    await Promise.allSettled(
      [file, ...files.map((entry) => entry.file)]
        .filter((handle) => !closeAttempted.has(handle))
        .map((handle) => handle.close())
    );
  }
}

async function writeStageRecord(path: string, value: unknown): Promise<void> {
  const file = await open(path, 'wx', 0o600);
  try {
    await file.writeFile(JSON.stringify(value) + '\n');
    await file.sync();
  } finally {
    await file.close();
  }
}

async function requireBoundPrivateFile(file: FileHandle, path: string, before: BigIntStats): Promise<void> {
  const after = await file.stat({ bigint: true }),
    named = await lstat(path, { bigint: true });
  const fields = ['size', 'mtimeNs', 'ctimeNs', 'dev', 'ino', 'nlink', 'mode', 'uid', 'gid'] as const;
  requireCondition(
    fields.every((field) => before[field] === after[field] && after[field] === named[field]),
    'Recovery staging file binding changed'
  );
  requireCondition(
    after.isFile() &&
      after.nlink === 1n &&
      !named.isSymbolicLink() &&
      after.uid === BigInt(process.getuid!()) &&
      (after.mode & 0o077n) === 0n &&
      (await realpath(path)) === resolve(path),
    'Recovery staging file must remain private and canonical'
  );
}

/** A reviewable plan only: never removes files, partial attempts or pinned backups. */
export function planRecoveryBundleRetention(
  verified: readonly RecoveryBundleManifest[],
  retainNewest: number,
  pinnedBackupIds: readonly string[]
): { retain: string[]; eligibleForRemoval: string[] } {
  requireCondition(Number.isSafeInteger(retainNewest) && retainNewest >= 1, 'Retain at least one verified backup');
  verified.forEach(validateManifest);
  requireCondition(
    new Set(verified.map((item) => item.backupId)).size === verified.length,
    'Duplicate backup identity'
  );
  const groups = new Map<string, RecoveryBundleManifest[]>();
  for (const item of verified) {
    const identity = JSON.stringify([item.machineId, item.computerId, item.assignmentGeneration]);
    const group = groups.get(identity) ?? [];
    group.push(item);
    groups.set(identity, group);
  }
  const retain = new Set(pinnedBackupIds);
  for (const group of groups.values()) {
    group.sort(
      (left, right) => right.capturedAt.localeCompare(left.capturedAt) || left.backupId.localeCompare(right.backupId)
    );
    for (const item of group.slice(0, retainNewest)) retain.add(item.backupId);
  }

  return {
    retain: [...retain].sort((left, right) => Number(left > right) - Number(left < right)),
    eligibleForRemoval: verified
      .filter((item) => !retain.has(item.backupId))
      .map((item) => item.backupId)
      .sort((left, right) => Number(left > right) - Number(left < right))
  };
}

async function captureManifest(
  capture: BundleCapture,
  sources: Array<{ name: RecoveryComponent; file: FileHandle }>
): Promise<RecoveryBundleManifest> {
  const components: RecoveryBundleManifest['components'] = [];
  for (const source of sources) components.push({ name: source.name, ...(await consumeFile(source.file)) });
  const manifest: RecoveryBundleManifest = {
    format: 'gaia-quiesced-recovery',
    version: 1,
    backupId: capture.backupId,
    machineId: capture.machineId,
    computerId: capture.computerId,
    assignmentGeneration: capture.assignmentGeneration,
    capturedAt: capture.capturedAt,
    applicationVersion: capture.applicationVersion,
    machineProtocolVersion: capture.machineProtocolVersion,
    externalPrerequisites: capture.externalPrerequisites,
    components
  };
  validateManifest(manifest);

  return manifest;
}

class PayloadVerifier {
  private prefix = Buffer.alloc(0);
  private manifest?: RecoveryBundleManifest;
  private componentIndex = 0;
  private bytes = 0;
  private hash = createHash('sha256');

  consume(chunk: Buffer): ComponentChunk[] {
    const chunks: ComponentChunk[] = [];
    let remaining = chunk;
    if (!this.manifest) remaining = this.consumeManifest(remaining);
    if (!this.manifest) return chunks;
    while (this.componentIndex < this.manifest.components.length) {
      const expected = this.manifest.components[this.componentIndex];
      const consumed = Math.min(expected.bytes - this.bytes, remaining.length);
      if (consumed > 0) chunks.push({ name: expected.name, bytes: remaining.subarray(0, consumed) });
      this.hash.update(remaining.subarray(0, consumed));
      this.bytes += consumed;
      remaining = remaining.subarray(consumed);
      if (this.bytes !== expected.bytes) return chunks;
      requireCondition(this.hash.digest('hex') === expected.sha256, 'Recovery component checksum mismatch');
      this.componentIndex++;
      this.bytes = 0;
      this.hash = createHash('sha256');
    }
    requireCondition(remaining.length === 0, 'Unexpected recovery payload bytes');

    return chunks;
  }

  finish(): RecoveryBundleManifest {
    requireCondition(this.componentIndex === this.manifest?.components.length, 'Truncated recovery payload');
    return this.manifest!;
  }

  private consumeManifest(chunk: Buffer): Buffer {
    const neededForLength = Math.max(0, 4 - this.prefix.length);
    this.prefix = Buffer.concat([this.prefix, chunk.subarray(0, neededForLength)]);
    let remaining = chunk.subarray(neededForLength);
    if (this.prefix.length < 4) return Buffer.alloc(0);
    const length = this.prefix.readUInt32BE(0);
    requireCondition(length > 0 && length <= MAX_MANIFEST_BYTES, 'Invalid recovery manifest size');
    const needed = length + 4 - this.prefix.length;
    this.prefix = Buffer.concat([this.prefix, remaining.subarray(0, needed)]);
    remaining = remaining.subarray(needed);
    if (this.prefix.length < length + 4) return Buffer.alloc(0);
    const parsed: unknown = JSON.parse(this.prefix.subarray(4).toString('utf8'));
    validateManifest(parsed);
    this.manifest = parsed;
    this.prefix = Buffer.alloc(0);

    return remaining;
  }
}

function validateManifest(value: unknown): asserts value is RecoveryBundleManifest {
  requireCondition(isRecord(value), 'Invalid recovery manifest');
  const item = value as Record<string, unknown>;
  requireCondition(
    item.format === 'gaia-quiesced-recovery' && item.version === 1,
    'Unsupported recovery manifest version'
  );
  validateManifestIdentity(item);
  requireCondition(
    typeof item.capturedAt === 'string' &&
      !Number.isNaN(Date.parse(item.capturedAt)) &&
      new Date(item.capturedAt).toISOString() === item.capturedAt,
    'Invalid recovery capture time'
  );
  for (const name of ['applicationVersion', 'machineProtocolVersion'])
    requireCondition(
      typeof item[name] === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,127}$/.test(item[name] as string),
      'Invalid recovery compatibility version'
    );
  requireCondition(
    Array.isArray(item.externalPrerequisites) &&
      item.externalPrerequisites.length > 0 &&
      item.externalPrerequisites.length <= 64 &&
      item.externalPrerequisites.every(
        (entry) => typeof entry === 'string' && entry.length > 0 && entry.length <= 1024
      ),
    'External prerequisites are required'
  );
  validateComponents(item.components);
  requireCondition(Buffer.byteLength(JSON.stringify(value)) <= MAX_MANIFEST_BYTES, 'Recovery manifest is too large');
}

function validateManifestIdentity(item: Record<string, unknown>): void {
  for (const name of ['backupId', 'machineId', 'computerId'])
    requireCondition(
      typeof item[name] === 'string' &&
        /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(item[name] as string),
      'Invalid recovery identity'
    );
  requireCondition(
    Number.isSafeInteger(item.assignmentGeneration) && Number(item.assignmentGeneration) >= 1,
    'Invalid assignment generation'
  );
}

function validateComponents(value: unknown): void {
  requireCondition(
    Array.isArray(value) && value.length === COMPONENTS.length,
    'Complete recovery components are required'
  );
  let total = 0;
  for (let index = 0; index < COMPONENTS.length; index++) {
    const item = (value as unknown[])[index];
    requireCondition(
      isRecord(item) &&
        item.name === COMPONENTS[index] &&
        Number.isSafeInteger(item.bytes) &&
        Number(item.bytes) >= 0 &&
        typeof item.sha256 === 'string' &&
        /^[a-f0-9]{64}$/.test(item.sha256),
      'Invalid recovery component'
    );
    total += Number((item as Record<string, unknown>).bytes);
  }
  requireCondition(total <= MAX_CAPTURE_BYTES, 'Recovery capture exceeds supported size');
}

function requireIdentity(actual: RecoveryBundleIdentity, expected: RecoveryBundleIdentity): void {
  for (const name of ['backupId', 'machineId', 'computerId', 'assignmentGeneration'] as const) {
    requireCondition(
      actual[name] === expected[name],
      'Recovery bundle identity or assignment does not match the restore plan'
    );
  }
}

async function consumeFile(
  file: FileHandle,
  consume?: (bytes: Buffer) => Promise<void>
): Promise<{ bytes: number; sha256: string }> {
  const before = await file.stat();
  requireCondition(before.size <= MAX_CAPTURE_BYTES, 'Recovery source exceeds supported size');
  const hash = createHash('sha256');
  let size = 0;
  const stream = file.createReadStream({ start: 0, autoClose: false });
  for await (const bytes of stream) {
    size += bytes.length;
    requireCondition(size <= before.size, 'Recovery source grew during capture');
    hash.update(bytes);
    await consume?.(bytes);
  }
  const after = await file.stat();
  requireCondition(
    size === before.size &&
      before.size === after.size &&
      before.mtimeMs === after.mtimeMs &&
      before.ctimeMs === after.ctimeMs,
    'Recovery source changed during capture'
  );

  return { bytes: size, sha256: hash.digest('hex') };
}

async function sourceFile(path: string): Promise<FileHandle> {
  requireCondition(
    isAbsolute(path) && (await realpath(path)) === resolve(path),
    'Recovery file must have a canonical absolute path'
  );
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await file.stat();
    const named = await lstat(path);
    requireCondition(
      info.isFile() && !named.isSymbolicLink() && info.ino === named.ino && info.dev === named.dev && info.nlink === 1,
      'Recovery input must be a single-link regular file'
    );
    validateSourcePrivacy(info);
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

function validateSourcePrivacy(info: Stats): void {
  if (process.platform !== 'win32')
    requireCondition(info.uid === process.getuid!() && (info.mode & 0o077) === 0, 'Recovery input must be private');
}

async function requireUnchangedFile(file: FileHandle, path: string, before: Stats): Promise<void> {
  const after = await file.stat(),
    named = await lstat(path);
  const fields = ['size', 'mtimeMs', 'ctimeMs', 'dev', 'ino', 'nlink', 'mode', 'uid', 'gid'] as const;
  requireCondition(
    fields.every((field) => before[field] === after[field] && after[field] === named[field]),
    'Recovery bundle changed during verification'
  );
  requireCondition(
    after.isFile() && after.nlink === 1 && !named.isSymbolicLink() && (await realpath(path)) === resolve(path),
    'Recovery bundle path changed during verification'
  );
}

async function privateParent(path: string): Promise<void> {
  requireCondition(isAbsolute(path), 'Recovery path must be absolute');
  const parent = dirname(path);
  const info = await lstat(parent);
  requireCondition(
    info.isDirectory() && !info.isSymbolicLink() && (await realpath(parent)) === resolve(parent),
    'Recovery directory must be canonical'
  );
  if (process.platform !== 'win32')
    requireCondition(info.uid === process.getuid!() && (info.mode & 0o077) === 0, 'Recovery directory must be private');
}

async function syncParent(path: string): Promise<void> {
  // Windows ACL and directory durability qualification are external prerequisites.
  if (process.platform === 'win32') return;
  const directory = await open(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function readAt(file: FileHandle, length: number, position: number): Promise<Buffer> {
  const bytes = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const result = await file.read(bytes, offset, length - offset, position + offset);
    requireCondition(result.bytesRead > 0 && result.bytesRead <= length - offset, 'Truncated recovery envelope');
    offset += result.bytesRead;
  }
  return bytes;
}

function requireKey(key: Uint8Array): void {
  requireCondition(key.byteLength === 32, 'Recovery encryption requires an externally managed 32-byte key');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireCondition(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

// Existing original ciphertext publication/custody checks shared by physical
// envelopes. No new filesystem effect or alternate implementation is added.
export {
  publishRecoveryCiphertext as publishRecoveryCiphertextInternal,
  publicationDirectory as recoveryPublicationDirectoryInternal,
  requireUnchangedFile as assertRecoveryCiphertextInternal
};
