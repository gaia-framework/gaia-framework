import { constants, fstatSync, lstatSync, mkdirSync, type BigIntStats } from 'node:fs';
import { lstat, open, opendir, realpath, type FileHandle } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, resolve } from 'node:path';

export const POSTGRES_CAPTURE_LIMIT = 1024 ** 4;
export const POSTGRES_METADATA_LIMIT = 1024 ** 2;

export function pgRequire(value: unknown): asserts value {
  if (!value) throw new Error('PostgreSQL recovery prerequisite or operation refused');
}

export async function privateDirectory(path: string): Promise<void> {
  pgRequire(process.platform === 'linux' && isAbsolute(path) && resolve(path) === path);
  const stat = await lstat(path);
  pgRequire(
    stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0
  );
  pgRequire((await realpath(path)) === path);
}

export async function privateFile(file: FileHandle) {
  const stat = await file.stat({ bigint: true });
  pgRequire(
    stat.isFile() && stat.nlink === 1n && stat.uid === BigInt(process.getuid!()) && (stat.mode & 0o077n) === 0n
  );
  return stat;
}

export async function sameFile(file: FileHandle, before: Awaited<ReturnType<typeof privateFile>>) {
  const after = await privateFile(file);
  for (const key of ['dev', 'ino', 'size', 'ctimeNs', 'mtimeNs', 'mode', 'uid', 'gid'] as const)
    pgRequire(before[key] === after[key]);
}

/** Final non-yielding observation, not a cross-process or hostile-root physical fence. */
export function sameFileSync(file: FileHandle, before: BigIntStats): void {
  const after = fstatSync(file.fd, { bigint: true });
  pgRequire(after.isFile() && after.nlink === 1n);
  for (const key of ['dev', 'ino', 'size', 'ctimeNs', 'mtimeNs', 'mode', 'uid', 'gid'] as const)
    pgRequire(before[key] === after[key]);
}

export async function createPrivateFile(path: string): Promise<FileHandle> {
  await privateDirectory(dirname(path));
  const file = await open(path, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await privateFile(file);
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

export async function writeAll(file: FileHandle, bytes: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const result = await file.write(bytes, offset, bytes.byteLength - offset, null);
    pgRequire(result.bytesWritten > 0);
    offset += result.bytesWritten;
  }
}

export async function readAt(file: FileHandle, size: number, position: number): Promise<Buffer> {
  pgRequire(Number.isSafeInteger(size) && size >= 0 && Number.isSafeInteger(position) && position >= 0);
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const result = await file.read(bytes, offset, size - offset, position + offset);
    pgRequire(result.bytesRead > 0);
    offset += result.bytesRead;
  }

  return bytes;
}

export async function copyRange(
  source: FileHandle,
  target: FileHandle,
  start: number,
  length: number
): Promise<string> {
  const hash = createHash('sha256');
  let offset = 0;
  pgRequire(Number.isSafeInteger(length) && length > 0 && length <= POSTGRES_CAPTURE_LIMIT);
  while (offset < length) {
    const bytes = await readAt(source, Math.min(32768, length - offset), start + offset);
    hash.update(bytes);
    await writeAll(target, bytes);
    offset += bytes.length;
  }

  return hash.digest('hex');
}

export async function hashPrivateFile(file: FileHandle): Promise<{ bytes: number; sha256: string }> {
  const before = await privateFile(file);
  pgRequire(before.size > 0n && before.size <= BigInt(POSTGRES_CAPTURE_LIMIT));
  const hash = createHash('sha256');
  let position = 0;
  while (position < Number(before.size)) {
    const bytes = await readAt(file, Math.min(32768, Number(before.size) - position), position);
    hash.update(bytes);
    position += bytes.length;
  }
  await sameFile(file, before);
  return { bytes: position, sha256: hash.digest('hex') };
}

export interface PostgresBoundFile {
  stat: BigIntStats;
  bytes: number;
  sha256: string;
}

/** Capture once; later checks may compare but must never replace this original authority. */
export async function bindPrivateFile(
  file: FileHandle,
  expected?: { bytes?: number; sha256: string }
): Promise<PostgresBoundFile> {
  const stat = await privateFile(file),
    actual = await hashPrivateFile(file);
  await sameFile(file, stat);
  if (expected) {
    pgRequire(actual.sha256 === expected.sha256);
    if (expected.bytes !== undefined) pgRequire(actual.bytes === expected.bytes);
  }
  return { stat, ...actual };
}

export async function assertBoundPrivateFile(file: FileHandle, original: PostgresBoundFile): Promise<void> {
  await sameFile(file, original.stat);
  const actual = await hashPrivateFile(file);
  pgRequire(actual.bytes === original.bytes && actual.sha256 === original.sha256);
  await sameFile(file, original.stat);
}

export { pgRequire as requirePrivateFile };
export const RECOVERY_CAPTURE_LIMIT = POSTGRES_CAPTURE_LIMIT;
export const RECOVERY_METADATA_LIMIT = POSTGRES_METADATA_LIMIT;
export type RecoveryBoundFile = PostgresBoundFile;

export interface RecoveryHeldDirectory {
  path: string;
  file: FileHandle;
  original: BigIntStats;
}

/** First lstat is the original authority, before open/realpath. No rebaseline on replacement. */
export async function bindRecoveryDirectory(path: string): Promise<RecoveryHeldDirectory> {
  pgRequire(process.platform === 'linux' && isAbsolute(path) && resolve(path) === path);
  const original = await lstat(path, { bigint: true });
  requirePrivateDirectoryStat(original);
  const file = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const directory = { path, file, original };
    await assertRecoveryDirectory(directory);
    return directory;
  } catch (error) {
    await file.close();
    throw error;
  }
}

export function recoveryDirectoryPath(directory: RecoveryHeldDirectory): string {
  return `/proc/self/fd/${directory.file.fd}`;
}

export async function assertRecoveryDirectory(directory: RecoveryHeldDirectory): Promise<void> {
  const held = await directory.file.stat({ bigint: true }),
    named = await lstat(directory.path, { bigint: true });
  requirePrivateDirectoryStat(held);
  requirePrivateDirectoryStat(named);
  for (const field of ['dev', 'ino', 'uid', 'gid', 'mode'] as const)
    pgRequire(directory.original[field] === held[field] && held[field] === named[field]);
  pgRequire((await realpath(directory.path)) === directory.path);
}

/** Strict current-UID ORIGINAL named-directory API. No default/unbounded count. */
export async function listRecoveryDirectory(directory: RecoveryHeldDirectory, maximum: number): Promise<string[]> {
  requireRecoveryMaximum(maximum);
  await assertRecoveryDirectory(directory);
  try {
    return await listRecoveryDirectoryFromFile(directory.file, directory.original, maximum);
  } finally {
    await assertRecoveryDirectory(directory);
  }
}

/** Already-approved owner profile only: caller MUST retain original named/lease/approved-UID checks.
 * This validates the ORIGINAL private held directory, not current UID or a foreign pathname.
 */
export async function listRecoveryDirectoryFromFile(
  file: FileHandle,
  original: BigIntStats,
  maximum: number
): Promise<string[]> {
  requireRecoveryMaximum(maximum);
  await assertOriginalDirectoryFile(file, original);
  try {
    return await readBoundedDirectoryNames(file, maximum);
  } finally {
    await assertOriginalDirectoryFile(file, original);
  }
}

async function assertOriginalDirectoryFile(file: FileHandle, original: BigIntStats): Promise<void> {
  const held = await file.stat({ bigint: true });
  pgRequire(
    original.isDirectory() && held.isDirectory() && (original.mode & 0o077n) === 0n && (held.mode & 0o077n) === 0n
  );
  for (const field of ['dev', 'ino', 'mode', 'uid', 'gid'] as const) pgRequire(original[field] === held[field]);
}

function requireRecoveryMaximum(maximum: number): void {
  pgRequire(Number.isSafeInteger(maximum) && maximum >= 0 && maximum <= 4096);
}

async function readBoundedDirectoryNames(file: FileHandle, maximum: number): Promise<string[]> {
  const names: string[] = [],
    reader = await opendir(`/proc/self/fd/${file.fd}`);
  try {
    for (;;) {
      const entry = await reader.read();
      if (entry === null) break;
      pgRequire(names.length < maximum);
      names.push(entry.name);
    }
  } finally {
    await reader.close();
  }
  return names;
}

export async function createRecoveryFile(directory: RecoveryHeldDirectory, name: string): Promise<FileHandle> {
  requireRecoveryName(name);
  await assertRecoveryDirectory(directory);
  const file = await open(
    resolve(recoveryDirectoryPath(directory), name),
    constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600
  );
  try {
    await privateFile(file);
    await assertRecoveryDirectory(directory);
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

export async function openRecoveryFile(directory: RecoveryHeldDirectory, name: string): Promise<FileHandle> {
  requireRecoveryName(name);
  await assertRecoveryDirectory(directory);
  const file = await open(
    resolve(recoveryDirectoryPath(directory), name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  );
  try {
    await privateFile(file);
    await assertRecoveryDirectory(directory);
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

/** Finite caller-supplied path segments only. No recursive traversal or existing-target adoption. */
export async function createRecoveryChildDirectory(
  parent: RecoveryHeldDirectory,
  name: string
): Promise<RecoveryHeldDirectory> {
  requireRecoveryName(name);
  await assertRecoveryDirectory(parent);
  const relative = resolve(recoveryDirectoryPath(parent), name);
  mkdirSync(relative, { mode: 0o700 });
  const original = lstatSync(relative, { bigint: true });
  requirePrivateDirectoryStat(original);
  return openKnownRecoveryChild(parent, name, original);
}

export async function openRecoveryChildDirectory(
  parent: RecoveryHeldDirectory,
  name: string
): Promise<RecoveryHeldDirectory> {
  requireRecoveryName(name);
  await assertRecoveryDirectory(parent);
  const original = await lstat(resolve(recoveryDirectoryPath(parent), name), { bigint: true });
  requirePrivateDirectoryStat(original);
  return openKnownRecoveryChild(parent, name, original);
}

async function openKnownRecoveryChild(
  parent: RecoveryHeldDirectory,
  name: string,
  original: BigIntStats
): Promise<RecoveryHeldDirectory> {
  const file = await open(
    resolve(recoveryDirectoryPath(parent), name),
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
  );
  try {
    const directory = { path: resolve(parent.path, name), file, original };
    await assertRecoveryDirectory(parent);
    await assertRecoveryDirectory(directory);
    return directory;
  } catch (error) {
    await file.close();
    throw error;
  }
}

function requirePrivateDirectoryStat(value: BigIntStats): void {
  pgRequire(
    value.isDirectory() &&
      !value.isSymbolicLink() &&
      value.uid === BigInt(process.getuid!()) &&
      (value.mode & 0o077n) === 0n
  );
}

function requireRecoveryName(name: string): void {
  pgRequire(typeof name === 'string' && name.length > 0 && name !== '.' && name !== '..');
  pgRequire(!name.includes('/') && !name.includes('\\') && !name.includes('\0'));
}
