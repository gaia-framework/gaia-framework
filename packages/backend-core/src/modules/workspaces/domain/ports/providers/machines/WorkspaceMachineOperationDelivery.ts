import type { MachineOperation, ActiveCapacityOperation } from '@gaia-framework/workspace-machine-protocol';
import type { MachineOperationObservation } from '../../../models/machines/WorkspaceMachineOperation.js';

/** Delivers only persisted operation IDs; private Run authority stays at the authenticated socket owner. */
export interface WorkspaceMachineOperationDelivery {
  invoke(operation: MachineOperation | ActiveCapacityOperation, signal?: AbortSignal): Promise<MachineOperationObservation>;
}
