import { MachineCapacityReportSchema, type MachineCapacityReport } from '@gaia-framework/workspace-machine-protocol';
import type { Computer } from '../../../../../shared/domain/models/workspaces/Computer.js';
import type { ExecutionMachineIdentity } from '../../../domain/models/machines/ExecutionMachineIdentity.js';
import type { MachineCapacityObservation, MachineConnection, MachineConnectionFence } from '../../../domain/models/machines/MachineConnection.js';
import type { MachineConnectionRepository } from '../../../domain/ports/repositories/machines/MachineConnectionRepository.js';
import type { MachineRouteAddress } from '../../../../../shared/application/services/routing/MachineRoutedConnectionAuthority.js';

/** Connection authority and observations survive API replacement; neither proves a storage writer stopped. */
export class MachineConnectionService {
  constructor(private readonly connections: MachineConnectionRepository) {}

  proposeNativeRoute(machine: ExecutionMachineIdentity, connectionId: string) {
    if (!this.connections.proposeNativeRoute) throw new Error('Staged machine connection wiring is unavailable');
    return this.connections.proposeNativeRoute(machine, connectionId);
  }

  claimNativeRoute(machine: ExecutionMachineIdentity, connection: MachineConnectionFence, expiresAt: Date,
    credentialHash: string, route: MachineRouteAddress) {
    if (!this.connections.claimNativeRoute) throw new Error('Staged machine connection wiring is unavailable');
    return this.connections.claimNativeRoute(machine, connection, expiresAt, credentialHash, route);
  }

  claim(machine: ExecutionMachineIdentity, connectionId: string, expiresAt: Date) {
    return this.connections.claim(machine, connectionId, expiresAt);
  }

  assertCurrent(machine: ExecutionMachineIdentity, fence: MachineConnectionFence) {
    return this.connections.assertCurrent(machine, fence);
  }

  observe(machine: ExecutionMachineIdentity, fence: MachineConnectionFence, capacity: MachineCapacityObservation) {
    if (!validCapacity(capacity.availableCpuMillis, 64_000) || !validCapacity(capacity.availableMemoryBytes, 274_877_906_944)
      || typeof capacity.storageReady !== 'boolean') throw new Error('Invalid machine capacity observation');
    return this.connections.observe(machine, fence, capacity);
  }

  observeCapacityReport(machine: ExecutionMachineIdentity, fence: MachineConnectionFence, report: MachineCapacityReport) {
    return this.connections.observeCapacityReport(machine, fence, MachineCapacityReportSchema.parse(report));
  }

  disconnect(fence: MachineConnectionFence) { return this.connections.disconnect(fence); }

  findManagement(computer: Computer, maximumAgeMs: number) {
    if (!Number.isSafeInteger(maximumAgeMs) || maximumAgeMs < 1 || maximumAgeMs > 60_000) throw new Error('Invalid machine observation age');
    return this.connections.findManagement(computer, new Date(Date.now() - maximumAgeMs));
  }

  findReadinessCandidate(computer: Computer) {
    if (!this.connections.findReadinessCandidate) throw new Error('Machine native readiness candidate lookup is unavailable');
    return this.connections.findReadinessCandidate(computer);
  }

  findLegacyStartObservation(computer: Computer, connection: MachineConnection, operationId: string) {
    if (!this.connections.findLegacyStartObservation) throw new Error('Machine Start observation lookup is unavailable');
    return this.connections.findLegacyStartObservation(computer, connection, operationId, new Date(Date.now() - 45_000));
  }

  findFresh(computer: Computer, maximumAgeMs: number) {
    if (!Number.isSafeInteger(maximumAgeMs) || maximumAgeMs < 1 || maximumAgeMs > 60_000) throw new Error('Invalid machine observation age');
    return this.connections.findFresh(computer, new Date(Date.now() - maximumAgeMs));
  }
}

function validCapacity(value: number, maximum: number) { return Number.isSafeInteger(value) && value >= 0 && value <= maximum; }
