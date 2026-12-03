import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, readdir, realpath, type FileHandle } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { RecoveryBundleManifest, RecoveryComponent } from './RecoveryBundle.js';
import type { RecoveryDestination } from '../catalog/RecoveryCoordinator.js';

/** Concrete file-set import for an approved EMPTY private directory, not archive extraction or SQL restore.
 * Deployment adapters may use it to materialize their authenticated dump/config inputs. All partials
 * survive failure. No source handle is closed, no existing file is replaced, no admission is changed.
 */
export async function materializeRecoveryFileSet(
  directory: string,
  destinations: readonly RecoveryDestination[],
  manifest: RecoveryBundleManifest,
  sources: ReadonlyMap<RecoveryComponent, FileHandle>
): Promise<void> {
  const parent = await privateDirectory(directory);
  requireFiles((await readdir(directory)).length === 0, 'Recovery file-set destination must be empty');
  const names = ['machine-data', 'application-database', 'redis-data', 'backend-config', 'blob-data'];
  requireFiles(
    manifest.components.length === 5 && destinations.length === 5 && sources.size === 5,
    'Complete recovery file-set required'
  );
  for (const [index, name] of names.entries()) {
    requireFiles(
      manifest.components[index].name === name &&
        destinations[index].component === name &&
        destinations[index].targetReference === join(directory, name + '.capture'),
      'Recovery file-set destination differs'
    );
  }
  for (const component of manifest.components) {
    const source = sources.get(component.name);
    requireFiles(source !== undefined, 'Missing recovery file-set source');
    requireFiles(sameDirectory(parent, await privateDirectory(directory)), 'Recovery file-set directory changed');
    await copyComponent(source, join(directory, component.name + '.capture'), component);
  }
  const expected = names.map((name) => name + '.capture').sort(compareOrdinalStrings);
  requireFiles(
    JSON.stringify((await readdir(directory)).sort(compareOrdinalStrings)) === JSON.stringify(expected),
    'Recovery file-set membership changed'
  );
  await syncDirectory(directory);
  requireFiles(sameDirectory(parent, await privateDirectory(directory)), 'Recovery file-set directory changed');
}

async function copyComponent(
  source: FileHandle,
  path: string,
  expected: RecoveryBundleManifest['components'][number]
): Promise<void> {
  const original = await source.stat({ bigint: true });
  requireFiles(
    original.isFile() && original.size === BigInt(expected.bytes) && original.nlink === 1n,
    'Recovery file-set source differs'
  );
  const output = await open(
    path,
    constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600
  );
  try {
    const created = await output.stat({ bigint: true }),
      hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of source.createReadStream({ start: 0, autoClose: false, highWaterMark: 32 * 1024 })) {
      bytes += chunk.length;
      requireFiles(bytes <= expected.bytes, 'Recovery file-set source grew');
      hash.update(chunk);
      await output.writeFile(chunk);
    }
    requireFiles(
      bytes === expected.bytes && hash.digest('hex') === expected.sha256,
      'Recovery file-set source content differs'
    );
    requireFiles(sameFile(original, await source.stat({ bigint: true })), 'Recovery file-set source changed');
    await output.sync();
    await verifyOutput(output, path, created, expected);
  } finally {
    await output.close();
  }
  await syncDirectory(resolve(path, '..'));
}

async function verifyOutput(
  file: FileHandle,
  path: string,
  created: BigIntStats,
  expected: RecoveryBundleManifest['components'][number]
): Promise<void> {
  const before = await file.stat({ bigint: true }),
    hash = createHash('sha256');
  let bytes = 0;
  requireFiles(
    sameDirectory(created, before) && before.size === BigInt(expected.bytes),
    'Recovery file-set output identity differs'
  );
  for await (const chunk of file.createReadStream({ start: 0, autoClose: false, highWaterMark: 32 * 1024 })) {
    bytes += chunk.length;
    requireFiles(bytes <= expected.bytes, 'Recovery file-set output grew');
    hash.update(chunk);
  }
  const after = await file.stat({ bigint: true }),
    named = await lstat(path, { bigint: true });
  requireFiles(
    bytes === expected.bytes &&
      hash.digest('hex') === expected.sha256 &&
      sameFile(before, after) &&
      sameFile(after, named) &&
      !named.isSymbolicLink() &&
      after.nlink === 1n &&
      (await realpath(path)) === path,
    'Recovery file-set output binding or content differs'
  );
}

async function privateDirectory(directory: string): Promise<BigIntStats> {
  requireFiles(process.platform === 'linux', 'Recovery file-set import requires Linux private-directory enforcement');
  requireFiles(resolve(directory) === directory, 'Recovery file-set directory must be canonical');
  const info = await lstat(directory, { bigint: true });
  requireFiles(
    info.isDirectory() &&
      !info.isSymbolicLink() &&
      info.uid === BigInt(process.getuid!()) &&
      (info.mode & 0o077n) === 0n &&
      (await realpath(directory)) === directory,
    'Recovery file-set directory must remain private'
  );
  return info;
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

function sameFile(left: BigIntStats, right: BigIntStats): boolean {
  const fields = ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'mode', 'uid', 'gid', 'nlink'] as const;
  return fields.every((field) => left[field] === right[field]);
}

async function syncDirectory(path: string): Promise<void> {
  const file = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

function requireFiles(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
