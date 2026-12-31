import { open, unlink } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

async function acquire(lock: string, signal?: AbortSignal) {
  const end = Date.now() + 12000;
  for (;;) {
    signal?.throwIfAborted();
    try {
      return await open(lock, 'wx', 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || Date.now() > end) throw e;
    }
    await delay(70, undefined, { signal });
  }
}

export async function withLease<T>(file: string, signal: AbortSignal | undefined, work: () => Promise<T>) {
  const lease = await acquire(file, signal);
  try {
    return await work();
  } finally {
    await lease.close();
    await unlink(file);
  }
}
