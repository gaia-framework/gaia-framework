import { randomUUID } from 'node:crypto';
import { parseMachineChannelServerFrame, type MachineChannelConnectionFence, type MachineChannelServerFrame } from '@gaia-framework/workspace-machine-protocol';
import { copyMachineRouteAddress, type MachineRouteAddress, type MachineRoutedCurrent } from '../../../../../shared/application/services/routing/MachineRoutedConnectionAuthority.js';
import type { SocketWrapper } from '../../../../../shared/types/SocketWrapper.js';

export interface PhysicalMachineSlot {
  live(): boolean;
  send(text: string): void;
  close(): void;
  routedSocket(connection: MachineChannelConnectionFence, userId: string): SocketWrapper;
  authorized(connection: MachineChannelConnectionFence): MachineChannelServerFrame;
}
export interface MachinePreparedInitialRoute {
  readonly preparationId: string;
  readonly address: MachineRouteAddress;
}
interface Slot {
  readonly physical: PhysicalMachineSlot;
  readonly preparationId: string;
  readonly address: MachineRouteAddress;
  phase: 'prepared' | 'active' | 'closed';
}

/** Initial-only capabilities bound to one captured physical socket and exact SQL F/R. */
export class MachineHandoverSlots {
  private readonly physical = new Map<string, PhysicalMachineSlot>();
  private readonly slots = new Map<string, Slot>();
  private readonly closedRoutes = new Map<string, MachineRouteAddress>();

  accept(connectionId: string, physical: PhysicalMachineSlot): void {
    if (this.physical.has(connectionId) || this.physical.size + this.closedRoutes.size >= 1024) throw unavailable();
    this.physical.set(connectionId, physical);
  }

  physicalSocket(connectionId: string, connection: MachineChannelConnectionFence, userId: string): SocketWrapper {
    const physical = this.physical.get(connectionId);
    if (!physical?.live() || connection.connectionId !== connectionId) throw unavailable();
    return physical.routedSocket(connection, userId);
  }

  prepare(address: MachineRouteAddress): MachinePreparedInitialRoute {
    const copied = copyMachineRouteAddress(address), physical = this.physical.get(copied.connection.connectionId);
    if (!physical?.live()) throw unavailable();
    const previous = this.slots.get(copied.connection.connectionId);
    if (previous) {
      if (previous.phase === 'closed' || previous.physical !== physical || !sameRoute(previous.address, copied)) throw unavailable();
      return this.prepared(copied.connection.connectionId);
    }
    const slot: Slot = { physical, preparationId: randomUUID(), address: copied, phase: 'prepared' };
    this.slots.set(copied.connection.connectionId, slot);

    return this.prepared(copied.connection.connectionId);
  }

  prepared(connectionId: string): MachinePreparedInitialRoute {
    const slot = this.live(connectionId);
    return { preparationId: slot.preparationId, address: copyMachineRouteAddress(slot.address) };
  }

  descriptor(connectionId: string): MachinePreparedInitialRoute | undefined {
    const slot = this.slots.get(connectionId);
    return slot ? { preparationId: slot.preparationId, address: copyMachineRouteAddress(slot.address) } : undefined;
  }

  current(address: MachineRouteAddress): boolean { return this.at(address).phase === 'active'; }

  assertSolePrepared(connection: MachineChannelConnectionFence, address: MachineRouteAddress): void {
    const slot = this.at(address);
    if (slot.phase !== 'prepared' || !sameFence(slot.address.connection, connection)) throw unavailable();
  }

  activateSole(current: MachineRoutedCurrent): void {
    const slot = this.at(current.address);
    if (current.commitId !== null || current.handoverId !== null || current.dispatchState !== 'active') throw unavailable();
    if (slot.phase === 'active') return;
    const frame = slot.physical.authorized(current.address.connection);
    if (frame.kind !== 'machine.authorized' || frame.version !== 3 || !sameFence(frame.connection, current.address.connection)) throw unavailable();
    this.send(slot, frame);
    slot.phase = 'active';
  }

  dispatch(address: MachineRouteAddress, frame: MachineChannelServerFrame): void {
    const slot = this.at(address);
    if (slot.phase !== 'active' || frame.kind !== 'operation.dispatch' || !sameFence(frame.connection, address.connection)
      || frame.commitId !== null) throw unavailable();
    this.send(slot, frame);
  }

  closing(connectionId: string): void {
    const physical = this.physical.get(connectionId), slot = this.slots.get(connectionId);
    if (physical?.live()) throw unavailable();
    if (slot) this.closedRoutes.set(connectionId, copyMachineRouteAddress(slot.address));
  }

  assertClosedRoute(address: MachineRouteAddress): void {
    const closed = this.closedRoutes.get(address.connection.connectionId);
    if (!closed || !sameRoute(closed, address)) throw unavailable();
  }

  releaseClosed(connectionId: string): void { this.closedRoutes.delete(connectionId); }

  close(address: MachineRouteAddress): void {
    const slot = this.at(address);
    slot.phase = 'closed';
    slot.physical.close();
  }

  forget(connectionId: string): void {
    const slot = this.slots.get(connectionId);
    if (slot) slot.phase = 'closed';
    this.slots.delete(connectionId);
    this.physical.delete(connectionId);
  }

  private at(address: MachineRouteAddress): Slot {
    const slot = this.live(address.connection.connectionId);
    if (!sameRoute(slot.address, address)) throw unavailable();
    return slot;
  }

  private live(connectionId: string): Slot {
    const slot = this.slots.get(connectionId);
    if (!slot || slot.phase === 'closed' || !slot.physical.live()) throw unavailable();
    return slot;
  }

  private send(slot: Slot, frame: MachineChannelServerFrame): void {
    if (!slot.physical.live() || !['machine.authorized', 'operation.dispatch'].includes(frame.kind)) throw unavailable();
    const text = JSON.stringify(frame);
    parseMachineChannelServerFrame(text);
    slot.physical.send(text);
  }
}

function sameFence(one: MachineChannelConnectionFence, two: MachineChannelConnectionFence): boolean {
  return one.machineId === two.machineId && one.connectionId === two.connectionId && one.generation === two.generation;
}

function sameRoute(one: MachineRouteAddress, two: MachineRouteAddress): boolean {
  return sameFence(one.connection, two.connection) && one.ownerInstanceId === two.ownerInstanceId && one.routeRegistrationId === two.routeRegistrationId;
}

function unavailable(): Error { return new Error('Machine initial route unavailable'); }
