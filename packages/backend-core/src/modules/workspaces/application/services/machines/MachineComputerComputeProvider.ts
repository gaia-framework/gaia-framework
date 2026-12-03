import type { Computer } from '../../../../../shared/domain/models/workspaces/Computer.js';
import type { ComputerComputeProvider } from '../../../domain/ports/providers/computers/ComputerComputeProvider.js';
import type { MachineComputerConnectionResolver } from './MachineComputerConnectionResolver.js';

/** Bring-your-own machines control admission only; stopping a Computer never powers off its host. */
export class MachineComputerComputeProvider implements ComputerComputeProvider {
  constructor(private readonly targets: MachineComputerConnectionResolver) {}

  async ensureReady(computer: Computer, operationId?: string): Promise<void> {
    const { profile, connection, nativeCapacity } = await this.targets.resolveReadiness(computer, operationId);
    if (nativeCapacity) return;
    const capacity = connection.capacity, policy = profile.machine!;
    if (!capacity?.storageReady || capacity.availableCpuMillis < policy.cpuMillis || capacity.availableMemoryBytes < policy.memoryBytes) {
      throw new Error('Machine has insufficient observed capacity');
    }
  }

  async stop(_computer: Computer): Promise<void> {
    // The Computer repository refuses active workspaces. Physical power control belongs to a separate allocator.
  }
}
