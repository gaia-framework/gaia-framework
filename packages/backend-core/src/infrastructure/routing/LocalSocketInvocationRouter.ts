import { consumeFreshGuiActivityClaim, guiActivityRoutingHash, isBoundGuiActivity, GUI_CONTROL_NOT_ADMITTED, isWorkspaceGuiControlBeforeSend, WorkspaceGuiControlNotAdmittedError } from '../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import { setTimeout as delay } from 'node:timers/promises';
import { MachineChannelConnectionFenceSchema, type MachineChannelConnectionFence } from '@gaia-framework/workspace-machine-protocol';
import { copyMachineRouteAddress, type MachineRouteAddress, type MachineRoutedConnectionAuthority } from '../../shared/application/services/routing/MachineRoutedConnectionAuthority.js';
import { waitForSharedPromise } from '../../shared/runtime/waitForSharedPromise.js';
import type { WorkspaceGuiDeliveryAuthorization } from '../../shared/application/services/workspaces/desktop/WorkspaceGuiDeliveryAuthorization.js';
import { assertWorkspaceGuiSocket, authorizeWorkspaceGuiDelivery, beginWorkspaceGuiActivity, copyWorkspaceGuiInvocation, workspaceGuiCommand } from '../../shared/runtime/workspaces/workspaceGuiDelivery.js';
import { assertWorkspaceExpectation, copyWorkspaceExpectation, workspaceSocketResponseScope } from '../../shared/runtime/workspaces/workspaceSocketProvenance.js';
import { createHash, randomUUID } from "node:crypto";
import { ToolInvocationCoordinator } from "../../core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js";
import {
  type WorkspaceGuiDispatchIdentity, type RoutedMachineSlots, type RoutedInvocationMetadataStore,
  RoutedSocketInvocationRequest, RoutedSocketInvocationRouter, type RoutedSocketScope,
} from '../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import { SocketWrapper } from "../../shared/types/SocketWrapper.js";
import { assertSocketAuthorized } from '../../shared/runtime/assertSocketAuthorized.js';

interface LocalSocketOwner { readonly socket: SocketWrapper }

export class LocalSocketInvocationRouter implements RoutedSocketInvocationRouter {
  private readonly sockets = new Map<string, { readonly socket: SocketWrapper }>();
  private readonly registered = new Map<string, Map<SocketWrapper, number>>();
  private readonly generations = new Map<string, number>();

  private readonly instanceId = 'local-machine-' + randomUUID();
  private authority?: MachineRoutedConnectionAuthority;
  private metadata?: RoutedInvocationMetadataStore;
  private stopped = false;
  private readonly machineSockets = new Map<string, { address: MachineRouteAddress; socket: SocketWrapper }>();
  private readonly machineInvocations = new Map<string, { hash: string; deadlineAt: number; promise: Promise<unknown> }>();

  constructor(
    private readonly coordinator: ToolInvocationCoordinator,
    private readonly responseScope: RoutedSocketScope | 'default' = 'default',
    private readonly guiDeliveryAuthorization?: WorkspaceGuiDeliveryAuthorization,
    private readonly guiMetadata?: () => RoutedInvocationMetadataStore,
  ) {}

  get machineSlots(): RoutedMachineSlots | undefined { return this.responseScope === 'workspace-machine' ? this : undefined; }

  readyMachineSlots(): Promise<void> {
    if (!this.authority || !this.metadata || this.stopped) return Promise.reject(new Error('Machine routing unavailable'));
    return Promise.resolve();
  }

  bindMachineAuthority(authority: MachineRoutedConnectionAuthority): void {
    if (this.responseScope !== 'workspace-machine' || (this.authority && this.authority !== authority)) throw new Error('Machine routing composition differs');
    this.authority = authority;
  }

  bindMachineMetadata(store: RoutedInvocationMetadataStore): void {
    if (this.responseScope !== 'workspace-machine') {
    throw new Error('Machine routing composition differs');
  }
  this.metadata = store;
  }

  async prepareMachineSlot(connection: MachineChannelConnectionFence, socket: SocketWrapper): Promise<MachineRouteAddress> {
    if (!this.authority || !this.metadata || this.stopped || socket.connectionId !== connection.connectionId || this.machineSockets.size >= 1024) throw new Error('Machine routing unavailable');
    const address = copyMachineRouteAddress({ connection: MachineChannelConnectionFenceSchema.parse(connection), ownerInstanceId: this.instanceId, routeRegistrationId: randomUUID() });
    this.machineSockets.set(this.machineKey(address), { address, socket });
    return copyMachineRouteAddress(address);
  }

  async retireMachineSlot(expected: MachineRouteAddress): Promise<void> {
    const address = copyMachineRouteAddress(expected), slot = this.machineSockets.get(this.machineKey(address));
    if (slot && sameRoute(slot.address, address)) this.machineSockets.delete(this.machineKey(address));
  }
  async register(targetId: string, socket: SocketWrapper): Promise<number> {
    // Bot replicas may overlap; device and runner replacements remain exclusive.
    const candidates = this.responseScope === 'bot-delivery'
      ? this.registered.get(targetId) ?? new Map<SocketWrapper, number>()
      : undefined;
    const existingGeneration = candidates?.get(socket);

    if (existingGeneration !== undefined) return existingGeneration;

    const generation = (this.generations.get(targetId) ?? 0) + 1;

    this.generations.set(targetId, generation);

    if (candidates) {
      candidates.set(socket, generation);
      this.registered.set(targetId, candidates);
    }

    this.sockets.set(targetId, { socket });

    return generation;
  }

  async unregister(targetId: string, socket?: SocketWrapper): Promise<boolean> {
    const currentSocket = this.sockets.get(targetId)?.socket;

    if (!currentSocket) return false;

    if (socket) this.registered.get(targetId)?.delete(socket);

    if (socket && currentSocket !== socket) return false;

    this.sockets.delete(targetId);

    if (socket) {
      const candidates = this.registered.get(targetId);
      const fallback = candidates && [...candidates.keys()].at(-1);

      if (fallback) {
        this.sockets.set(targetId, { socket: fallback });

        return true;
      }
    }

    this.registered.delete(targetId);

    return true;
  }

  async hasCurrentPrivateGuiConnection(targetId: string, connectionId: string): Promise<boolean> {
    const socket = this.sockets.get(targetId)?.socket;
    return this.responseScope === 'workspace-runner' && socket?.workspacePrivateGui === true && Boolean(connectionId)
      && socket.connectionId === connectionId;
  }

  async isConnected(targetId: string): Promise<boolean> {
    if (this.authority) {
      const current = await this.authority.resolve(targetId);
      if (current.kind === 'current-v3') return current.dispatchState === 'active' && current.handoverId === null
        && current.commitId === null && this.machineSockets.has(this.machineKey(current.address));
      if (current.kind === 'unavailable') return false;
    }
    return this.sockets.has(targetId);
  }

  async invoke<T = unknown>(
    request: RoutedSocketInvocationRequest,
  ): Promise<T> {
    const deadlineAt = Date.now() + request.timeoutMs;
    request.abortSignal?.throwIfAborted();
    if (this.authority) {
      const current = await this.authority.resolve(request.targetId);
      request.abortSignal?.throwIfAborted();
      if (Date.now() >= deadlineAt) throw new Error('invocation_deadline_exceeded');
      if (current.kind === 'unavailable') throw new Error('Machine routing unavailable');
      if (current.kind === 'current-v3') {
        if (current.dispatchState !== 'active' || current.handoverId !== null || current.commitId !== null) throw new Error('Machine initial routing unavailable');
        return this.invokeMachine<T>(request, current.address.connection.generation, deadlineAt);
      }
    }
    request = copyWorkspaceGuiInvocation({ ...request, workspaceExpectation: copyWorkspaceExpectation(request.workspaceExpectation) }, this.responseScope);
    const command = workspaceGuiCommand(request);
    request.abortSignal?.throwIfAborted();
    const owner = this.sockets.get(request.targetId);

    if (!owner) {
      throw new Error(`No socket owner is connected for target: ${request.targetId}`);
    }

    const socket = owner.socket;
    const invocationId = request.idempotencyKey ?? randomUUID();
    assertWorkspaceGuiSocket(request, socket);
    assertWorkspaceExpectation(this.responseScope, request.targetId, request.workspaceExpectation, socket);
    await assertSocketAuthorized(socket, deadlineAt, request.abortSignal);
    request.abortSignal?.throwIfAborted();
    if (request.workspaceGuiDelivery) {
      await authorizeWorkspaceGuiDelivery(request, this.guiDeliveryAuthorization, deadlineAt,
        socket.workspacePrivateGui === true ? 'private' : 'legacy');
    }
    request.abortSignal?.throwIfAborted();
    const guiExec = this.responseScope === 'workspace-runner' && isBoundGuiActivity(request) && this.guiMetadata
      ? await this.prepareGuiActivity(request, socket, invocationId, deadlineAt) : undefined;
    const settleActivity = guiExec ? await this.beginGuiActivity(request, socket, invocationId, guiExec)
      : await beginWorkspaceGuiActivity(request, socket, invocationId, this.guiDeliveryAuthorization);
    this.assertOwnerCurrent(request.targetId, owner);
    assertWorkspaceGuiSocket(request, socket);
    let remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) throw new Error('invocation_deadline_exceeded');
    assertWorkspaceExpectation(this.responseScope, request.targetId, request.workspaceExpectation, socket);
    if (guiExec) {
      if (!await guiExec.store.enterGuiActivityDispatch?.(guiExec.identity)) throw new Error('outcome_unknown');
      await assertSocketAuthorized(socket, deadlineAt, request.abortSignal);
      this.assertOwnerCurrent(request.targetId, owner); request.abortSignal?.throwIfAborted();
      assertWorkspaceExpectation(this.responseScope, request.targetId, request.workspaceExpectation, socket);
      remainingMs = deadlineAt - Date.now();
      if (remainingMs <= 0) throw new Error('invocation_deadline_exceeded');
    }
    const { failedSend, responseSignal } = createInvocationResponseCancellation(request);
    const response = this.coordinator.waitFor<T>(
      invocationId,
      remainingMs,
      workspaceSocketResponseScope(this.responseScope, socket),
      responseSignal,
    );
    try {
      socket.send(JSON.stringify({ id: invocationId, action: command.action, payload: command.payload }));
    } catch (error) {
      void response.catch(() => undefined);
      failedSend?.abort(error);
      throw error;
    }
    const result = await response;
    if (request.workspaceExpectation || settleActivity) {
      await assertSocketAuthorized(socket, deadlineAt, request.abortSignal);
      this.assertOwnerCurrent(request.targetId, owner);
      assertWorkspaceExpectation(this.responseScope, request.targetId, request.workspaceExpectation, socket);
    }
    if (settleActivity) await settleActivity();
    return result;
  }

  private async prepareGuiActivity(request: RoutedSocketInvocationRequest, socket: SocketWrapper, invocationId: string,
    deadlineAt: number): Promise<{ store: RoutedInvocationMetadataStore; identity: WorkspaceGuiDispatchIdentity } | undefined> {
    if (this.responseScope !== 'workspace-runner' || !isBoundGuiActivity(request)) return;
    const store = this.guiMetadata?.();
    if (!store) return;
    const identity: WorkspaceGuiDispatchIdentity = { invocationId, targetId: request.targetId, action: request.action, requestHash: guiActivityRoutingHash(request) };
    const fresh = consumeFreshGuiActivityClaim(request);
    const row = await store.begin({ ...identity, idempotencyKey: invocationId,
      ownerGeneration: this.generations.get(request.targetId) ?? 0, deadlineAt: new Date(deadlineAt), ...(fresh ? { freshGuiActivity: true as const } : {}) });
    if (row.requestHash !== identity.requestHash) throw new Error('outcome_unknown');
    if (!row.created) {
      if (row.status === 'failed' && row.sanitizedErrorCode === GUI_CONTROL_NOT_ADMITTED) throw new WorkspaceGuiControlNotAdmittedError();
      throw new Error('outcome_unknown');
    }

    return { store, identity };
  }

  private async beginGuiActivity(request: RoutedSocketInvocationRequest, socket: SocketWrapper, invocationId: string,
    admission: { store: RoutedInvocationMetadataStore; identity: WorkspaceGuiDispatchIdentity } | undefined): Promise<(() => Promise<void>) | undefined> {
    try { return await beginWorkspaceGuiActivity(request, socket, invocationId, this.guiDeliveryAuthorization); }
    catch (error) {
      if (isWorkspaceGuiControlBeforeSend(error) && admission
        && await admission.store.refuseOriginalGuiActivity?.(admission.identity)) throw new WorkspaceGuiControlNotAdmittedError();
      throw error;
    }
  }

  private assertOwnerCurrent(targetId: string, owner: LocalSocketOwner): void {
    if (this.sockets.get(targetId) !== owner) throw new Error('socket_owner_stale');
  }

  async close(request: {
    targetId: string;
    code?: number;
    reason?: string;
    timeoutMs: number;
  }): Promise<void> {
    if (this.authority) {
      const current = await this.authority.resolve(request.targetId);
      if (current.kind === 'unavailable') return;
      if (current.kind === 'current-v3') {
        await this.authority.assertCurrent(current.address, 'close');
        const slot = this.machineSockets.get(this.machineKey(current.address));
        if (slot && sameRoute(slot.address, current.address)) {
          this.machineSockets.delete(this.machineKey(current.address)); slot.socket.close(request.code, request.reason);
        }
        return;
      }
    }
    const socket = this.sockets.get(request.targetId)?.socket;

    if (!socket) return;

    const candidates = this.registered.get(request.targetId);

    this.sockets.delete(request.targetId);
    this.registered.delete(request.targetId);

    for (const candidate of candidates?.keys() ?? [socket]) {
      candidate.close(request.code, request.reason);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.machineSockets.clear();
    this.sockets.clear();
    this.registered.clear();
    this.generations.clear();
    await Promise.allSettled([...this.machineInvocations.values()].map(item => item.promise));
    this.machineInvocations.clear();
  }

  private async invokeMachine<T>(request: RoutedSocketInvocationRequest, generation: number, callerDeadlineAt: number): Promise<T> {
    if (!this.metadata || !request.idempotencyKey || !request.replayOnReconnect || request.action !== 'machine.operation') throw new Error('Journal-backed machine delivery required');
    const id = request.idempotencyKey, hash = createHash('sha256').update(JSON.stringify({
      targetId: request.targetId, action: request.action, payload: request.payload ?? null })).digest('hex');
    const existing = this.machineInvocations.get(id);
    if (existing) {
      if (existing.hash !== hash) throw new Error('Machine invocation identity differs');
      return waitForSharedPromise(existing.promise as Promise<T>, request.abortSignal);
    }
    if (this.machineInvocations.size >= 1024) throw new Error('Machine delivery capacity unavailable');
    const begun = await this.metadata.begin({ invocationId: id, targetId: request.targetId, action: request.action,
      idempotencyKey: id, requestHash: hash, ownerGeneration: generation, deadlineAt: new Date(callerDeadlineAt) });
    if (begun.requestHash !== hash || !['pending', 'dispatched'].includes(begun.status)) throw new Error('Machine invocation outcome is sealed');
    const deadlineAt = begun.deadlineAt.getTime();
    if (deadlineAt <= Date.now()) throw new Error('outcome_unknown');
    // A concurrent begin may finish while this one waits on SQL; share the already-owned delivery.
    const concurrent = this.machineInvocations.get(id);
    if (concurrent) {
      if (concurrent.hash !== hash) throw new Error('Machine invocation identity differs');
      return waitForSharedPromise(concurrent.promise as Promise<T>, request.abortSignal);
    }
    const work = this.deliverMachine<T>(request, id, deadlineAt);
    void work.catch(() => undefined);
    this.machineInvocations.set(id, { hash, deadlineAt, promise: work });
    const retire = setTimeout(() => { if (this.machineInvocations.get(id)?.promise === work) this.machineInvocations.delete(id); }, Math.max(1, deadlineAt - Date.now()));
    retire.unref();

    return waitForSharedPromise(work, request.abortSignal);
  }

  private async deliverMachine<T>(request: RoutedSocketInvocationRequest, id: string, deadlineAt: number): Promise<T> {
    const expiry = AbortSignal.timeout(Math.max(1, deadlineAt - Date.now()));
    const deadline = request.abortSignal ? AbortSignal.any([expiry, request.abortSignal]) : expiry;
    try {
      await this.metadata!.update({ invocationId: id, status: 'dispatched' });
      while (!this.stopped && Date.now() < deadlineAt) {
        deadline.throwIfAborted();
        const current = await this.authority!.resolve(request.targetId);
        deadline.throwIfAborted();
        if (Date.now() >= deadlineAt) throw new Error('outcome_unknown');
        if (current.kind !== 'current-v3') throw new Error('outcome_unknown');
        if (current.dispatchState !== 'active' || current.handoverId !== null || current.commitId !== null) throw new Error('outcome_unknown');
        const slot = this.machineSockets.get(this.machineKey(current.address));
        if (!slot || !sameRoute(slot.address, current.address)) throw new Error('outcome_unknown');
        const accepted = await this.machineAttempt<T>(request, id, deadlineAt, current.address, slot.socket, deadline);
        if (!accepted) continue;
        await this.metadata!.update({ invocationId: id, status: 'succeeded', completedAt: new Date(),
          resultHash: createHash('sha256').update(JSON.stringify(accepted.result)).digest('hex') });
        return accepted.result;
      }
      throw new Error('outcome_unknown');
    } catch (error) {
      await this.metadata!.update({ invocationId: id, status: 'outcome_unknown', sanitizedErrorCode: 'outcome_unknown', completedAt: new Date() });
      throw error;
    }
  }

  private async machineAttempt<T>(request: RoutedSocketInvocationRequest, id: string, deadlineAt: number,
    address: MachineRouteAddress, socket: SocketWrapper, deadline: AbortSignal): Promise<{ result: T } | null> {
    await assertSocketAuthorized(socket, deadlineAt, deadline);
    await this.authority!.assertCurrent(address, 'dispatch');
    if (this.machineSockets.get(this.machineKey(address))?.socket !== socket || Date.now() >= deadlineAt) throw new Error('outcome_unknown');
    const changed = new AbortController(), signal = AbortSignal.any([deadline, changed.signal]);
    const response = this.coordinator.waitFor<T>(id, Math.max(1, deadlineAt - Date.now()), 'workspace-machine:' + address.connection.connectionId, signal);
    const monitor = this.watchMachineRoute(address, deadlineAt, signal);
    void monitor.catch(() => undefined);
    void response.catch(() => undefined);
    try {
      socket.send(JSON.stringify({ id, action: request.action, payload: request.payload, deadlineAt }));
      const outcome = await Promise.race([response.then(result => ({ result })), monitor.then(() => null)]);
      if (!outcome) return null;
      try { await this.authority!.assertCurrent(address, 'dispatch'); } catch { return null; }
      return outcome;
    } finally { changed.abort(); await monitor.catch(() => undefined); }
  }

  private async watchMachineRoute(address: MachineRouteAddress, deadlineAt: number, signal: AbortSignal): Promise<void> {
    while (!this.stopped && Date.now() < deadlineAt) {
      await delay(Math.min(25, Math.max(1, deadlineAt - Date.now())), undefined, { signal });
      const current = await this.authority!.resolve(address.connection.machineId);
      if (current.kind !== 'current-v3' || current.dispatchState !== 'active' || !sameRoute(current.address, address)) return;
    }
  }

  private machineKey(address: MachineRouteAddress): string { return address.connection.connectionId + ':' + address.routeRegistrationId; }
}

function sameRoute(one: MachineRouteAddress, two: MachineRouteAddress) {
  return one.connection.machineId === two.connection.machineId && one.connection.connectionId === two.connection.connectionId
    && one.connection.generation === two.connection.generation && one.ownerInstanceId === two.ownerInstanceId && one.routeRegistrationId === two.routeRegistrationId;
}



function createInvocationResponseCancellation(request: RoutedSocketInvocationRequest) {
  const failedSend = request.workspaceExpectation ? new AbortController() : undefined;
  const responseSignal = failedSend ? AbortSignal.any([failedSend.signal, ...(request.abortSignal ? [request.abortSignal] : [])]) : request.abortSignal;
  return { failedSend, responseSignal };
}
