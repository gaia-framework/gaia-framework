import type { Computer } from '../../../../../../shared/domain/models/workspaces/Computer.js';
import type { WorkspaceExecutionProfile } from '../../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { ExecutionMachineIdentity } from '../../../models/machines/ExecutionMachineIdentity.js';
import type { MachineConnectionFence } from '../../../models/machines/MachineConnection.js';

/** Exact native publication is current; only its separate management observation is not fresh yet. */
export class MachineComputerReadinessPendingError extends Error {
  constructor() { super('Machine native readiness is awaiting a fresh management observation'); }
}

/** Readiness is a current SQL observation, never a reservation or dispatch certificate. */
export interface MachineComputerReadinessRepository {
  /** False means no registered native policy. Registered but unavailable capacity must reject. */
  assertNativeReady(computer: Computer, profile: WorkspaceExecutionProfile, machine: ExecutionMachineIdentity,
    connection: MachineConnectionFence, operationId?: string): Promise<boolean>;
}
