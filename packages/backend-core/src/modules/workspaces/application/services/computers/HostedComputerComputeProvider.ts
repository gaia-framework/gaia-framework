import type { Computer, HostedDataDisk } from '../../../../../shared/domain/models/workspaces/Computer.js';
import { HostedComputerPending, type HostedComputerAllocation, type HostedComputerLimits } from '../../../domain/models/HostedComputerAllocation.js';
import type { ComputerComputeProvider } from '../../../domain/ports/providers/computers/ComputerComputeProvider.js';
import { HostedComputerOwnershipError, HostedComputerPlacementRejected, type HostedComputerCloud } from '../../../domain/ports/providers/computers/HostedComputerCloud.js';
import type { HostedAllocationUpdate, HostedComputerAllocationRepository } from '../../../domain/ports/repositories/HostedComputerAllocationRepository.js';

export class HostedComputerComputeProvider implements ComputerComputeProvider {
  constructor(private readonly assignments: HostedComputerAllocationRepository, private readonly cloud: HostedComputerCloud,
    private readonly machine: () => ComputerComputeProvider, private readonly policy: { dataDiskGiB: number; dataDiskSku: HostedDataDisk['sku']; limits: HostedComputerLimits }) {}

  async ensureReady(computer: Computer, operationId: string): Promise<void> {
    const disk = { sizeGiB: this.policy.dataDiskGiB, sku: this.policy.dataDiskSku };
    const claim = await this.assignments.claim(computer, disk, this.policy.limits, operationId);
    if ('withdrawn' in claim) throw new HostedComputerPending('The requesting Runs have ended');
    if ('limit' in claim) throw new HostedComputerPending(claim.limit);
    let checkGuest = false;
    const allocation = await this.assignments.reconcile(computer, operationId, 'start', async original => {
      if (original.state !== 'preparing') return {};
      const observed = await this.observe(original);
      if (observed.vmIdentity && original.vmIdentity === observed.vmIdentity && original.principalId === observed.principalId) {
        checkGuest = computer.assignmentGeneration > 0;
        return {};
      }
      return observed;
    });
    if (allocation?.state === 'recovery_required') throw new HostedComputerOwnershipError('Hosted Computer requires recovery');
    if (allocation?.state === 'ready') return;
    if (checkGuest && allocation?.state === 'preparing') {
      // Machine readiness locks the Computer on its own database connection.
      try { await this.machine().ensureReady(computer, operationId); }
      catch { throw new HostedComputerPending('Preparing hosted Computer'); }
      if (await this.assignments.confirmReady(computer, operationId, allocation)) return;
    }
    throw new HostedComputerPending('Preparing hosted Computer');
  }

  async stop(computer: Computer, operationId: string): Promise<void> {
    const allocation = await this.assignments.reconcile(computer, operationId, 'stop', async current => {
      if (current.state === 'ready') return { state: 'deallocating' };
      return current.state === 'deallocating' ? this.observe(current) : {};
    });
    if (!allocation || allocation.state === 'deallocated') return;
    if (allocation.state === 'recovery_required') throw new HostedComputerOwnershipError('Unable to confirm hosted writer identity');
    throw new HostedComputerPending('Waiting for confirmed Azure deallocation');
  }

  private async observe(allocation: HostedComputerAllocation): Promise<HostedAllocationUpdate> {
    try {
      const observed = await this.cloud.reconcile(allocation);
      switch (observed.phase) {
        case 'waiting': return {};
        case 'disk': return { diskIdentity: observed.diskIdentity };
        case 'nic': return { nicIdentity: observed.nicIdentity };
        case 'guest': return { vmIdentity: observed.vmIdentity, principalId: observed.principalId };
        case 'deallocated': return { state: 'deallocated' };
      }
    } catch (error) {
      if (error instanceof HostedComputerOwnershipError || error instanceof HostedComputerPlacementRejected) return { state: 'recovery_required' };
      // A transient observation still counts as a polling turn so other pending Computers get a turn.
      return {};
    }
  }
}
