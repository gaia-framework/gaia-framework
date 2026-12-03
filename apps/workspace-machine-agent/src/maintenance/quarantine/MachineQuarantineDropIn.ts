import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { MachineQuarantineStorage } from './MachineQuarantineStorage.js';
import { quarantineUnavailable } from './MachineQuarantineIntent.js';

export interface QuarantineDropIn {
  path: string; device: string; inode: string; mode: number; bytes: number; sha256: string;
  modifiedNanoseconds: string; changedNanoseconds: string;
}

/** Bind the only supported disk drop-in to the mask receipt; never remove or reload it into a startup grant. */
export async function readQuarantineDropIn(directory: string, unit: string): Promise<QuarantineDropIn | null> {
  const files = new MachineQuarantineStorage(), parent = join(directory, unit + '.d');
  await files.directory(directory, false);
  try { await lstat(parent); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return null; }
    throw error;
  }
  await files.directory(parent, false);
  const names = await readdir(parent);
  if (names.length !== 1 || names[0] !== '10-retained-disk.conf') quarantineUnavailable();

  return protectedDropIn(join(parent, names[0]));
}

async function protectedDropIn(path: string): Promise<QuarantineDropIn> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile() || info.uid !== 0n || info.nlink !== 1n || (info.mode & 0o7022n) !== 0n || info.size > 16_384n) quarantineUnavailable();
    const bytes = await file.readFile(), after = await file.stat({ bigint: true });
    if (BigInt(bytes.length) !== info.size || info.mtimeNs !== after.mtimeNs || info.ctimeNs !== after.ctimeNs) quarantineUnavailable();
    return { path, device: String(info.dev), inode: String(info.ino), mode: Number(info.mode & 0o7777n), bytes: bytes.length,
      sha256: digest(bytes), modifiedNanoseconds: String(info.mtimeNs), changedNanoseconds: String(info.ctimeNs) };
  } finally { await file.close(); }
}
