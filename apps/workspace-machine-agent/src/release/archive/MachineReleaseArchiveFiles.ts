import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';

export function assertArchiveOperator(): void {
  if (process.platform !== 'linux' || process.getuid?.() !== 0 || Number(process.versions.node.split('.')[0]) !== 24) unsafe();
}

export async function assertArchiveDirectory(path: string, privateRoot = false): Promise<BigIntStats> {
  if (!isAbsolute(path) || resolve(path) !== path) unsafe();
  const original = await lstat(path, { bigint: true });
  let current = path;
  while (true) {
    const info = await lstat(current, { bigint: true });
    if (!info.isDirectory() || info.uid !== 0n || info.mode & 0o7022n || await realpath(current) !== current) unsafe();
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  assertPrivateArchiveMode(original.mode, privateRoot);

  return original;
}

export async function assertArchiveFile(file: FileHandle, path: string, maximum: number): Promise<BigIntStats> {
  await assertArchiveDirectory(dirname(path));
  const info = await file.stat({ bigint: true });
  if (!info.isFile() || info.uid !== 0n || info.nlink !== 1n || info.mode & 0o7022n || info.size > BigInt(maximum)
    || await realpath(path) !== path) unsafe();
  assertUnchanged(info, await lstat(path, { bigint: true }));
  return info;
}

export function assertUnchanged(before: BigIntStats, after: BigIntStats): void {
  const fields = ['dev', 'ino', 'mode', 'nlink', 'uid', 'gid', 'size', 'mtimeNs', 'ctimeNs'] as const;
  if (fields.some(field => before[field] !== after[field])) unsafe();
}

/** Directory byte-size is not identity; record real directory identity and mode, not file contents. */
export function assertSameDirectory(before: BigIntStats, after: BigIntStats): void {
  if (!after.isDirectory() || before.dev !== after.dev || before.ino !== after.ino || before.mode !== after.mode
    || before.uid !== after.uid || before.gid !== after.gid) unsafe();
}

/** Caller retains the sole FileHandle owner for sync/identity/close; this sink owns no descriptor stream. */
export async function writeArchiveChunks(file: FileHandle, chunks: AsyncIterable<Uint8Array>, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  for await (const chunk of chunks) {
    for (let offset = 0; offset < chunk.length; offset += 65_536) {
      signal.throwIfAborted();
      await file.writeFile(chunk.subarray(offset, offset + 65_536), { signal });
    }
  }
}

export function openArchiveInput(path: string): Promise<FileHandle> {
  return open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
}

export function createArchiveFile(path: string): Promise<FileHandle> {
  return open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
}

function assertPrivateArchiveMode(mode: bigint, required: boolean): void {
  if (required && (mode & 0o7777n) !== 0o700n) unsafe();
}

function unsafe(): never { throw new Error('Machine release archive protected path is unsafe'); }
