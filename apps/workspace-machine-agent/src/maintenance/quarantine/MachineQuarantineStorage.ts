import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { quarantineUnavailable } from './MachineQuarantineIntent.js';

/** Private append-only operator records. No replace, unlink, retry or recovery operation. */
export class MachineQuarantineStorage {
  async directory(path: string, privateLeaf = true): Promise<void> {
    if (process.platform !== 'linux' || process.getuid?.() !== 0 || resolve(path) !== path) quarantineUnavailable();
    let current = path;
    while (true) {
      const forbidden = privateLeaf && current === path ? 0o077 : 0o022;
      await this.directoryEntry(current, forbidden);
      const parent = dirname(current);
      if (parent === current) { return; }
      current = parent;
    }
  }

  private async directoryEntry(path: string, forbidden: number): Promise<void> {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== 0 || (info.mode & forbidden) || await realpath(path) !== path) quarantineUnavailable();
  }

  async read(path: string): Promise<string> {
    await this.directory(dirname(path));
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.uid !== 0 || info.nlink !== 1 || (info.mode & 0o7777) !== 0o600 || info.size > 16_384) quarantineUnavailable();
      return await file.readFile('utf8');
    } finally { await file.close(); }
  }

  async absent(path: string): Promise<void> {
    try { await lstat(path); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return; }
      throw error;
    }
    quarantineUnavailable();
  }

  async createDirectory(path: string): Promise<void> {
    await this.directory(dirname(path));
    await mkdir(path, { mode: 0o700 });
    await this.directory(path);
    await this.sync(dirname(path));
  }

  async write(path: string, value: object): Promise<string> {
    const bytes = JSON.stringify(value) + '\n';
    if (Buffer.byteLength(bytes) > 16_384) quarantineUnavailable();
    await this.directory(dirname(path));
    const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      await file.chmod(0o600);
      await file.writeFile(bytes);
      await file.sync();
    } finally { await file.close(); }
    await this.sync(dirname(path));
    return bytes;
  }

  async sync(path: string): Promise<void> {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY);
    try { await file.sync(); } finally { await file.close(); }
  }
}
