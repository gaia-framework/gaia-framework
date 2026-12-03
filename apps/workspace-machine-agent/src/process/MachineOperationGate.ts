import type { AgentToServer } from '@gaia-framework/workspace-machine-protocol';
import { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
import { MachineHostFileLock, MachineHostLockBusyError } from './MachineHostFileLock.js';
import { MachineMaintenanceFiles, MachineMaintenancePendingError } from '../maintenance/activation/MachineMaintenanceFiles.js';

type Observation = Pick<Extract<AgentToServer, { kind: 'operation.observed' }>, 'state' | 'code'>;
export interface MachineWorkAdmission { assertAbsent(): Promise<void> }

/** Cooperative admission barrier. Closing it does not stop any existing workspace writer. */
export class MachineOperationGate {
  constructor(private readonly runtime = new ProtectedStateDirectory('/run/gaia-workspace-machine-agent'),
    private readonly maintenance: MachineWorkAdmission = new MachineMaintenanceFiles()) {}

  async operation(action: () => Promise<Observation>): Promise<Observation> {
    let admission: MachineHostFileLock;
    try { admission = await this.shared(); }
    catch (error) {
      // A redelivery may already have a receipt. Closure cannot assert no prior effect.
      if (error instanceof MachineHostLockBusyError || error instanceof MachineMaintenancePendingError) return { state: 'outcome_unknown', code: 'operation_conflict' };
      throw error;
    }
    // The caller queues and journals only after admission; keep ownership through completion.
    try { return await action(); } finally { await admission.release(); }
  }

  async capacity<T>(observe: () => Promise<T>): Promise<T> {
    const admission = await this.shared();
    try { return await observe(); } finally { await admission.release(); }
  }

  /** A pending policy is durable before this exclusive barrier is released; accepted work is never cancelled. */
  async pendingCapacityPolicy<T>(action: () => Promise<T>): Promise<T> {
    await this.maintenance.assertAbsent();
    const lock = await this.acquireMaintenance();
    try { await this.maintenance.assertAbsent(); return await action(); }
    finally { await lock.release(); }
  }

  /** Nonblocking: any accepted or queued operation makes maintenance refuse before mutation. */
  acquireMaintenance(): Promise<MachineHostFileLock> {
    return MachineHostFileLock.acquire(this.runtime, 'operations.lock', 'exclusive');
  }

  private async shared(): Promise<MachineHostFileLock> {
    await this.maintenance.assertAbsent();
    const lock = await MachineHostFileLock.acquire(this.runtime, 'operations.lock', 'shared');
    try { await this.maintenance.assertAbsent(); return lock; }
    catch (error) { await lock.release(); throw error; }
  }
}
