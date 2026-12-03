import type { PendingLegacyMachineCapacityCapture } from '../../../../models/machines/PossibleLegacyMachineCapacityHold.js';
import type { PendingMachineCapacityHandoff } from '@gaia-framework/workspace-machine-protocol';
import type { ExecutionMachineIdentity } from '../../../../models/machines/ExecutionMachineIdentity.js';
import type { MachineConnectionFence } from '../../../../models/machines/MachineConnection.js';
import type { PendingMachineCapacityApproval, PendingMachineCapacityRegistration } from '../../../../models/machines/MachineCapacityRegistration.js';

/** Owner projection of closed policy or a validated native publication. Phase labels cannot establish native activation. */
export interface OwnedMachineCapacityStatus {
  version: 1;
  computerId: string;
  machineId: string | null;
  assignmentGeneration: number;
  status: 'unregistered' | 'pending' | 'reconciliation-required' | 'active' | 'sealed';
  policy: { id: string; revision: number; digest: string; total: { cpuMillis: number; memoryBytes: number } } | null;
  activationGeneration: number | null;
  held: { generations: string; cpuMillis: string; memoryBytes: string };
}

/** This port can only close an immutable approved policy pending actual reconciliation. */
export interface MachineCapacityRegistrationRepository {
  inspectOwnedStatus?(computerId: string, userId: string): Promise<OwnedMachineCapacityStatus | null>;
  /** Conservative accepted SQL history only; optional for unchanged legacy adapters. */
  capturePendingLegacyHolds?(machine: ExecutionMachineIdentity, fence: MachineConnectionFence): Promise<PendingLegacyMachineCapacityCapture>;
  /** Authenticated OFFER only: atomically retain possible SQL writers before returning the pending handoff. */
  preparePendingHandoff?(machine: ExecutionMachineIdentity, fence: MachineConnectionFence): Promise<PendingMachineCapacityHandoff | null>;
  registerPending(approval: PendingMachineCapacityApproval): Promise<PendingMachineCapacityRegistration>;
  findPendingHandoff(machine: ExecutionMachineIdentity, fence: MachineConnectionFence): Promise<PendingMachineCapacityHandoff | null>;
}
