import { MachineHostFileLock } from '../../process/MachineHostFileLock.js';
import { MachineOperationGate } from '../../process/MachineOperationGate.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { MachineMaintenanceFiles } from './MachineMaintenanceFiles.js';

/** Serialization survives release/agent lock handoff. Pending intent survives loss of every flock. */
export class MachineMaintenanceLocks {
  constructor(private readonly runtime = new ProtectedStateDirectory('/run/gaia-workspace-machine-agent')) {}

  acquireCoordinator(): Promise<MachineHostFileLock> {
    return MachineHostFileLock.acquire(this.runtime, 'maintenance.lock', 'exclusive');
  }

  closeAdmission(): Promise<MachineHostFileLock> { return new MachineOperationGate(this.runtime).acquireMaintenance(); }

  async acquireOfflineLocks(): Promise<{ release(): Promise<void> }> {
    const release = await MachineHostFileLock.acquire(this.runtime, 'release.lock', 'exclusive');
    try {
      const agent = await MachineHostFileLock.acquire(this.runtime, 'agent.lock', 'exclusive');
      return { async release() { try { await agent.release(); } finally { await release.release(); } } };
    } catch (error) {
      await release.release();
      throw error;
    }
  }
}

/** Existing standalone packaging operators never enter an incomplete maintenance transaction. */
export async function acquireMachineReleaseMutation(runtime: ProtectedStateDirectory): Promise<{ release(): Promise<void> }> {
  const locks = new MachineMaintenanceLocks(runtime), coordinator = await locks.acquireCoordinator();
  try {
    await new MachineMaintenanceFiles().assertAbsent();
    const release = await MachineHostFileLock.acquire(runtime, 'release.lock', 'exclusive');
    return { async release() { try { await release.release(); } finally { await coordinator.release(); } } };
  } catch (error) {
    await coordinator.release();
    throw error;
  }
}
