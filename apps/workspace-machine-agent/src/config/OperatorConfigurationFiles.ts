import { constants } from 'node:fs';
import type { Stats } from 'node:fs';
import { lstat, open, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

/** Root-owned local installation inputs. Never accept this directory from management messages. */
export class OperatorConfigurationFiles {
  constructor(private readonly directory: string) {
    if (!isAbsolute(directory) || resolve(directory) !== directory || dirname(directory) === directory) throw new Error('Invalid operator configuration directory');
  }

  async configuration(): Promise<string> {
    const text = await this.read('config.json');
    if (!text) throw new Error('Machine agent configuration is unavailable');
    return text;
  }

  async releaseSelection(): Promise<string> {
    const text = await this.read('release.json');
    if (!text) throw new Error('Machine release selection is unavailable');
    return text;
  }

  async releaseSelectionIfPresent(): Promise<string | undefined> { return this.read('release.json'); }

  async serviceInstallation(): Promise<string> {
    const text = await this.read('service.json');
    if (!text) throw new Error('Machine service installation authority is unavailable');
    return text;
  }

  async enrollmentToken(): Promise<string | undefined> {
    const value = (await this.read('enrollment-token'))?.trim();
    if (value === undefined) return undefined;
    if (!/^[a-zA-Z0-9_-]{32,512}$/.test(value)) throw new Error('Machine enrollment file is invalid');
    return value;
  }

  async removeEnrollmentToken(): Promise<void> {
    await this.verifyParents();
    // Reading first refuses aliases/special files before removing this fixed local input.
    if (await this.read('enrollment-token') === undefined) return;
    await unlink(join(this.directory, 'enrollment-token'));
    const directory = await open(this.directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { await directory.sync(); } finally { await directory.close(); }
  }

  private async read(name: 'config.json' | 'enrollment-token' | 'release.json' | 'service.json'): Promise<string | undefined> {
    await this.verifyParents();
    let file;
    try { file = await open(join(this.directory, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw new Error('Machine operator input is unavailable', { cause: error }); }
    try {
      const info = await file.stat();
      if (!info.isFile() || info.uid !== 0 || info.nlink !== 1 || (info.mode & 0o077) || info.size > 131_072) throw new Error('Machine operator input is unsafe');
      return await file.readFile('utf8');
    } finally { await file.close(); }
  }

  private async verifyParents(): Promise<void> {
    if (process.platform !== 'linux' || process.getuid?.() !== 0) throw new Error('Installed machine configuration requires root-owned Linux paths');
    let path = this.directory;
    while (true) {
      const info = await lstat(path);
      this.assertDirectory(path, info);
      const parent = dirname(path); if (parent === path) {
        return;
      }
      path = parent;
    }
  }

  private assertDirectory(path: string, info: Stats): void {
    const forbidden = path === this.directory ? 0o077 : 0o022;
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== 0 || (info.mode & forbidden)) throw new Error('Machine configuration directory is unsafe');
  }
}
