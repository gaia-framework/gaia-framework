import type { MachineOperation, WorkspaceConnectionAuthority, ActiveCapacityObservation } from '@gaia-framework/workspace-machine-protocol';
import type { WorkspaceLifecycleLease } from '../../../domain/models/WorkspaceLifecycleLease.js';
import type { ExecutionMachineIdentity } from '../../../domain/models/machines/ExecutionMachineIdentity.js';
import type { MachineDispatchAuthority, MachineConnectionFence } from '../../../domain/models/machines/MachineConnection.js';
import type { MachineOperationObservation } from '../../../domain/models/machines/WorkspaceMachineOperation.js';
import type { WorkspaceMachineAuthorityProtector } from '../../../domain/ports/providers/machines/WorkspaceMachineAuthorityProtector.js';
import type { WorkspaceMachineOperationRepository, ActiveWorkspaceMachineOperationRepository } from '../../../domain/ports/repositories/machines/WorkspaceMachineOperationRepository.js';

import type { PendingMachineCapacityIntentRepository, ActiveMachineCapacityIntentRepository } from '../../../domain/ports/repositories/machines/capacity/PendingMachineCapacityIntentRepository.js';
import type { PendingCapacityEnsureDraft, ActiveCapacityRetirementDraft } from '../../../domain/models/machines/PendingMachineCapacityIntent.js';
import type { WorkspaceMachineActiveCapacityAuthorityProtector } from '../../../domain/ports/providers/machines/WorkspaceMachineCapacityAuthorityProtector.js';
import type { WorkspaceMachineDispatchRepository } from '../../../domain/ports/repositories/machines/WorkspaceMachineDispatchRepository.js';

/** Routing forwards only accepted operation IDs. Private authority is retrieved at the authenticated socket owner. */
export class WorkspaceMachineOperationService {
  constructor(private readonly operations: WorkspaceMachineOperationRepository, private readonly protector: WorkspaceMachineAuthorityProtector,
    private readonly dispatches?: WorkspaceMachineDispatchRepository, private readonly pendingIntents?: PendingMachineCapacityIntentRepository,
    private readonly activeIntents?: ActiveMachineCapacityIntentRepository, private readonly activeOperations?: ActiveWorkspaceMachineOperationRepository,
    private readonly activeProtector?: WorkspaceMachineActiveCapacityAuthorityProtector) {}

  async hasRunningMachineEnsure(...args: Parameters<WorkspaceMachineOperationRepository['hasRunningMachineEnsure']>): Promise<boolean> {
    return this.operations.hasRunningMachineEnsure(...args);
  }

  async readGuiWaitIdentity(...args: Parameters<WorkspaceMachineOperationRepository['readGuiWaitIdentity']>) {
    return this.operations.readGuiWaitIdentity(...args);
  }

  async requiresCapacityPreparation(computerId: string): Promise<boolean> {
    const intents = this.activeIntents ?? this.pendingIntents;
    return intents ? intents.requiresPreparation(computerId) : false;
  }

  preparePendingCapacity(draft: PendingCapacityEnsureDraft) {
    if (!this.pendingIntents) throw new Error('Pending capacity intent wiring is unavailable');
    return this.pendingIntents.preparePendingEnsure(draft);
  }

  prepareActiveCapacityEnsure(draft: PendingCapacityEnsureDraft) {
    if (!this.activeIntents) throw new Error('Original active capacity preparation is unavailable');
    return this.activeIntents.prepareActiveEnsure(draft);
  }

  prepareActiveCapacityRetirement(draft: ActiveCapacityRetirementDraft) {
    if (!this.activeIntents) throw new Error('Original active capacity retirement is unavailable');
    return this.activeIntents.prepareActiveRetirement(draft);
  }

  async prepare(operation: MachineOperation, lease: WorkspaceLifecycleLease, authority?: WorkspaceConnectionAuthority) {
    const protectedAuthority = authority ? this.protector.seal(authority, operation) : undefined;
    return this.operations.accept(operation, lease, protectedAuthority);
  }

  async forDispatch(operationId: string, machineId: string) {
    const record = await this.operations.findForDispatch(operationId, machineId);
    if (!record) throw new Error('Accepted machine operation is unavailable');
    return { operation: record.operation,
      ...(record.protectedAuthority ? { authority: this.protector.open(record.protectedAuthority, record.operation) } : {}) };
  }

  /** No fallback to the legacy ID-only reader when current SQL dispatch wiring is unavailable. */
  async forCurrentDispatch(operationId: string, authority: MachineDispatchAuthority) {
    if (!this.dispatches) throw new Error('Current machine dispatch is unavailable');
    const record = await (this.dispatches.beginDispatch?.(operationId, authority)
      ?? this.dispatches.findForCurrentDispatch(operationId, authority));
    if (!record) throw new Error('Accepted machine operation is unavailable');
    if (record.operation.version === 3) {
      if (!this.dispatches.beginDispatch) throw new Error('Original native dispatch admission is unavailable');
      if (record.state !== 'prepared' && record.state !== 'accepted') {
        return { operation: record.operation, persistedObservation: { operationId: record.operation.id,
          requestDigest: record.operation.requestDigest, state: record.state,
          ...(record.code ? { code: record.code } : {}) } };
      }
      if (record.operation.kind === 'workspace.ensure') {
        if (!record.protectedAuthority || !this.activeProtector) throw new Error('Original active supervisor authority is unavailable');
        return { operation: record.operation, authority: this.activeProtector.openActiveCapacityEnsure(record.protectedAuthority, record.operation) };
      }
      return { operation: record.operation };
    }

    return { operation: record.operation,
      ...(record.protectedAuthority ? { authority: this.protector.open(record.protectedAuthority, record.operation) } : {}) };
  }

  inspectNativeRetirementOwned(userId: string, workspaceId: string) {
    if (!this.activeOperations) throw new Error('Original native retirement inspection is unavailable');
    return this.activeOperations.inspectNativeRetirementOwned(userId, workspaceId);
  }

  async observeActive(machine: ExecutionMachineIdentity, observation: ActiveCapacityObservation, connection: MachineConnectionFence) {
    if (!this.activeOperations) throw new Error('Original active observation owner is unavailable');
    const record = await this.activeOperations.observeActive(machine, observation, connection);
    if (record.state === 'prepared') throw new Error('Active observation did not advance its original intent');
    return { operationId: record.operation.id, requestDigest: record.operation.requestDigest,
      state: record.state, ...(record.code ? { code: record.code } : {}) };
  }

  async observe(machine: ExecutionMachineIdentity, observation: MachineOperationObservation, connection: MachineConnectionFence) {
    const record = await this.operations.observe(machine, observation, connection);
    if (record.state === 'prepared') throw new Error('Machine observation did not advance accepted intent');
    return { operationId: record.operation.id, requestDigest: record.operation.requestDigest,
      state: record.state, ...(record.code ? { code: record.code } : {}) };
  }
}
