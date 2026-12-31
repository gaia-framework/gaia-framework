import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

function exited(owner: string) {
  const match = /^owner-([1-9]\d{0,9})-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.exec(owner);
  if (!match) return false;

  try {
    process.kill(Number(match[1]), 0);
    return false;
  } catch (error) {
    // Lack of permission or a reused PID is not proof that the owner is gone.
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

async function recover(lock: string, token: string) {
  try {
    // Preserve legacy lock files, including those used during macOS adoption.
    if (!(await lstat(lock)).isDirectory()) return false;
    const entries = await readdir(lock, { withFileTypes: true });
    if (entries.length !== 1 || !entries[0].isFile() || !exited(entries[0].name)) return false;

    // Windows can complete multiple concurrent renames of the same file.
    // Elect one reaper per token, then rename only that exact owner's marker.
    // A late observer of an old token cannot take a replacement lease.
    const claim = lock + '.' + entries[0].name;
    await mkdir(claim, { mode: 0o700 });
    try {
      await rename(join(lock, entries[0].name), token);
      return true;
    } finally {
      await rmdir(claim);
    }
  } catch (error) {
    if (['EEXIST', 'ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
}

async function acquire(lock: string, signal?: AbortSignal) {
  const token = join(lock, `owner-${process.pid}-${randomUUID()}`);
  const end = Date.now() + 12000;
  for (;;) {
    signal?.throwIfAborted();
    try {
      await mkdir(lock, { mode: 0o700 });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || Date.now() > end) throw error;
      if (await recover(lock, token)) return token;
    }
    await delay(70, undefined, { signal });
  }

  try {
    await writeFile(token, '', { flag: 'wx', mode: 0o600 });
    return token;
  } catch (error) {
    await rmdir(lock).catch(() => {});
    throw error;
  }
}

export async function withLease<T>(file: string, signal: AbortSignal | undefined, work: () => Promise<T>) {
  const token = await acquire(file, signal);
  try {
    signal?.throwIfAborted();
    return await work();
  } finally {
    await unlink(token);
    await rmdir(file);
  }
}
