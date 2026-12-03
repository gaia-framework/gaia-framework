import { IdentitySchema, type MachineOperation, type ActiveCapacityOperation, type ActiveCapacityObservation, type WorkspaceConnectionAuthority } from '@gaia-framework/workspace-machine-protocol';
import type { RoutedSocketInvocationRouter } from '../../../../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import type { SocketWrapper } from '../../../../../shared/types/SocketWrapper.js';
import type { ExecutionMachineIdentity } from '../../../domain/models/machines/ExecutionMachineIdentity.js';
import type { MachineDispatchAuthority, MachineConnectionFence } from '../../../domain/models/machines/MachineConnection.js';
import type { MachineOperationObservation } from '../../../domain/models/machines/WorkspaceMachineOperation.js';
import type { WorkspaceMachineOperationService } from '../../../application/services/machines/WorkspaceMachineOperationService.js';
import type { MachineGatewayObserver } from './MachineGateway.js';
import { MachineInvocationWaiters, type MachineInvocationReplies } from './MachineInvocationWaiters.js';

export interface MachineManagementTransport {
  assertConnected(machineId: string, connectionId: string): Promise<ExecutionMachineIdentity>;
  currentDispatchAuthority(machineId: string, connectionId: string): Promise<MachineDispatchAuthority>;
  dispatch(machineId: string, operation: MachineOperation | ActiveCapacityOperation, authority?: WorkspaceConnectionAuthority, connectionId?: string, deadlineAt?: number): Promise<void>;
  disconnect(machineId: string, connectionId: string, code?: number, reason?: string): void;
}

/** Bridges existing local/Redis routing to one authenticated socket; only persisted IDs enter that routing. */
export class MachineInvocationBridge implements MachineGatewayObserver {
  private readonly sockets = new Map<string, SocketWrapper>();
  private readonly registrations = new Map<string, Promise<void>>();
  private readonly waiting: MachineInvocationWaiters;

  constructor(private readonly operations: WorkspaceMachineOperationService, private readonly router: RoutedSocketInvocationRouter,
    private readonly transport: MachineManagementTransport, replies: MachineInvocationReplies) { this.waiting = new MachineInvocationWaiters(replies); }

  async connected(machine: ExecutionMachineIdentity, connectionId: string): Promise<void> {
    const previous = this.registrations.get(machine.id) ?? Promise.resolve();
    const registration = previous.catch(() => { }).then(() => this.register(machine, connectionId));
    this.registrations.set(machine.id, registration);
    try { await registration; }
    finally { if (this.registrations.get(machine.id) === registration) this.registrations.delete(machine.id); }
  }

  private async register(machine: ExecutionMachineIdentity, connectionId: string): Promise<void> {
    await this.transport.assertConnected(machine.id, connectionId);
    const socket: SocketWrapper = {
      connectionId, userId: machine.userId, route: '/workspace-machines/connect',
      assertAuthorized: async () => { await this.transport.assertConnected(machine.id, connectionId); },
      send: message => {
        void this.dispatch(machine, connectionId, message).catch(() => this.deliveryFailed(machine.id, connectionId, message));
      },
      on: () => { },
      close: (code, reason) => this.transport.disconnect(machine.id, connectionId, code, reason),
    };
    await this.router.register(machine.id, socket);
    try { await this.transport.assertConnected(machine.id, connectionId); }
    catch (error) {
      await this.router.unregister(machine.id, socket);
      throw error;
    }
    this.sockets.set(machine.id, socket);
    // A renewal can lose an observation after the agent persisted its result. Dispatch
    // the same accepted ID through the normal SQL/connection checks; never invent a new action.
    for (const pending of this.waiting.pendingLegacy(machine.id)) {
      socket.send(JSON.stringify({ id: pending.invocationId, action: 'machine.operation', payload: { operationId: pending.operationId } }));
    }
  }

  async disconnected(machine: ExecutionMachineIdentity, connectionId: string): Promise<void> {
    const socket = this.sockets.get(machine.id);
    if (socket?.connectionId !== connectionId) return;
    await this.router.unregister(machine.id, socket);
    if (this.sockets.get(machine.id) === socket) this.sockets.delete(machine.id);
  }

  async observation(machine: ExecutionMachineIdentity, observation: MachineOperationObservation, connection: MachineConnectionFence): Promise<void> {
    const confirmed = await this.operations.observe(machine, observation, connection);
    try {
      const current = await this.transport.currentDispatchAuthority(machine.id, connection.connectionId);
      if (current.connection.generation !== connection.generation) return;
    } catch { return; } // The original receipt remains durable; a new current fence recovers that same ID.
    this.waiting.resolve(machine.id, confirmed, connection.connectionId);
  }

  async activeObservation(machine: ExecutionMachineIdentity, observation: ActiveCapacityObservation, connection: MachineConnectionFence): Promise<void> {
    const confirmed = await this.operations.observeActive(machine, observation, connection);
    try {
      const current = await this.transport.currentDispatchAuthority(machine.id, connection.connectionId);
      if (current.connection.generation !== connection.generation) return;
    } catch { return; }
    this.waiting.resolve(machine.id, confirmed, connection.connectionId);
  }

  stop(): void { this.waiting.stop(); }

  /** Exact prepared physical socket wrapper; it does not register or publish a legacy owner. */
  routedSocket(machineId: string, connectionId: string, userId: string): SocketWrapper {
    return {
      connectionId, userId, route: '/workspace-machines/connect',
      assertAuthorized: async () => { await this.transport.assertConnected(machineId, connectionId); },
      send: message => {
        void this.dispatch({ id: machineId }, connectionId, message, true)
          .catch(() => this.deliveryFailed(machineId, connectionId, message, true));
      },
      on: () => { }, close: (code, reason) => this.transport.disconnect(machineId, connectionId, code, reason)
    };
  }

  private async dispatch(machine: Pick<ExecutionMachineIdentity, 'id'>, connectionId: string, message: string, staged = false): Promise<void> {
    const { operationId, invocationId, deadlineAt } = parseInvocation(message, staged);
    const dispatchAuthority = await this.transport.currentDispatchAuthority(machine.id, connectionId);
    if (dispatchAuthority.machine.id !== machine.id || dispatchAuthority.connection.machineId !== machine.id
      || dispatchAuthority.connection.connectionId !== connectionId) throw new Error('Machine dispatch connection differs');
    const command = await this.operations.forCurrentDispatch(operationId, dispatchAuthority);
    // Credentials and connection owner may change while the database is read.
    await this.transport.assertConnected(machine.id, connectionId);
    if (deadlineAt !== undefined && deadlineAt <= Date.now()) throw new Error('outcome_unknown');
    this.waiting.add(invocationId, command.operation, staged ? connectionId : undefined);
    if ('persistedObservation' in command && command.persistedObservation) {
      this.waiting.resolve(machine.id, command.persistedObservation, staged ? connectionId : undefined);
      return;
    }
    await this.transport.dispatch(machine.id, command.operation, command.authority, connectionId, deadlineAt);
  }

  private async deliveryFailed(machineId: string, connectionId: string, message: string, staged = false): Promise<void> {
    // A superseded owner must not reject a replacement connection's delivery with the same ID.
    try { await this.transport.assertConnected(machineId, connectionId); } catch { return; }
    const id = invocationId(message);
    if (id) this.waiting.reject(id, staged ? connectionId : undefined);
  }
}

function parseInvocation(message: string, staged = false): { invocationId: string; operationId: string; deadlineAt?: number } {
  if (Buffer.byteLength(message) > 1024) throw new Error('Invalid machine invocation');
  const item: unknown = JSON.parse(message);
  if (!item || typeof item !== 'object') throw new Error('Invalid machine invocation');
  const value = item as Record<string, unknown>;
  if (value.action !== 'machine.operation' || !value.payload || typeof value.payload !== 'object') throw new Error('Unsupported machine invocation');
  const payload = value.payload as Record<string, unknown>;
  const id = IdentitySchema.parse(value.id);
  const operationId = IdentitySchema.parse(payload.operationId);
  if (Object.keys(payload).length !== 1
    || Object.keys(value).some(key => !(staged ? ['id', 'action', 'payload', 'deadlineAt'] : ['id', 'action', 'payload']).includes(key))) throw new Error('Invalid machine operation reference');
  if (staged && (!Number.isSafeInteger(value.deadlineAt) || Number(value.deadlineAt) <= Date.now())) throw new Error('outcome_unknown');

  return { invocationId: id, operationId, ...(staged ? { deadlineAt: Number(value.deadlineAt) } : {}) };
}

function invocationId(message: string): string | undefined {
  try {
    if (Buffer.byteLength(message) > 1024) return undefined;
    return IdentitySchema.parse((JSON.parse(message) as { id?: unknown }).id);
  } catch { return undefined; }
}
