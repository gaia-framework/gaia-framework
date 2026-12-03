import { execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

export async function packWorkspace(root: string, name: string, archive: string, timeout: number): Promise<void> {
  const yarn = join(root, '.yarn/releases/yarn-4.12.0.cjs');
  const logPath = `${archive}.log`;
  const log = await open(logPath, 'wx');

  try {
    // Yarn lists every file on stdout and also writes some errors there.
    execFileSync(process.execPath, [yarn, 'workspace', name, 'pack', '--out', archive], {
      cwd: root, windowsHide: true, stdio: ['ignore', log.fd, 'inherit'], timeout,
    });
  } catch (error) {
    await pipeline(createReadStream(logPath), process.stderr, { end: false });
    throw error;
  } finally {
    await log.close();
  }
}
