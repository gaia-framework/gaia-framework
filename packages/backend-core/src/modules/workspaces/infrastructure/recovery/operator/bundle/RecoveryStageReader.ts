import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, readdir, realpath, type FileHandle } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { RecoveryAuthenticatedStage, RecoveryComponent, RecoveryStagedComponent } from './RecoveryBundle.js';

/** Read-only, held-descriptor apply boundary for the existing authenticated stage. */
export async function withRecoveryStage<T>(
  stage: RecoveryAuthenticatedStage,
  use: (files: ReadonlyMap<RecoveryComponent, FileHandle>) => Promise<T>
): Promise<T> {
  requireStage(process.platform === 'linux', 'Recovery apply requires Linux private stage enforcement');
  const directory = await requireDirectory(stage);
  const files = new Map<RecoveryComponent, FileHandle>();
  try {
    for (const component of stage.components) {
      const file = await open(component.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      files.set(component.name, file);
      await requireComponent(component, file);
    }
    await requireReceipt(stage);
    const result = await use(files);
    // Complete this check before admitting any recipient.
    for (const component of stage.components) await requireComponent(component, files.get(component.name)!);
    requireStage(sameDirectory(directory, await requireDirectory(stage)), 'Recovery staging directory changed');
    await requireReceipt(stage);
    return result;
  } finally {
    const closed = await Promise.allSettled([...files.values()].map((file) => file.close()));
    requireStage(
      closed.every((result) => result.status === 'fulfilled'),
      'Recovery stage descriptor close is uncertain'
    );
  }
}

async function requireDirectory(stage: RecoveryAuthenticatedStage): Promise<BigIntStats> {
  requireStage(
    stage.kind === 'gaia-authenticated-recovery-stage' && stage.disposition === 'unadmitted' && stage.version === 1,
    'Unadmitted recovery stage required'
  );
  requireStage(
    resolve(stage.directory) === stage.directory && stage.receiptPath === join(stage.directory, 'verified-stage.json'),
    'Recovery stage path differs'
  );
  const directory = await lstat(stage.directory, { bigint: true });
  requireDirectoryIdentity(stage, directory);
  await requireMembership(stage);
  return directory;
}

function requireDirectoryIdentity(stage: RecoveryAuthenticatedStage, directory: BigIntStats): void {
  requireStage(
    directory.isDirectory() &&
      !directory.isSymbolicLink() &&
      directory.dev.toString() === stage.directoryIdentity.device &&
      directory.ino.toString() === stage.directoryIdentity.inode &&
      directory.uid === BigInt(process.getuid!()) &&
      (directory.mode & 0o077n) === 0n,
    'Recovery stage identity or privacy differs'
  );
}

async function requireMembership(stage: RecoveryAuthenticatedStage): Promise<void> {
  requireStage((await realpath(stage.directory)) === stage.directory, 'Recovery stage directory is not canonical');
  const names = ['machine-data', 'application-database', 'redis-data', 'backend-config', 'blob-data'];
  requireStage(
    stage.components.length === names.length &&
      stage.components.every(
        (item, index) => item.name === names[index] && item.path === join(stage.directory, item.name + '.capture')
      ),
    'Recovery staged component membership differs'
  );
  const expected = ['stage-preparation.json', 'verified-stage.json', ...names.map((name) => name + '.capture')].sort(
    compareOrdinalStrings
  );
  requireStage(
    JSON.stringify((await readdir(stage.directory)).sort(compareOrdinalStrings)) === JSON.stringify(expected),
    'Unexpected recovery stage entry'
  );
}

async function requireComponent(expected: RecoveryStagedComponent, file: FileHandle): Promise<void> {
  const before = await file.stat({ bigint: true });
  requireStage(
    before.dev.toString() === expected.device &&
      before.ino.toString() === expected.inode &&
      before.size === BigInt(expected.bytes),
    'Recovery stage component identity differs'
  );
  await requirePrivateFile(file, expected.path, before);
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of file.createReadStream({ start: 0, autoClose: false, highWaterMark: 32 * 1024 })) {
    bytes += chunk.length;
    requireStage(bytes <= expected.bytes, 'Recovery stage component grew');
    hash.update(chunk);
  }
  requireStage(
    bytes === expected.bytes && hash.digest('hex') === expected.sha256,
    'Recovery stage component content differs'
  );
  await requirePrivateFile(file, expected.path, before);
}

async function requireReceipt(stage: RecoveryAuthenticatedStage): Promise<void> {
  const file = await open(stage.receiptPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await file.stat({ bigint: true });
    requireStage(before.size > 0n && before.size <= 128n * 1024n, 'Invalid recovery stage receipt size');
    await requirePrivateFile(file, stage.receiptPath, before);
    const receipt: unknown = JSON.parse((await readBounded(file, Number(before.size))).toString('utf8'));
    requireStage(JSON.stringify(receipt) === JSON.stringify(stage), 'Recovery stage receipt differs');
    await requirePrivateFile(file, stage.receiptPath, before);
  } finally {
    await file.close();
  }
}

async function requirePrivateFile(file: FileHandle, path: string, before: BigIntStats): Promise<void> {
  const after = await file.stat({ bigint: true }),
    named = await lstat(path, { bigint: true });
  const fields = ['dev', 'ino', 'mode', 'uid', 'gid', 'nlink', 'size', 'mtimeNs', 'ctimeNs'] as const;
  requireStage(
    after.isFile() &&
      !named.isSymbolicLink() &&
      after.nlink === 1n &&
      after.uid === BigInt(process.getuid!()) &&
      (after.mode & 0o077n) === 0n &&
      fields.every((field) => before[field] === after[field] && after[field] === named[field]) &&
      (await realpath(path)) === path,
    'Recovery stage file binding changed'
  );
}

function sameDirectory(left: BigIntStats, right: BigIntStats): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.mode === right.mode &&
    left.uid === right.uid &&
    left.gid === right.gid
  );
}

function requireStage(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function readBounded(file: FileHandle, size: number): Promise<Buffer> {
  const bytes = Buffer.alloc(size + 1);
  let offset = 0;
  while (offset < bytes.length) {
    const result = await file.read(bytes, offset, bytes.length - offset, offset);
    if (result.bytesRead === 0) break;
    offset += result.bytesRead;
  }
  requireStage(offset === size, 'Recovery stage receipt size changed');

  return bytes.subarray(0, offset);
}
