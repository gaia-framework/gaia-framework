import type { MachineDispatchAuthority } from '../../../models/machines/MachineConnection.js';
import type { DispatchableWorkspaceMachineOperationRecord } from '../../../models/machines/WorkspaceMachineOperation.js';

/** Current SQL authority is mandatory. Hosted reads bind the original durable send claim before releasing private authority. */
export interface WorkspaceMachineDispatchRepository {
  findForCurrentDispatch(operationId: string, authority: MachineDispatchAuthority): Promise<DispatchableWorkspaceMachineOperationRecord | null>;
  beginDispatch?(operationId: string, authority: MachineDispatchAuthority): Promise<DispatchableWorkspaceMachineOperationRecord | null>;
}
