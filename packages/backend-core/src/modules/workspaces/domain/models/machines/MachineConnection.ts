import type { ExecutionMachineIdentity } from './ExecutionMachineIdentity.js';
import type { MachineRouteAddress } from '../../../../../shared/application/services/routing/MachineRoutedConnectionAuthority.js';

/** Authenticated socket snapshot; repositories must still validate it against current SQL ownership. */
export interface MachineDispatchAuthority {
  machine: ExecutionMachineIdentity;
  connection: MachineConnectionFence;
}

export interface MachineConnectionFence {
  machineId: string;
  connectionId: string;
  generation: number;
}

export interface MachineCapacityObservation {
  availableCpuMillis: number;
  availableMemoryBytes: number;
  storageReady: boolean;
  workspacePerformance?: import('@gaia-framework/workspace-machine-protocol').WorkspacePerformanceSample[];
}

export interface MachineConnection extends MachineConnectionFence {
  /** Stored connection-row format. Native capacity routes carry additional durable authority. */
  protocolVersion?: 1 | 3;
  route?: MachineRouteAddress;
  handoverCommitId?: string | null;
  credentialEpoch: number;
  assignmentGeneration: number;
  expiresAt: Date;
  createdAt: Date;
  closedAt?: Date;
  observedAt?: Date;
  capacity?: MachineCapacityObservation;
}
