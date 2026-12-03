import type { MachineOperation, ActiveCapacityObservation } from '@gaia-framework/workspace-machine-protocol';
import type { WorkspaceLifecycleLease } from '../../../models/WorkspaceLifecycleLease.js';
import type { ExecutionMachineIdentity } from '../../../models/machines/ExecutionMachineIdentity.js';
import type { MachineConnectionFence, MachineDispatchAuthority } from '../../../models/machines/MachineConnection.js';
import type { WorkspaceRun } from '../../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type {
  MachineOperationObservation, WorkspaceMachineOperationRecord, ActiveWorkspaceMachineOperationRecord,
} from '../../../models/machines/WorkspaceMachineOperation.js';
import type { Computer } from '../../../../../../shared/domain/models/workspaces/Computer.js';
import type { WorkspaceGuiMachineWaitIdentity } from '../../../../../../shared/application/services/workspaces/desktop/WorkspaceGuiWaitAuthority.js';

export interface WorkspaceMachineOperationRepository {
  /** Terminal original ensure only; never releases the protected connection authority. */
  hasRunningMachineEnsure(run: WorkspaceRun, authority: MachineDispatchAuthority,
    spec: Extract<MachineOperation, { kind: 'workspace.ensure' }>['spec']): Promise<boolean>;
  readGuiWaitIdentity(run: WorkspaceRun,computer: Computer,architecture: string,
    spec: Extract<MachineOperation, { kind: 'workspace.ensure' }>['spec']): Promise<WorkspaceGuiMachineWaitIdentity | null>;
  accept(operation: MachineOperation, lease: WorkspaceLifecycleLease, protectedAuthority?: string): Promise<WorkspaceMachineOperationRecord>;
  findForDispatch(operationId: string, machineId: string): Promise<WorkspaceMachineOperationRecord | null>;
  observe(machine: ExecutionMachineIdentity, observation: MachineOperationObservation, connection: MachineConnectionFence): Promise<WorkspaceMachineOperationRecord>;
}

export interface ActiveWorkspaceMachineOperationRepository extends WorkspaceMachineOperationRepository {
  inspectNativeRetirementOwned(userId: string, workspaceId: string): Promise<import('../../../models/machines/WorkspaceMachineOperation.js').NativeWorkspaceRetirementObservation | null>;
  observeActive(machine: ExecutionMachineIdentity, observation: ActiveCapacityObservation, connection: MachineConnectionFence): Promise<ActiveWorkspaceMachineOperationRecord>;
}
