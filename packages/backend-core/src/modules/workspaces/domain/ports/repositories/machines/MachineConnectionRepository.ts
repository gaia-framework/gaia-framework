import type { MachineCapacityReport } from '@gaia-framework/workspace-machine-protocol';
import type { Computer } from '../../../../../../shared/domain/models/workspaces/Computer.js';
import type { ExecutionMachineIdentity } from '../../../models/machines/ExecutionMachineIdentity.js';
import type { MachineCapacityObservation, MachineConnection, MachineConnectionFence } from '../../../models/machines/MachineConnection.js';
import type { MachineRouteAddress } from '../../../../../../shared/application/services/routing/MachineRoutedConnectionAuthority.js';

export const FIRST_CAPACITY_OBSERVATION_GRACE_MS = 5_000;

export interface ClosedMachineCapacityReportObservation {
  status: 'recorded' | 'unavailable';
  admission: 'closed-prerequisites';
}

export interface MachineConnectionRepository {
  proposeNativeRoute?(machine: ExecutionMachineIdentity, connectionId: string): Promise<MachineConnectionFence>;
  claimNativeRoute?(machine: ExecutionMachineIdentity, connection: MachineConnectionFence, expiresAt: Date,
    credentialHash: string, route: MachineRouteAddress): Promise<MachineConnection>;
  claim(machine: ExecutionMachineIdentity, connectionId: string, expiresAt: Date): Promise<MachineConnection>;
  assertCurrent(machine: ExecutionMachineIdentity, fence: MachineConnectionFence): Promise<void>;
  observe(machine: ExecutionMachineIdentity, fence: MachineConnectionFence, capacity: MachineCapacityObservation): Promise<void>;
  observeCapacityReport(machine: ExecutionMachineIdentity, fence: MachineConnectionFence, report: MachineCapacityReport): Promise<ClosedMachineCapacityReportObservation>;
  disconnect(fence: MachineConnectionFence): Promise<void>;
  findFresh(computer: Computer, observedAfter: Date): Promise<MachineConnection | null>;
  /** A pending result grants no readiness. Only the initial heartbeat on this Start's current connection can satisfy it. */
  findLegacyStartObservation?(computer: Computer, connection: MachineConnection, operationId: string, observedAfter: Date):
    Promise<MachineConnection | 'awaiting-first-observation' | null>;
  findManagement(computer: Computer, observedAfter: Date): Promise<MachineConnection | null>;
  /** Readiness candidate only: authenticated current route without asserting heartbeat freshness or capacity. */
  findReadinessCandidate?(computer: Computer): Promise<MachineConnection | null>;
}
