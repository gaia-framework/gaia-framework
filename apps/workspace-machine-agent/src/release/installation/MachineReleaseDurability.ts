import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { RELEASE_MANIFEST_NAME, type MachineAgentReleaseManifest } from '../manifest/MachineAgentReleaseManifest.js';

/** Internal operator I/O, after validating the fixed protected tree and holding both locks. */
export async function privateReleaseDirectory(path: string): Promise<void> {
  await mkdir(path, { mode: 0o700 }).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  });
  const info = await lstat(path);
  if (!info.isDirectory() || info.uid !== 0 || (info.mode & 0o7777) !== 0o700 || await realpath(path) !== path) {
    throw new Error('Machine release directory is unsafe');
  }
  await syncReleasePath('/opt/gaia/workspace-machine-agent', true);
}

export async function absentReleaseTarget(path: string): Promise<void> {
  try { await lstat(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return; }
    throw error;
  }
  throw new Error('Machine release identity is already installed');
}

export async function syncReleasePayload(root: string, manifest: MachineAgentReleaseManifest): Promise<void> {
  const files = manifest.entries.filter(entry => entry.kind === 'file');
  const batchSize = 8;
  for (let offset = 0; offset < files.length; offset += batchSize) {
    // Hold the caller's custody until every open/sync/close in the batch has settled, including on failure.
    const batch = files.slice(offset, offset + batchSize);
    const results = await Promise.allSettled(batch.map(entry => syncReleasePath(join(root, entry.path), false)));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
  await syncReleasePath(join(root, RELEASE_MANIFEST_NAME), false);
  const directories = manifest.entries.filter(entry => entry.kind === 'directory').map(entry => entry.path);
  directories.sort((left, right) => right.split('/').length - left.split('/').length);
  for (const directory of directories) await syncReleasePath(join(root, directory), true);
  await syncReleasePath(root, true);
}

export async function writeReleaseReceipt(history: string, operationId: string, status: 'prepared' | 'installed', value: object): Promise<void> {
  const file = join(history, operationId + '.' + status + '.json');
  await writeExclusiveReleaseFile(file, JSON.stringify({ ...value, status }) + '\n');
  await syncReleasePath(history, true);
}

export async function writeExclusiveReleaseFile(path: string, contents: string | Buffer): Promise<void> {
  const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await file.chmod(0o600);
    await file.writeFile(contents);
    await file.sync();
  } finally {
    await file.close();
  }
}

export async function syncReleasePath(path: string, directory: boolean): Promise<void> {
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | (directory ? constants.O_DIRECTORY : 0);
  const file = await open(path, flags);
  try { await file.sync(); } finally { await file.close(); }
}
