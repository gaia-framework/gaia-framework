import type { WorkspaceExecutionProfile } from '../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { Computer, ComputerOperation, HostedDataDisk } from '../../../../../shared/domain/models/workspaces/Computer.js';
import type { HostedComputerAllocation, HostedComputerLimit, HostedComputerLimits } from '../../models/HostedComputerAllocation.js';

export type HostedMaintenanceProfile = Pick<WorkspaceExecutionProfile, 'id' | 'revision'>;
export type HostedComputerClaim = { allocation: HostedComputerAllocation } | { limit: HostedComputerLimit } | { withdrawn: true };

export type HostedAllocationUpdate = Partial<Pick<HostedComputerAllocation, 'state' | 'diskIdentity' | 'nicIdentity' | 'vmIdentity' | 'principalId'>>;
export interface HostedComputerAllocationRepository {
  reconcile(computer: Computer, operationId: string, action: 'start' | 'stop',
    step: (allocation: HostedComputerAllocation) => Promise<HostedAllocationUpdate>): Promise<HostedComputerAllocation | undefined>;
  /** Commits an independent readiness observation only while its Computer, Start and allocation are current. */
  confirmReady(computer: Computer, operationId: string, observed: HostedComputerAllocation): Promise<boolean>;
  pendingOperations(profile: HostedMaintenanceProfile, limit: number): Promise<ComputerOperation[]>;
  idleComputers(profile: HostedMaintenanceProfile, idleBefore: Date, limit: number): Promise<Array<Pick<Computer, 'id' | 'userId'>>>;
  /** Serializes deployment-wide reservations before any cloud side effect. */
  claim(computer: Computer, disk: HostedDataDisk, limits: HostedComputerLimits, operationId?: string): Promise<HostedComputerClaim>;
}
