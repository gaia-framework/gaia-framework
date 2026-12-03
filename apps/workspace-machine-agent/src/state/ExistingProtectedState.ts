import { constants, type Stats } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

/** Read existing operator state without mkdir, enrollment, key creation or metadata replacement. */
export class ExistingProtectedState {
  constructor(readonly root: string) {
    if (resolve(root) !== root || dirname(root) === root) unavailable();
  }

  async read(directory: string, name: string): Promise<string> {
    this.name(directory);
    this.name(name);
    await this.directory(directory);
    const file = await open(join(this.root, directory, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.uid !== 0 || info.nlink !== 1 || (info.mode & 0o7777) !== 0o600 || info.size > 1_048_576) unavailable();
      return await file.readFile('utf8');
    } finally { await file.close(); }
  }

  async names(directory: string): Promise<string[]> {
    this.name(directory);
    await this.directory('.');
    try { await this.directory(directory); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return []; } throw error; }
    return readdir(join(this.root, directory));
  }

  private async directory(name: string): Promise<void> {
    if (process.platform !== 'linux' || process.getuid?.() !== 0) unavailable();
    let path = join(this.root, name);
    while (true) {
      this.assertDirectory(path, join(this.root, name), await lstat(path));
      const parent = dirname(path);
      if (parent === path) { return; }
      path = parent;
    }
  }

  private assertDirectory(path: string, leaf: string, info: Stats): void {
    const forbidden = path === this.root || path === leaf ? 0o077 : 0o022;
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== 0 || (info.mode & forbidden)) unavailable();
  }

  private name(name: string): void {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/.test(name) || name.includes('..')) unavailable();
  }
}

function unavailable(): never { throw new Error('Existing machine maintenance state is unsafe or unavailable'); }
