import type { ExecutionMachineIdentity } from '../../../domain/models/machines/ExecutionMachineIdentity.js';
import type { MachineConnectionFence } from '../../../domain/models/machines/MachineConnection.js';
import {
  MachineCapacityApprovalRequestSchema, approvePendingMachineCapacity, pendingCapacityUnavailable,
  PendingMachineCapacityUnavailableError,
} from '../../../domain/models/machines/MachineCapacityRegistration.js';
import type { ComputerRepository } from '../../../domain/ports/repositories/ComputerRepository.js';
import type { WorkspaceExecutionProfiles } from '../../../domain/ports/providers/WorkspaceExecutionProfiles.js';
import type { MachineCapacityRegistrationRepository } from '../../../domain/ports/repositories/machines/capacity/MachineCapacityRegistrationRepository.js';
import { ComputerLifecycleError } from '../../../domain/errors/ComputerLifecycleError.js';
import { NativeInitialArmDispositionRequestSchema, type NativeInitialDispositionCompletion } from '@gaia-framework/workspace-machine-protocol';
import type { MachineInitialArmDispositionRepository } from '../../../domain/ports/repositories/machines/capacity/MachineInitialArmDispositionRepository.js';

/** actorUserId is supplied by an authenticated application caller, never a machine report. */
export class MachineCapacityRegistrationService {
  constructor(private readonly computers: ComputerRepository, private readonly profiles: WorkspaceExecutionProfiles,
    private readonly registrations: MachineCapacityRegistrationRepository,
    private readonly initialDispositions?: MachineInitialArmDispositionRepository) {}

  async approveInitialDispositionOwned(actorUserId: string, computerId: string, body: unknown) {
    const computer = await this.computers.findOwned(computerId, actorUserId);
    if (!computer) throw new ComputerLifecycleError('computer_not_found', 'Computer not found');
    const request = NativeInitialArmDispositionRequestSchema.parse(body);
    if (!this.initialDispositions) throw new Error('Initial native disposition is unavailable');
    const profile = this.profiles.resolvePlacement(computer.placement);
    try { return await this.initialDispositions.approveOwned(actorUserId, computerId, request, profile); }
    catch (error) {
      if (error instanceof PendingMachineCapacityUnavailableError) throw new ComputerLifecycleError('computer_conflict', 'Initial native disposition conflicts');
      throw error;
    }
  }

  initialDispositionForConnection(machine: ExecutionMachineIdentity, fence: MachineConnectionFence, recoveryId: string) {
    if (!this.initialDispositions) throw pendingCapacityUnavailable();
    return this.initialDispositions.forConnection(machine, fence, recoveryId);
  }

  completeInitialDisposition(machine: ExecutionMachineIdentity, fence: MachineConnectionFence, recoveryId: string,
    dispositionSha256: string, completion: NativeInitialDispositionCompletion) {
    if (!this.initialDispositions) throw pendingCapacityUnavailable();
    return this.initialDispositions.complete(machine, fence, recoveryId, dispositionSha256, completion);
  }

  /** Owner intent creates only the existing immutable closed pending approval. */
  async approveOwned(actorUserId: string, computerId: string, body: unknown) {
    if (!await this.computers.findOwned(computerId, actorUserId)) {
      throw new ComputerLifecycleError('computer_not_found', 'Computer not found');
    }
    const request = MachineCapacityApprovalRequestSchema.omit({ computerId: true }).parse(body);
    try {
      const registration = await this.approvePending(actorUserId, { ...request, computerId });
      return { version: 1 as const, computerId, policyId: registration.approval.policy.id,
        policyRevision: registration.approval.policy.revision, policyDigest: registration.approval.policyDigest,
        phase: registration.phase, admission: registration.admission, total: registration.approval.policy.total,
        createdAt: registration.createdAt.toISOString() };
    } catch (error) {
      if (error instanceof PendingMachineCapacityUnavailableError) {
        throw new ComputerLifecycleError('computer_conflict', 'Computer capacity policy conflicts');
      }
      throw error;
    }
  }

  async inspectOwned(actorUserId: string, computerId: string) {
    if (!await this.computers.findOwned(computerId, actorUserId)) {
      throw new ComputerLifecycleError('computer_not_found', 'Computer not found');
    }
    if (!this.registrations.inspectOwnedStatus) throw new Error('Computer capacity projection is unavailable');
    const current = await this.registrations.inspectOwnedStatus(computerId, actorUserId);
    if (!current) throw new ComputerLifecycleError('computer_not_found', 'Computer not found');

    return current;
  }

  /** Preparation is distinct from the pure reader used to validate a durable pending ACK. */
  prepareForConnection(machine: ExecutionMachineIdentity, fence: MachineConnectionFence) {
    if (!this.registrations.preparePendingHandoff) throw pendingCapacityUnavailable();
    return this.registrations.preparePendingHandoff(machine, fence);
  }

  pendingForConnection(machine: ExecutionMachineIdentity, fence: MachineConnectionFence) {
    return this.registrations.findPendingHandoff(machine, fence);
  }

  /** Explicit internal operation only. Pending ACK/report does not invoke this or supply inventory authority. */
  capturePendingLegacyHolds(machine: ExecutionMachineIdentity, fence: MachineConnectionFence) {
    if (!this.registrations.capturePendingLegacyHolds) throw pendingCapacityUnavailable();
    return this.registrations.capturePendingLegacyHolds(machine, fence);
  }

  async approvePending(actorUserId: string, input: unknown) {
    const request = MachineCapacityApprovalRequestSchema.parse(input);
    const computer = await this.computers.findOwned(request.computerId, actorUserId);
    if (!computer) throw pendingCapacityUnavailable();
    const profile = this.profiles.resolvePlacement(computer.placement);
    const approval = approvePendingMachineCapacity(actorUserId, computer, profile, request);
    return this.registrations.registerPending(approval);
  }
}
