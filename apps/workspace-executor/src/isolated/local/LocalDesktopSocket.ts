import { once } from 'node:events';
import { lstat, unlink } from 'node:fs/promises';
import { connect } from 'node:net';

/** Supervisord starts one action process at a time in this generation's desktop workload.
 * A crash can leave the old listener's pathname behind. Never replace a live listener. */
export async function prepareLocalDesktopSocket(socketPath: string): Promise<void> {
  const previous = await lstat(socketPath, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (!previous) return;
  if (!previous.isSocket()) throw new Error('Unexpected local desktop socket path');

  const probe = connect(socketPath);
  try {
    await once(probe, 'connect', { signal: AbortSignal.timeout(1000) });
    throw new Error('Local desktop workload is already running');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ECONNREFUSED') throw error;
  } finally { probe.destroy(); }

  const current = await lstat(socketPath, { bigint: true });
  if (!current.isSocket() || current.dev !== previous.dev || current.ino !== previous.ino) {
    throw new Error('Local desktop socket changed during restart');
  }
  await unlink(socketPath);
}
