import { MachineOperationObservationSchema, type MachineOperation, type ActiveCapacityOperation } from '@gaia-framework/workspace-machine-protocol';
import type { WorkspaceMachineInvocationRouter } from '../../../../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import type { WorkspaceMachineOperationDelivery } from '../../../domain/ports/providers/machines/WorkspaceMachineOperationDelivery.js';

export class RoutedMachineOperationDelivery implements WorkspaceMachineOperationDelivery {
  constructor(private readonly router: WorkspaceMachineInvocationRouter) {}

  async invoke(operation: MachineOperation | ActiveCapacityOperation, abortSignal?: AbortSignal) {
    const value = await this.router.invoke({ targetId: operation.binding.machineId, action: 'machine.operation',
      payload: { operationId: operation.id }, idempotencyKey: operation.id, timeoutMs: 90_000, replayOnReconnect: true, abortSignal });
    const result = MachineOperationObservationSchema.parse(value);
    if (result.operationId !== operation.id || result.requestDigest !== operation.requestDigest) throw new Error('Machine operation reply binding conflicts');
    return result;
  }
}
