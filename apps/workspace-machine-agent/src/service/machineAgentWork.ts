import type { MachineOperationGate } from '../process/MachineOperationGate.js';
import type { RetainedDataDisk } from '../storage/RetainedDataDisk.js';
import type { MachineConnectionOptions } from '../transport/MachineConnection.js';
import type { MachineWorkspaceLifecycle } from '../workspaces/MachineWorkspaceLifecycle.js';

/** One composition for normal and recipient-bound agents; authority checks run before any workload callback. */
export function machineAgentWork(operations: MachineOperationGate, disk: Pick<RetainedDataDisk, 'verify'>,
  lifecycle: Pick<MachineWorkspaceLifecycle, 'available' | 'execute'>
    & Partial<Pick<MachineWorkspaceLifecycle, 'closedCapacityReport' | 'installPendingCapacity'>>): Pick<MachineConnectionOptions, 'capacity' | 'operation' | 'closedCapacityReport' | 'installPendingCapacity'> {
  return {
    installPendingCapacity: lifecycle.installPendingCapacity ? (handoff, assignment, assertCurrent) => operations.pendingCapacityPolicy(async () => {
      assertCurrent();
      await disk.verify();
      assertCurrent();
      return lifecycle.installPendingCapacity!(handoff, assignment, assertCurrent);
    }) : undefined,
    closedCapacityReport: lifecycle.closedCapacityReport ? assignment => operations.capacity(async () => {
      await disk.verify();
      return lifecycle.closedCapacityReport!(assignment);
    }) : undefined,
    capacity: async () => {
      try {
        const capacity = await operations.capacity(async () => {
          await disk.verify();
          return lifecycle.available();
        });
        return { availableCpuMillis: capacity.cpuMillis, availableMemoryBytes: capacity.memoryBytes, storageReady: true };
      } catch { return { availableCpuMillis: 0, availableMemoryBytes: 0, storageReady: false }; }
    },
    operation: (operation, assignment, authority) => operations.operation(() => lifecycle.execute(operation, assignment, authority)),
  };
}
