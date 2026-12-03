import type { MaintenanceTask, MaintenanceTaskContext } from '../../../../shared/runtime/maintenance/MaintenanceTask.js';
import type { HostedComputerAllocationRepository, HostedMaintenanceProfile } from '../../domain/ports/repositories/HostedComputerAllocationRepository.js';
import type { ComputerAppServiceImpl } from '../../application/services/computers/ComputerAppServiceImpl.js';

export class HostedComputerMaintenanceTask implements MaintenanceTask {
  readonly name: string;
  readonly enabled = true;
  readonly intervalMs = 5_000;

  constructor(
    private readonly profile: HostedMaintenanceProfile,
    private readonly assignments: HostedComputerAllocationRepository,
    private readonly computers: Pick<ComputerAppServiceImpl, 'reconcileHostedOperation' | 'stopIfIdle'>,
    private readonly idleDeallocateMinutes?: number,
    additionalProfile?: string,
  ) {
    this.name = additionalProfile ? 'workspace.hosted-computers.' + additionalProfile : 'workspace.hosted-computers';
  }

  async run(context: MaintenanceTaskContext) {
    const pending = await this.assignments.pendingOperations(this.profile, 32);
    for (const operation of pending) {
      context.abortSignal?.throwIfAborted();
      await this.computers.reconcileHostedOperation(operation);
    }
    if (this.idleDeallocateMinutes) {
      const cutoff = new Date(context.now.getTime() - this.idleDeallocateMinutes * 60_000);
      for (const computer of await this.assignments.idleComputers(this.profile, cutoff, 32)) {
        context.abortSignal?.throwIfAborted();
        await this.computers.stopIfIdle(computer.userId, computer.id, cutoff);
      }
    }
    return { details: { inspected: pending.length } };
  }
}
