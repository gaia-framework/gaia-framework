import { rmSync } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { gitScratch } from './GitScratch.js';
import { command } from './RepositoryCommand.js';

type Entry = { directory: string; kib: number; timer: NodeJS.Timeout };
const cleanup = { recursive: true, force: true, maxRetries: 3 };

// The budget is for idle history only. A source larger than the entire
// cache can still complete the transfer, then goes straight to cleanup.
async function diskUsage(directory: string, singlePack: boolean) {
  // The v2 relay writes just one pack and its sidecars, never loose objects.
  // Avoid starting Git to walk an otherwise empty object database.
  if (singlePack) {
    const packs = join(directory, 'objects', 'pack');
    const files = await readdir(packs);
    const sizes = await Promise.all(files.map(name => stat(join(packs, name))));
    return sizes.reduce((total, file) => total + Math.ceil(file.size / 1024), 0) || Infinity;
  }
  const result = await command('git', ['count-objects', '-v'], directory).catch(() => undefined);
  const text = result?.toString() ?? '';
  const kib = Number(/^size: (\d+)$/m.exec(text)?.[1]) + Number(/^size-pack: (\d+)$/m.exec(text)?.[1]);
  return Number.isSafeInteger(kib) && kib > 0 ? kib : Infinity;
}

/** Private server-owned repositories with one exclusive borrower at a time.
 * Concurrent transfers can use fresh sources without racing ref updates. */
export class GithubSyncCache {
  private readonly idle = new Map<string, Entry>();
  private readonly onExit = () => {
    for (const { directory } of this.idle.values()) {
      try { rmSync(directory, cleanup); } catch { /* A temporary file may still be open on shutdown. */ }
    }
  };

  constructor(private readonly maxKib = 2 * 1024 * 1024, private readonly ttlMs = 300_000) {}

  private take(key: string) {
    const entry = this.idle.get(key);
    if (entry) {
      clearTimeout(entry.timer);
      this.idle.delete(key);
      if (!this.idle.size) process.removeListener('exit', this.onExit);
    }
    return entry?.directory;
  }

  private async discard(key: string) {
    const directory = this.take(key);
    if (directory) await rm(directory, cleanup);
  }

  private async retain(key: string, directory: string, singlePack: boolean) {
    const kib = await diskUsage(directory, singlePack).catch(() => Infinity);
    if (kib > this.maxKib || this.idle.has(key)) return false;
    const release = () => void this.discard(key).catch(() => console.warn('Git history cache cleanup failed'));
    if (!this.idle.size) process.once('exit', this.onExit);
    this.idle.set(key, { directory, kib, timer: setTimeout(release, this.ttlMs).unref() });
    let total = Array.from(this.idle.values()).reduce((sum, entry) => sum + entry.kib, 0);
    for (const [oldest, entry] of this.idle) {
      if (this.idle.size <= 4 && total <= this.maxKib) break;
      total -= entry.kib;
      void this.discard(oldest).catch(() => console.warn('Git history cache cleanup failed'));
    }
    return true;
  }

  async use<T>(key: string | undefined, transfer: (directory: string, reused: boolean) => Promise<T>,
    singlePack = false) {
    const previous = key && this.take(key);
    const directory = previous || await gitScratch.create();
    let retained = false;
    try {
      const result = await transfer(directory, !!previous);
      if (key) retained = await this.retain(key, directory, singlePack);
      return result;
    } finally {
      if (!retained) await rm(directory, cleanup);
    }
  }
}
