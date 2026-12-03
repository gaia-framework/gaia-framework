import type { NativeInitialArmDispositionRequest, NativeInitialArmDisposition, NativeInitialDispositionCompletion }
  from '@gaia-framework/workspace-machine-protocol';
import type { ExecutionMachineIdentity } from '../../../../models/machines/ExecutionMachineIdentity.js';
import type { MachineConnectionFence } from '../../../../models/machines/MachineConnection.js';
import type { WorkspaceExecutionProfile } from '../../../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';

/** SQL exclusion and current owner approval only. No local cleanup, native receipt or writer fence is inferred. */
export interface MachineInitialArmDispositionRepository {
  approveOwned(userId: string, computerId: string, request: NativeInitialArmDispositionRequest,
    profile: WorkspaceExecutionProfile): Promise<NativeInitialArmDisposition>;
  forConnection(machine: ExecutionMachineIdentity, connection: MachineConnectionFence, recoveryId: string): Promise<NativeInitialArmDisposition>;
  complete(machine: ExecutionMachineIdentity, connection: MachineConnectionFence, recoveryId: string,
    dispositionSha256: string, completion: NativeInitialDispositionCompletion): Promise<NativeInitialDispositionCompletion>;
}
