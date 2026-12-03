import { constants } from 'node:fs';
import { lstat, mkdir, open, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { MachineQuarantineStorage } from '../quarantine/MachineQuarantineStorage.js';

/** Fixed-path operator publication. Existing prefixes may only be completed with
 * the same backend-bound bytes; no truncation, rollback or unrelated adoption. */
export class MachineInitialArmRecoveryFiles {
  private readonly files = new MachineQuarantineStorage();

  async read(path: string): Promise<string | undefined> {
    try { return await this.files.read(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
    }
  }

  async directory(path: string): Promise<void> {
    await this.files.directory(dirname(path));
    try {
      await mkdir(path, { mode: 0o700 });
      await this.files.sync(dirname(path));
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    await this.files.directory(path);
  }

  async write(path: string, bytes: string): Promise<void> {
    await this.files.directory(dirname(path));
    await completeMachineForwardRecoveryFile(path, bytes);
  }

  async replace(path: string, previous: string, next: string, recoveryId: string): Promise<void> {
    const current = await this.read(path);
    if (current !== previous && current !== next) unavailable();
    if (current === next) return;
    const temporary = join(dirname(path), '.initial-arm-' + recoveryId + '-' + path.slice(path.lastIndexOf('/') + 1));
    await this.write(temporary, next);
    if (await this.read(path) !== previous) unavailable();
    await rename(temporary, path);
    await this.files.sync(dirname(path));
    if (await this.read(path) !== next) unavailable();
  }

  async retireGuard(path: string, retained: string, expected: string): Promise<void> {
    const current = await this.read(path), history = await this.read(retained);
    if (current === undefined && history === expected) return;
    if (current !== expected || history !== undefined) unavailable();
    await rename(path, retained);
    await this.files.sync(dirname(path));
    await this.files.sync(dirname(retained));
    if (await this.read(path) !== undefined || await this.read(retained) !== expected) unavailable();
  }
}

export async function completeMachineForwardRecoveryFile(path: string, contents: string): Promise<void> {
  if (Buffer.byteLength(contents) > 16_384) unavailable();
  let file;
  try { file = await open(path, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    file = await open(path, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  }
  try {
    const expected = Buffer.from(contents), before = await file.stat();
    if (!before.isFile() || before.uid !== 0 || before.nlink !== 1 || (before.mode & 0o7777) !== 0o600 || before.size > expected.length) unavailable();
    const bytes = await file.readFile(), named = await lstat(path), afterRead = await file.stat();
    if (identity(before) !== identity(named) || identity(before) !== identity(afterRead)
      || bytes.length !== before.size || !bytes.equals(expected.subarray(0, bytes.length))) unavailable();
    let at = bytes.length;
    while (at < expected.length) {
      const write = await file.write(expected, at, expected.length - at, at);
      if (write.bytesWritten < 1) {
        unavailable();
      }
      at += write.bytesWritten;
    }
    await file.sync();
    const check = Buffer.alloc(expected.length);
    let readAt = 0;
    while (readAt < check.length) {
      const read = await file.read(check, readAt, check.length - readAt, readAt);
      if (!read.bytesRead) {
        unavailable();
      }
      readAt += read.bytesRead;
    }
    const after = await file.stat();
    if (!check.equals(expected) || after.dev !== before.dev || after.ino !== before.ino
      || after.size !== expected.length || identity(after) !== identity(await lstat(path))) unavailable();
  } finally { await file.close(); }
  const parent = await open(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await parent.sync(); } finally { await parent.close(); }
}

function identity(info: import('node:fs').Stats): string {
  return [info.dev, info.ino, info.mode, info.uid, info.gid, info.nlink, info.size, info.mtimeMs, info.ctimeMs].join(':');
}

function unavailable(): never { throw new Error('Initial arm forward publication differs'); }
