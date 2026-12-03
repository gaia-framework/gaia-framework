import type { WorkspaceRun } from '../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { WorkspaceMachineOperationService } from './WorkspaceMachineOperationService.js';
import type { Computer } from '../../../../../shared/domain/models/workspaces/Computer.js';
import type { WorkspaceExecutionProfiles } from '../../../domain/ports/providers/WorkspaceExecutionProfiles.js';
import type { MachineIdentityRepository } from '../../../domain/ports/repositories/machines/MachineIdentityRepository.js';
import type { MachineConnectionService } from './MachineConnectionService.js';
import type { ExecutionMachineIdentity } from '../../../domain/models/machines/ExecutionMachineIdentity.js';
import type { MachineConnection } from '../../../domain/models/machines/MachineConnection.js';
import type { WorkspaceExecutionProfile } from '../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import { MachineRouteUnavailableError } from '../../../../../shared/domain/errors/MachineRouteUnavailableError.js';
import { MachineComputerReadinessPendingError, type MachineComputerReadinessRepository } from '../../../domain/ports/repositories/machines/MachineComputerReadinessRepository.js';
import { FIRST_CAPACITY_OBSERVATION_GRACE_MS } from '../../../domain/ports/repositories/machines/MachineConnectionRepository.js';

/** Fresh observations select an enrolled location; they do not reserve capacity or attest hardware. */
export class MachineComputerConnectionResolver {
  constructor(private readonly profiles: WorkspaceExecutionProfiles, private readonly identities: MachineIdentityRepository,
    private readonly connections: MachineConnectionService, private readonly readiness?: MachineComputerReadinessRepository) {}

  async resolve(computer: Computer) {
    const profile = this.profile(computer);
    return this.bind(computer, profile, await this.connections.findFresh(computer, 45_000));
  }

  async hasRunningEnsure(computer: Computer, run: WorkspaceRun,
    spec: Parameters<WorkspaceMachineOperationService['hasRunningMachineEnsure']>[2],
    operations: Pick<WorkspaceMachineOperationService, 'hasRunningMachineEnsure'>): Promise<boolean> {
    const profile = this.profile(computer);
    const observation = await this.identify(computer, profile, await this.connections.findFresh(computer, 45_000));
    // This repository locks and checks the connection before and after reading the ensure.
    // Its boolean result cannot be used as dispatch authority.
    return operations.hasRunningMachineEnsure(run, observation, spec);
  }

  async resolveManagement(computer: Computer) {
    const profile = this.profile(computer);
    return this.bind(computer, profile, await this.connections.findManagement(computer, 45_000));
  }

  async resolveReadiness(computer: Computer, operationId?: string) {
    if (this.readiness && computer.status === 'starting' && operationId) return this.startReadiness(computer, operationId, this.readiness);
    if (this.readiness) {
      const target = await this.resolveManagement(computer);
      if (await this.readiness.assertNativeReady(computer, target.profile, target.machine, target.connection, operationId)) {
        return { ...target, nativeCapacity: true };
      }
    }
    return { ...await this.resolve(computer), nativeCapacity: false };
  }

  private async startReadiness(computer: Computer, operationId: string, readiness: MachineComputerReadinessRepository) {
    const started = performance.now(), deadline = started + 60_000;
    const target = await this.bind(computer, this.profile(computer), await this.connections.findReadinessCandidate(computer));
    const expiresAt = target.connection.expiresAt.getTime();
    if (!Number.isFinite(expiresAt)) throw new Error('Machine connection expiry is unavailable');
    while (true) {
      // The same original route/credential owns every attempt. A replacement cannot prolong this Start.
      const current = await this.currentStartIdentity(computer, target.machine, target.connection);
      assertReadinessTime(deadline, expiresAt, 'Machine native readiness wait expired');
      let waitUntil = deadline;
      try {
        const nativeCapacity = await readiness.assertNativeReady(computer, target.profile, current, target.connection, operationId);
        assertReadinessTime(deadline, expiresAt, 'Machine native readiness wait expired');
        if (nativeCapacity) return { ...target, machine: current, nativeCapacity: true };
        const observation = await this.legacyStartConnection(computer, current, target.connection, operationId);
        if (observation) {
          assertReadinessTime(deadline, expiresAt, 'Machine readiness wait expired');
          return { ...target, machine: current, connection: observation, nativeCapacity: false };
        }
        waitUntil = Math.min(waitUntil, started + FIRST_CAPACITY_OBSERVATION_GRACE_MS);
      } catch (error) {
        if (!(error instanceof MachineComputerReadinessPendingError)) throw error;
      }
      const remaining = Math.min(waitUntil - performance.now(), expiresAt - Date.now());
      if (remaining <= 0) throw new Error('Machine readiness wait expired');
      // No database transaction or guest command spans the wait for the next observation.
      await new Promise<void>(resolve => setTimeout(resolve, Math.min(250, remaining)));
    }
  }

  private async currentStartIdentity(computer: Computer, machine: ExecutionMachineIdentity, connection: MachineConnection) {
    await this.connections.assertCurrent(machine, connection);
    const current = await this.identities.findMachine(machine.id);
    assertAssignment(current, computer, connection.credentialEpoch);
    if (current.publicKey !== machine.publicKey || current.architecture !== machine.architecture) {
      throw new Error('Machine Computer identity changed while awaiting readiness');
    }

    return current;
  }

  private async legacyStartConnection(computer: Computer, machine: ExecutionMachineIdentity, connection: MachineConnection, operationId: string) {
    const observation = await this.connections.findLegacyStartObservation(computer, connection, operationId);
    if (observation === 'awaiting-first-observation') return;
    if (!observation) throw new MachineRouteUnavailableError('observation');
    await this.connections.assertCurrent(machine, observation);
    return observation;
  }

  private profile(computer: Computer): WorkspaceExecutionProfile {
    const profile = this.profiles.resolvePlacement(computer.placement);
    if (!profile.machine || computer.status === 'deleted') throw new Error('Machine Computer placement is unavailable');
    return profile;
  }

  private async bind(computer: Computer, profile: WorkspaceExecutionProfile, connection: MachineConnection | null) {
    const target = await this.identify(computer, profile, connection);
    await this.connections.assertCurrent(target.machine, target.connection);
    return target;
  }

  private async identify(computer: Computer, profile: WorkspaceExecutionProfile, connection: MachineConnection | null) {
    if (!connection) throw new MachineRouteUnavailableError('observation');
    const machine = await this.identities.findMachine(connection.machineId);
    assertAssignment(machine, computer, connection.credentialEpoch);
    if (machine.architecture !== profile.machine!.architecture) throw new Error('Machine architecture does not match its profile');
    return { profile, machine, connection };
  }
}

function assertReadinessTime(deadline: number, expiresAt: number, message: string) {
  if (performance.now() >= deadline || Date.now() >= expiresAt) throw new Error(message);
}

function assertAssignment(machine: ExecutionMachineIdentity | null, computer: Computer, credentialEpoch: number): asserts machine is ExecutionMachineIdentity {
  if (machine?.status !== 'enrolled' || machine.userId !== computer.userId || machine.computerId !== computer.id
    || machine.assignmentGeneration !== computer.assignmentGeneration || machine.credentialEpoch !== credentialEpoch) {
    throw new Error('Machine Computer assignment is unavailable');
  }
}
