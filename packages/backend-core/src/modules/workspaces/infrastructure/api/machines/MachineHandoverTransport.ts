import type { MachineChannelConnectionFence } from '@gaia-framework/workspace-machine-protocol';
import type { MachineRouteAddress, MachineRoutedCurrent, MachineRoutedConnectionAuthority } from '../../../../../shared/application/services/routing/MachineRoutedConnectionAuthority.js';
import type { RoutedMachineSlots, RoutedSocketInvocationRouter } from '../../../../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import { MachineHandoverSlots, type MachinePreparedInitialRoute } from './MachineHandoverSlots.js';

/** Initial publication only. Renewal, hosted-power and transition controls are deliberately absent. */
export class MachineHandoverTransport {
  private readonly routed: RoutedMachineSlots;

  constructor(router: RoutedSocketInvocationRouter, private readonly routes: MachineRoutedConnectionAuthority,
    readonly slots: MachineHandoverSlots) {
    if (!router.machineSlots) throw new Error('Machine initial routing unavailable');
    this.routed = router.machineSlots;
    this.routed.bindMachineAuthority(routes);
  }

  async prepareSole(connection: MachineChannelConnectionFence, userId: string): Promise<MachinePreparedInitialRoute> {
    const socket = this.slots.physicalSocket(connection.connectionId, connection, userId);
    const address = await this.routed.prepareMachineSlot(connection, socket);
    try { return this.slots.prepare(address); }
    catch (error) {
      await this.routed.retireMachineSlot(address);
      throw error;
    }
  }

  /** Recheck SQL after awaited work; activation and send-gate opening share a synchronous edge. */
  async materialize(address: MachineRouteAddress): Promise<MachineRoutedCurrent> {
    const current = await this.routes.assertCurrent(address, 'dispatch');
    this.slots.activateSole(current);
    return current;
  }

  release(expected: MachineRouteAddress): Promise<void> { return this.routed.retireMachineSlot(expected); }
}
