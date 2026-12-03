import { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
import { MachineHostFileLock } from './MachineHostFileLock.js';

/** Host-wide cooperative service lock, not proof that any workspace writer stopped. */
export class ExclusiveAgentProcessLock {
  private constructor(private readonly lock: MachineHostFileLock) {}

  static async acquire(state: ProtectedStateDirectory, name: 'agent.lock' | 'release.lock' = 'agent.lock'): Promise<ExclusiveAgentProcessLock> {
    if (name !== 'agent.lock' && name !== 'release.lock') throw new Error('Machine service lock name is invalid');
    return new ExclusiveAgentProcessLock(await MachineHostFileLock.acquire(state, name, 'exclusive'));
  }

  async release(): Promise<void> { await this.lock.release(); }
}
