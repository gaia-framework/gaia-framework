import { spawn } from 'node:child_process';
import { constants, type Stats } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';

type LockName = 'agent.lock' | 'release.lock' | 'operations.lock' | 'maintenance.lock';
type LockMode = 'shared' | 'exclusive';

export class MachineHostLockBusyError extends Error {
  constructor() { super('Another machine agent owns this host'); }
}

/** Retains the flock on this open file description; never unlink a lock file. */
export class MachineHostFileLock {
  private constructor(private readonly file: FileHandle) {}

  static async acquire(state: ProtectedStateDirectory, name: LockName, mode: LockMode): Promise<MachineHostFileLock> {
    if (process.platform !== 'linux') throw new Error('Machine service locking requires Linux');
    if (!['agent.lock', 'release.lock', 'operations.lock', 'maintenance.lock'].includes(name)
      || !['shared', 'exclusive'].includes(mode)) throw new Error('Machine service lock is invalid');
    await state.initialize();
    const file = await open(join(await state.directory('runtime'), name),
      constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    try {
      assertLockFile(await file.stat());
      await acquireFileDescription(file, mode);
      return new MachineHostFileLock(file);
    } catch (error) { await file.close(); throw error; }
  }

  async release(): Promise<void> { await this.file.close(); }
}

function assertLockFile(info: Stats): void {
  if (!info.isFile() || info.nlink !== 1 || info.size !== 0 || (info.mode & 0o077) !== 0
    || info.uid !== process.getuid?.()) throw new Error('Machine service lock is unsafe');
}

function acquireFileDescription(file: FileHandle, mode: LockMode): Promise<void> {
  return new Promise((resolve, reject) => {
    // The child and parent share the open file description, including its flock.
    const child = spawn('/usr/bin/flock', ['--' + mode, '--nonblock', '--conflict-exit-code', '73', '3'],
      { stdio: ['ignore', 'ignore', 'ignore', file.fd], env: { PATH: '/usr/bin:/bin', LANG: 'C' } });
    const timeout = setTimeout(() => child.kill('SIGKILL'), 5_000);
    child.once('error', () => { clearTimeout(timeout); reject(new Error('Machine service lock is unavailable')); });
    child.once('exit', code => {
      clearTimeout(timeout);
      if (code === 0) resolve();
      else reject(code === 73 ? new MachineHostLockBusyError() : new Error('Machine service lock is unavailable'));
    });
  });
}
