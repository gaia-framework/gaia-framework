import type { MachineRoutedConnectionAuthority } from '../../../../../shared/application/services/routing/MachineRoutedConnectionAuthority.js';
import type { Knex } from 'knex';
import { KnexRoutedInvocationMetadataStore } from '../../../../../infrastructure/routing/KnexRoutedInvocationMetadataStore.js';
import { KnexMachineRoutedConnectionAuthority } from '../../persistence/repositories/machines/connections/KnexMachineRoutedConnectionAuthority.js';
import { KnexMachineCapacityActivationRepository } from '../../persistence/repositories/machines/capacity/KnexMachineCapacityActivationRepository.js';
import { MachineCapacityActivationService } from '../../../application/services/machines/MachineCapacityActivationService.js';
import { MachineHandoverSlots } from './MachineHandoverSlots.js';
import { MachineHandoverTransport } from './MachineHandoverTransport.js';
import type { MachineInitialGatewayRuntime } from './MachineGateway.js';
import type { RoutedSocketInvocationRouter } from '../../../../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import type { MachineAuthenticationService } from '../../../application/services/machines/MachineAuthenticationService.js';
import type { MachineConnectionService } from '../../../application/services/machines/MachineConnectionService.js';
import type { WorkspaceMachineOperationService } from '../../../application/services/machines/WorkspaceMachineOperationService.js';
import type { MachineCapacityRegistrationService } from '../../../application/services/machines/MachineCapacityRegistrationService.js';
import { MachineGateway } from './MachineGateway.js';
import { MachineInvocationBridge } from './MachineInvocationBridge.js';
import type { MachineInvocationReplies } from './MachineInvocationWaiters.js';

/** Compose the bidirectional adapter once, before mounting an optional machine listener. */
export function createMachineManagementGateway(input: { auth: MachineAuthenticationService; audience: string; connections: MachineConnectionService;
  initialNativeCapacity?: { enabled: true; database: Knex; slots: MachineHandoverSlots; routes?: MachineRoutedConnectionAuthority };
  registrations?: Pick<MachineCapacityRegistrationService, 'pendingForConnection' | 'prepareForConnection'>
    & Partial<Pick<MachineCapacityRegistrationService, 'initialDispositionForConnection' | 'completeInitialDisposition'>>;
  operations: WorkspaceMachineOperationService; router: RoutedSocketInvocationRouter; replies: MachineInvocationReplies }): {
    gateway: MachineGateway; bridge: MachineInvocationBridge;
  } {
  let initial: MachineInitialGatewayRuntime | undefined;
  let activations: MachineCapacityActivationService | undefined;
  if (input.initialNativeCapacity) {
    if (!input.router.machineSlots) throw new Error('Initial native physical routing is unavailable');
    const { database, slots } = input.initialNativeCapacity;
    const routes = input.initialNativeCapacity.routes ?? new KnexMachineRoutedConnectionAuthority(database);
    input.router.machineSlots.bindMachineMetadata(new KnexRoutedInvocationMetadataStore(database, 'workspace_machine_routed_invocations'));
    const transport = new MachineHandoverTransport(input.router, routes, slots);
    initial = { enabled: true, slots, routes, transport, ready: () => input.router.machineSlots!.readyMachineSlots() };
    const repository = new KnexMachineCapacityActivationRepository(database);
    activations = new MachineCapacityActivationService(repository, repository);
  }
  const bridge: MachineInvocationBridge = new MachineInvocationBridge(input.operations, input.router, {
    assertConnected: (machineId, connectionId) => gateway.assertConnected(machineId, connectionId),
    currentDispatchAuthority: (machineId, connectionId) => gateway.currentDispatchAuthority(machineId, connectionId),
    dispatch: (machineId, operation, authority, connectionId, deadlineAt) => gateway.dispatch(machineId, operation, authority, connectionId, deadlineAt),
    disconnect: (machineId, connectionId, code, reason) => gateway.disconnect(machineId, connectionId, code, reason),
  }, input.replies);
  const gateway: MachineGateway = new MachineGateway(input.auth, input.audience, input.connections, bridge, input.registrations, initial, activations);

  return { gateway, bridge };
}
