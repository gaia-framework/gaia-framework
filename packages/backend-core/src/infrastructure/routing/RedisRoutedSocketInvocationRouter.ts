import { socketResponseCancellation } from './socketResponseCancellation.js';
import { consumeFreshGuiActivityClaim, guiActivityRoutingHash, isBoundGuiActivity, GUI_CONTROL_NOT_ADMITTED, isWorkspaceGuiControlBeforeSend, WorkspaceGuiControlNotAdmittedError } from '../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import type { WorkspaceGuiDeliveryAuthorization } from '../../shared/application/services/workspaces/desktop/WorkspaceGuiDeliveryAuthorization.js';
import { assertWorkspaceGuiSocket, authorizeWorkspaceGuiDelivery, beginWorkspaceGuiActivity, copyWorkspaceGuiInvocation, workspaceGuiCommand, WORKSPACE_GUI_DELIVERY_ACTION } from '../../shared/runtime/workspaces/workspaceGuiDelivery.js';
import { assertWorkspaceExpectation, assertWorkspaceExpectationValue, assertWorkspaceSource, copyWorkspaceExpectation,
  workspaceSocketResponseScope, workspaceSocketSource, type WorkspaceSocketSource } from '../../shared/runtime/workspaces/workspaceSocketProvenance.js';
import { workspaceCommandHash } from '../../shared/utils/workspaceCommandIdentity.js';
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from 'node:timers/promises';
import { ConfigService } from "@gaia-framework/config";
import { ToolInvocationCoordinator } from "../../core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js";
import { LoggerService } from "../../core/domain/ports/services/LoggerService.js";
import {
  RoutedInvocationBeginResult, RoutedInvocationMetadataStore, RoutedInvocationStatus,
  RoutedSocketCloseRequest, RoutedSocketInvocationRequest, RoutedSocketInvocationRouter,
  type RoutedSocketScope, type RoutedWorkspaceExpectation, type RoutedMachineSlots,
} from '../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import {
  RedisClientManager,
  RedisConnection,
} from "../../shared/cache/redis/RedisClientManager.js";
import { SocketWrapper } from "../../shared/types/SocketWrapper.js";
import { SocketAuthorizationError } from '../../shared/types/SocketAuthorizationError.js';
import { assertSocketAuthorized } from '../../shared/runtime/assertSocketAuthorized.js';
import { waitForSharedPromise } from '../../shared/runtime/waitForSharedPromise.js';
import { GaiaRuntimeProfile } from "../runtime/GaiaRuntimeProfile.js";
import type { MetricsService } from "../../core/domain/ports/metrics/MetricsService.js";

import { MachineChannelConnectionFenceSchema, type MachineChannelConnectionFence } from '@gaia-framework/workspace-machine-protocol';
import { copyMachineRouteAddress, type MachineRouteAddress, type MachineRoutedConnectionAuthority } from '../../shared/application/services/routing/MachineRoutedConnectionAuthority.js';

interface RedisOwnerRecord {
  readonly instanceId: string;
  readonly generation: number;
  readonly guiActivityAdmission?: 1;
  readonly privateGuiConnectionId?: string;
  readonly machineAddress?: MachineRouteAddress;
  readonly dispatchState?: 'active' | 'quiescing';
}

interface RoutedInvocationReply {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly errorCode?: string;
  /** Constructed from the authenticated accepting socket, never runner payload. */
  readonly workspaceSource?: WorkspaceSocketSource;
  readonly machineSource?: MachineRouteAddress;
}

interface LocalInvocationDelivery<T> { readonly result: T; readonly workspaceSource?: WorkspaceSocketSource; readonly machineSource?: MachineRouteAddress }

type StreamFields = Readonly<Record<string, string>>;
type RoutedWheel = { readonly wheelId: string; readonly requestHash: string };
interface PendingWheel {
  readonly original: StreamFields;
  readonly requestHash: string;
  readonly completion: Promise<void>;
  reading: boolean;
}

// A scheduling hint only. Normal delivery still validates the socket, generation, session and control epoch.
function humanWheelHash(fields: StreamFields): string | undefined {
  if (fields.action !== WORKSPACE_GUI_DELIVERY_ACTION || fields.replayOnReconnect !== 'true'
    || !fields.workspaceGuiDelivery || !fields.workspaceExpectation || !fields.requesterInstanceId
    || !Number.isSafeInteger(Number(fields.ownerGeneration)) || Number(fields.ownerGeneration) < 1) return;
  try {
    const gui = JSON.parse(fields.workspaceGuiDelivery);
    if (gui?.action !== 'gui_scroll' || gui.actor?.kind !== 'human') return;
    const request = copyWorkspaceGuiInvocation({ targetId: fields.targetId, action: fields.action,
      payload: JSON.parse(fields.payload), idempotencyKey: fields.invocationId, timeoutMs: Number(fields.timeoutMs),
      workspaceGuiDelivery: gui, workspaceExpectation: copyWorkspaceExpectation(JSON.parse(fields.workspaceExpectation)) },
    'workspace-runner');
    return workspaceCommandHash('gui_scroll', request.workspaceGuiDelivery!.payload);
  } catch { return; } // Invalid originals follow the normal serial refusal path.
}

function isWheelReceiptRead(wheel: PendingWheel, read: StreamFields): boolean {
  const { original } = wheel;
  if (wheel.reading || read.action !== 'command_status' || read.replayOnReconnect !== 'false'
    || read.targetId !== original.targetId || read.ownerGeneration !== original.ownerGeneration
    || read.workspaceExpectation !== original.workspaceExpectation || read.requesterInstanceId !== original.requesterInstanceId
    || !read.invocationId || read.invocationId === original.invocationId || read.workspaceGuiDelivery !== undefined) return false;
  try {
    const status = JSON.parse(read.payload);
    return status?.commandId === original.invocationId && status.requestHash === wheel.requestHash
      && status.waitForGuiReceipt === true && Object.keys(status).length === 3;
  } catch { return false; }
}

const ROUTED_SOCKET_CLOSE_ACTION = "__gaia_socket_close";

const APPEND_MACHINE_REQUEST = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local remaining = tonumber(ARGV[1]) - now
if remaining <= 0 then return -1 end
if redis.call('XLEN', KEYS[1]) >= 1000 then return 0 end
redis.call('XADD', KEYS[1], '*', unpack(ARGV, 3))
local ttl = math.max(remaining, tonumber(ARGV[2]))
if redis.call('PTTL', KEYS[1]) < ttl then redis.call('PEXPIRE', KEYS[1], ttl) end
return 1`;

export class RedisRoutedSocketInvocationRouter
implements RoutedSocketInvocationRouter {
  private readonly sockets = new Map<string, SocketWrapper>();
  private readonly owners = new Map<string, RedisOwnerRecord>();
  private heartbeatTimer?: NodeJS.Timeout;
  private pumpPromise?: Promise<void>;
  private requestReader?: RedisConnection;
  private replyReader?: RedisConnection;
  private replyPumpPromise?: Promise<void>;
  private readonly replyWaiters = new Map<string, Set<{
    resolve: (reply: RoutedInvocationReply) => void;
    reject: (error: Error) => void;
  }>>();
  private stopped = false;
  private machineAuthority?: MachineRoutedConnectionAuthority;
  private readonly machineSockets = new Map<string, { address: MachineRouteAddress; socket: SocketWrapper }>();
  private readonly machineInvocations = new Map<string, { targetId: string; readers: number; native?: boolean }>();
  private readonly concurrentDeliveries = new Set<Promise<void>>();
  private readonly deviceTails = new Map<string, Promise<void>>();
  private readonly pendingJournalReads = new Set<string>();
  private readonly physicalInvocations = new Map<string, { command: string; stored: Promise<boolean> }>();
  private resumeRequestPump?: () => void;

  private readonly ownershipTtlMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly streamRetentionMs: number;

  constructor(
    private readonly scope: RoutedSocketScope,
    private readonly coordinator: ToolInvocationCoordinator,
    private readonly redisClientManager: RedisClientManager,
    private readonly runtimeProfile: GaiaRuntimeProfile,
    private readonly configService: ConfigService,
    private readonly loggerService: LoggerService,
    private metadataStore?: RoutedInvocationMetadataStore,
    private readonly metricsService?: MetricsService,
    private readonly guiDeliveryAuthorization?: WorkspaceGuiDeliveryAuthorization,
  ) {
    this.ownershipTtlMs = configService.getNumber(
      "runtime.routing.ownershipTtlMs",
    );
    this.heartbeatIntervalMs = configService.getNumber(
      "runtime.routing.heartbeatIntervalMs",
    );
    this.streamRetentionMs = configService.getNumber(
      "runtime.routing.streamRetentionMs",
    );
  }

  get machineSlots(): RoutedMachineSlots | undefined { return this.scope === 'workspace-machine' ? this : undefined; }

  async readyMachineSlots(): Promise<void> {
    if (!this.machineAuthority || !this.metadataStore || this.stopped) throw new Error('Machine routing unavailable');
    await this.getRequestReader();
    if (this.stopped) throw new Error('Machine routing unavailable');
    this.ensureRequestPump();
  }

  bindMachineAuthority(authority: MachineRoutedConnectionAuthority): void {
    if (this.scope !== 'workspace-machine' || (this.machineAuthority && this.machineAuthority !== authority)) throw new Error('Machine routing composition differs');
    this.machineAuthority = authority;
  }

  bindMachineMetadata(store: RoutedInvocationMetadataStore): void {
    if (this.scope !== 'workspace-machine') throw new Error('Machine routing composition differs');
    this.metadataStore = store;
  }

  async prepareMachineSlot(connection: MachineChannelConnectionFence, socket: SocketWrapper): Promise<MachineRouteAddress> {
    if (!this.machineAuthority || !this.metadataStore || this.stopped || socket.connectionId !== connection.connectionId
      || this.machineSockets.size >= 1024) throw new Error('Machine routing unavailable');
    const fence = MachineChannelConnectionFenceSchema.parse(connection);
    await this.getRequestReader(); // Actual connected reader before publishing any SQL head.
    if (this.stopped) throw new Error('Machine routing unavailable');
    this.ensureRequestPump();
    const address = copyMachineRouteAddress({ connection: fence, ownerInstanceId: this.runtimeProfile.instanceId, routeRegistrationId: randomUUID() });
    this.machineSockets.set(this.machineKey(address), { address, socket });

    return copyMachineRouteAddress(address);
  }

  async retireMachineSlot(expected: MachineRouteAddress): Promise<void> {
    const address = copyMachineRouteAddress(expected), key = this.machineKey(address), slot = this.machineSockets.get(key);
    if (slot && this.sameMachineAddress(slot.address, address)) this.machineSockets.delete(key);
  }

  private machineKey(address: MachineRouteAddress): string { return address.connection.connectionId + ':' + address.routeRegistrationId; }

  private sameMachineAddress(one: MachineRouteAddress | undefined, two: MachineRouteAddress | undefined): boolean {
    if (!one || !two) return false;
    return one.connection.machineId === two.connection.machineId && one.connection.connectionId === two.connection.connectionId
      && one.connection.generation === two.connection.generation && one.ownerInstanceId === two.ownerInstanceId
      && one.routeRegistrationId === two.routeRegistrationId;
  }

  async register(targetId: string, socket: SocketWrapper): Promise<number> {
    const generation = Number(await this.sendCommand([
      "INCR",
      this.generationKey(targetId),
    ]));
    const owner = {
      instanceId: this.runtimeProfile.instanceId,
      generation,
      ...(this.scope === 'workspace-runner' && socket.workspacePrivateGui && socket.connectionId
        ? { privateGuiConnectionId: socket.connectionId } : {}),
      ...(this.scope === 'workspace-runner' && this.metadataStore?.enterGuiActivityDispatch && this.metadataStore.refuseOriginalGuiActivity
        ? { guiActivityAdmission: 1 as const } : {}),
    };

    await this.sendCommand([
      "SET",
      this.ownerKey(targetId),
      JSON.stringify(owner),
      "PX",
      String(this.ownershipTtlMs),
    ]);
    this.sockets.set(targetId, socket);
    this.owners.set(targetId, owner);
    this.ensureHeartbeat();
    this.ensureRequestPump();
    return generation;
  }

  async unregister(targetId: string, socket?: SocketWrapper): Promise<boolean> {
    const currentSocket = this.sockets.get(targetId);
    if (!currentSocket || (socket && currentSocket !== socket)) {
      return false;
    }
    const owner = this.owners.get(targetId);
    this.sockets.delete(targetId);
    this.owners.delete(targetId);

    let released = true;
    if (owner) {
      released = await this.compareAndRelease(
        this.ownerKey(targetId),
        JSON.stringify(owner),
      );
    }

    this.stopHeartbeatIfIdle();
    return released;
  }

  async hasCurrentPrivateGuiConnection(targetId: string, connectionId: string): Promise<boolean> {
    return this.scope === 'workspace-runner' && Boolean(connectionId)
      && (await this.readRedisOwner(targetId))?.privateGuiConnectionId === connectionId;
  }

  async isConnected(targetId: string): Promise<boolean> {
    return Boolean(await this.readOwner(targetId));
  }

  async invoke<T = unknown>(
    request: RoutedSocketInvocationRequest,
  ): Promise<T> {
    request = copyWorkspaceGuiInvocation({ ...request, workspaceExpectation: copyWorkspaceExpectation(request.workspaceExpectation) }, this.scope);
    if (request.workspaceExpectation) {
      assertWorkspaceExpectationValue(request.workspaceExpectation);
      if (this.scope !== 'workspace-runner' || request.workspaceExpectation.workspaceId !== request.targetId) throw new SocketAuthorizationError('rejected');
    }
    const startedAt = Date.now();
    const machineInvocation = this.scope === 'workspace-machine' ? request.idempotencyKey : undefined;
    if (machineInvocation) {
      const target = this.machineInvocations.get(machineInvocation);
      if (target && target.targetId !== request.targetId) throw new Error('Machine invocation target differs');
      if (target) target.readers++;
      else this.machineInvocations.set(machineInvocation, { targetId: request.targetId, readers: 1 });
    }
    this.metricsService?.incrementCounter("routed_command_requests_total", 1, {
      scope: this.scope,
    });
    try {
      const result = await this.invokeInternal<T>(request);
      this.recordInvocationOutcome(startedAt, "succeeded");
      return result;
    } catch (error) {
      this.recordInvocationOutcome(startedAt, "failed");
      throw error;
    } finally {
      if (machineInvocation) {
        const target = this.machineInvocations.get(machineInvocation);
        if (target && --target.readers === 0) this.machineInvocations.delete(machineInvocation);
      }
    }
  }

  async close(request: RoutedSocketCloseRequest): Promise<void> {
    this.metricsService?.incrementCounter("routed_socket_close_total", 1, {
      scope: this.scope,
      outcome: "requested",
    });
    const deadlineAt = Date.now() + request.timeoutMs;
    const owner = await this.readOwner(request.targetId);
    if (!owner) {
      this.metricsService?.incrementCounter(
        "routed_socket_close_total",
        1,
        { scope: this.scope, outcome: "missing_owner" },
      );
      return;
    }

    try {
      if (owner.instanceId === this.runtimeProfile.instanceId) {
        await this.closeLocalSocket(request, owner);
      } else {
        const invocationId = randomUUID();
        await this.appendStream(this.requestStream(owner.instanceId), {
          invocationId,
          requesterInstanceId: this.runtimeProfile.instanceId,
          targetId: request.targetId,
          ownerGeneration: String(owner.generation),
          action: ROUTED_SOCKET_CLOSE_ACTION,
          payload: JSON.stringify({
            code: request.code,
            reason: request.reason,
          }),
          timeoutMs: String(request.timeoutMs),
          ...(this.scope === 'workspace-machine' ? { deadlineAt: String(deadlineAt) } : {}),
          ...(owner.machineAddress ? { machineRoute: JSON.stringify(owner.machineAddress) } : {}),
        }, deadlineAt);
        await this.waitForReply(invocationId, this.scope === 'workspace-machine' ? Math.max(1, deadlineAt - Date.now()) : request.timeoutMs);
      }
      this.metricsService?.incrementCounter("routed_socket_close_total", 1, {
        scope: this.scope,
        outcome: "succeeded",
      });
    } catch (error) {
      this.metricsService?.incrementCounter("routed_socket_close_total", 1, {
        scope: this.scope,
        outcome: "failed",
      });
      throw error;
    }
  }

  private async invokeInternal<T>(
    request: RoutedSocketInvocationRequest,
  ): Promise<T> {
    request.abortSignal?.throwIfAborted();
    if (request.replayOnReconnect && (!this.journalBackedScope() || !request.idempotencyKey)) {
      throw new Error('Reconnect delivery requires a journal-backed workspace command ID');
    }
    const deadlineAt = Date.now() + request.timeoutMs;
    const owner = await this.readOwner(request.targetId);
    if (!owner) {
      this.metricsService?.incrementCounter("routed_command_missing_owner_total", 1, {
        scope: this.scope,
      });
      throw new Error(`No socket owner is connected for target: ${request.targetId}`);
    }

    const tracked = request.idempotencyKey && this.machineAuthority ? this.machineInvocations.get(request.idempotencyKey) : undefined;
    if (tracked) {
      const native = owner.machineAddress !== undefined;
      if (tracked.native !== undefined && tracked.native !== native) throw new Error('socket_owner_stale');
      tracked.native = native;
    }
    if (owner.machineAddress && (!request.idempotencyKey || !request.replayOnReconnect || request.action !== 'machine.operation')) {
      throw new Error('Journal-backed machine delivery required');
    }
    const invocationId = request.idempotencyKey ?? randomUUID();
    const command = workspaceGuiCommand(request);
    const guiExec = this.scope === 'workspace-runner' && isBoundGuiActivity(request);
    const freshGuiActivity = guiExec && consumeFreshGuiActivityClaim(request);
    if (freshGuiActivity) {
      if (owner.guiActivityAdmission !== 1) throw new Error('outcome_unknown');
      request = { ...request, guiActivityAdmission: 1 };
    }
    const requestHash = guiExec ? guiActivityRoutingHash(request) : this.hashValue({
      targetId: request.targetId,
      action: command.action,
      payload: command.payload ?? null,
      ...(request.workspaceGuiDelivery ? { workspaceGuiDelivery: request.workspaceGuiDelivery } : {}),
      ...(request.workspaceExpectation ? { workspaceExpectation: request.workspaceExpectation } : {}),
    });
    const durableInvocation = await this.metadataStore?.begin({
      invocationId,
      targetId: request.targetId,
      action: command.action,
      idempotencyKey: invocationId,
      requestHash,
      ownerGeneration: owner.generation,
      deadlineAt: new Date(deadlineAt),
      ...(freshGuiActivity ? { freshGuiActivity: true as const } : {}),
    });
    if (durableInvocation && !durableInvocation.created) {
      return this.recoverExistingInvocation<T>(
        durableInvocation,
        requestHash,
        request.timeoutMs,
        request.abortSignal,
        request.workspaceExpectation,
        request,
      );
    }
    const claimKey = this.invocationClaimKey(invocationId);
    const claimed = await this.sendCommand([
      "SET",
      claimKey,
      requestHash,
      "NX",
      "PX",
      String(Math.max(request.timeoutMs, this.streamRetentionMs)),
    ]);

    if (claimed !== "OK") {
      const existingRequestHash = await this.sendCommand(["GET", claimKey]);
      if (existingRequestHash !== requestHash) {
        throw new Error(
          `Routed invocation idempotency key was reused with a different request: ${invocationId}`,
        );
      }
      return this.waitForReply<T>(invocationId, request.timeoutMs, request.abortSignal, request.workspaceExpectation);
    }

    // Bound GUI exec marks dispatch at the actual socket owner, after its control gate.
    if (!guiExec) await this.metadataStore?.update({
      invocationId,
      status: "dispatched",
    });

    if (owner.instanceId === this.runtimeProfile.instanceId && !request.replayOnReconnect) {
      try {
        const delivery = await this.invokeLocally<T>(request, invocationId, owner);
        await this.publishReply(invocationId, {
          ok: true,
          ...delivery,
        });
        await this.updateMetadataAfterDelivery(invocationId, "succeeded", delivery.result);
        return delivery.result;
      } catch (error) {
        const errorCode = this.toRoutedErrorCode(error);
        await this.publishReply(invocationId, {
          ok: false,
          errorCode,
        });
        await this.updateMetadataAfterDelivery(
          invocationId,
          errorCode === "outcome_unknown" ? "outcome_unknown" : "failed",
          undefined,
          errorCode,
        );
        throw error;
      }
    }

    try {
      await this.enqueueInvocation(request, invocationId, owner, deadlineAt);
      const result = request.replayOnReconnect
        ? await this.waitAcrossReconnect<T>(request, invocationId, owner, deadlineAt)
        : await this.waitForReply<T>(invocationId, Math.max(1, deadlineAt - Date.now()), request.abortSignal, request.workspaceExpectation);
      await this.updateMetadataAfterDelivery(invocationId, "succeeded", result);
      return result;
    } catch (error) {
      if (request.replayOnReconnect && request.abortSignal?.aborted) {
        await this.sendCommand(['SET', this.invocationCancellationKey(invocationId), '1',
          'PX', String(Math.max(request.timeoutMs, this.streamRetentionMs))]);
      }
      const errorCode = this.toRoutedErrorCode(error);
      await this.updateMetadataAfterDelivery(
        invocationId,
        errorCode === "outcome_unknown" ? "outcome_unknown" : "failed",
        undefined,
        errorCode,
      );
      request.abortSignal?.throwIfAborted();
      throw error;
    }
  }

  private async enqueueInvocation(
    request: RoutedSocketInvocationRequest, invocationId: string, owner: RedisOwnerRecord, deadlineAt: number,
  ): Promise<void> {
    request.abortSignal?.throwIfAborted();
    if (Date.now() >= deadlineAt || request.guiActivityAdmission === 1 && owner.guiActivityAdmission !== 1) throw new Error('outcome_unknown');
    const gui = request.workspaceGuiDelivery;
    const interactiveDrag = gui?.action === 'gui_drag' && gui.actor.kind === 'human'
      && typeof gui.payload === 'object' && gui.payload !== null && 'interactive' in gui.payload && gui.payload.interactive === true;
    await this.appendStream(this.requestStream(owner.instanceId), {
      ...(interactiveDrag && { interactiveDrag: '1' }),
      ...(gui?.action === 'gui_drag_progress' && gui.actor.kind === 'human'
        && gui.payload && typeof gui.payload === 'object' && 'buttonEdges' in gui.payload && Array.isArray(gui.payload.buttonEdges)
        ? { pointerProgress: '1' } : {}),
      invocationId, requesterInstanceId: this.runtimeProfile.instanceId, targetId: request.targetId,
      ownerGeneration: String(owner.generation), action: request.action,
      payload: JSON.stringify(request.payload ?? null), timeoutMs: String(request.timeoutMs),
      deadlineAt: String(deadlineAt),
      replayOnReconnect: request.replayOnReconnect ? 'true' : 'false',
      ...(request.guiActivityAdmission === 1 ? { guiActivityAdmission: '1' } : {}),
      ...(request.workspaceGuiDelivery ? { workspaceGuiDelivery: JSON.stringify(request.workspaceGuiDelivery) } : {}),
      ...(request.workspaceExpectation ? { workspaceExpectation: JSON.stringify(request.workspaceExpectation) } : {}),
      ...(owner.machineAddress ? { machineRoute: JSON.stringify(owner.machineAddress) } : {}),
    }, deadlineAt, request.abortSignal);
  }

  private async waitAcrossReconnect<T>(
    request: RoutedSocketInvocationRequest, invocationId: string, owner: RedisOwnerRecord, deadlineAt: number,
  ): Promise<T> {
    const stopped = new AbortController();
    const signal = request.abortSignal ? AbortSignal.any([request.abortSignal, stopped.signal]) : stopped.signal;
    const forwarding = this.forwardReconnectedInvocation(request, invocationId, owner, deadlineAt, signal);
    // Observe forwarding errors immediately, even while the reply listener is being installed.
    void forwarding.catch(() => undefined);
    try {
      return await Promise.race([
        this.waitForReply<T>(invocationId, Math.max(1, deadlineAt - Date.now()), signal, request.workspaceExpectation),
        forwarding.then(() => { throw new Error('outcome_unknown'); }),
      ]);
    } finally {
      stopped.abort();
      await forwarding.catch(() => undefined);
    }
  }

  private async forwardReconnectedInvocation(
    request: RoutedSocketInvocationRequest, invocationId: string, owner: RedisOwnerRecord,
    deadlineAt: number, signal: AbortSignal,
  ): Promise<void> {
    let forwarded = 0;
    while (!this.stopped && Date.now() < deadlineAt) {
      await delay(Math.min(100, Math.max(1, deadlineAt - Date.now())), undefined, { signal });
      // A completed reply must not wait for a queued Redis lookup to reconnect.
      const current = await waitForSharedPromise(this.readOwner(request.targetId), signal);
      if (current && Boolean(current.machineAddress) !== Boolean(owner.machineAddress)) throw new Error('socket_owner_stale');
      if (!current || (current.generation === owner.generation && current.dispatchState === owner.dispatchState
        && (!current.machineAddress || this.sameMachineAddress(current.machineAddress, owner.machineAddress)))) continue;
      if (forwarded >= 3) throw new Error('outcome_unknown');
      signal.throwIfAborted();
      await waitForSharedPromise(
        this.enqueueInvocation({ ...request, abortSignal: signal }, invocationId, current, deadlineAt), signal,
      );
      owner = current;
      forwarded++;
    }
  }

  private async recoverExistingInvocation<T>(
    invocation: RoutedInvocationBeginResult,
    requestHash: string,
    timeoutMs: number,
    abortSignal?: AbortSignal,
    workspaceExpectation?: RoutedWorkspaceExpectation,
    request?: RoutedSocketInvocationRequest,
  ): Promise<T> {
    if (invocation.requestHash !== requestHash) {
      throw new Error(
        `Routed invocation idempotency key was reused with a different request: ${invocation.invocationId}`,
      );
    }

    if (invocation.status === 'failed' && invocation.sanitizedErrorCode === GUI_CONTROL_NOT_ADMITTED) {
      throw new WorkspaceGuiControlNotAdmittedError();
    }
    const machineTarget = this.machineInvocations.get(invocation.invocationId);
    if (machineTarget?.native && invocation.status === 'succeeded') {
      const completed = await this.readCompletedMachineReply(invocation, machineTarget.targetId);
      if (completed) return this.unwrapReply<T>(completed, workspaceExpectation);
      throw new Error('routed_invocation_already_completed');
    }
    const cachedReply = await this.readReply(invocation.invocationId);
    if (cachedReply) {
      return this.unwrapReply<T>(cachedReply, workspaceExpectation);
    }

    const remainingMs = invocation.deadlineAt.getTime() - Date.now();
    if (
      (invocation.status === "pending" || invocation.status === "dispatched")
      && remainingMs > 0
    ) {
      if (machineTarget?.native && request?.replayOnReconnect) {
        const owner = await this.readOwner(machineTarget.targetId);
        if (!owner?.machineAddress) throw new Error('outcome_unknown');
        // Same accepted operation and invocation ID, with the original persisted deadline.
        await this.enqueueInvocation(request, invocation.invocationId, owner, invocation.deadlineAt.getTime());
        const result = await this.waitAcrossReconnect<T>(request, invocation.invocationId, owner, invocation.deadlineAt.getTime());
        await this.updateMetadataAfterDelivery(invocation.invocationId, 'succeeded', result);
        return result;
      }
      return this.waitForReply<T>(
        invocation.invocationId,
        Math.min(timeoutMs, remainingMs),
        abortSignal,
        workspaceExpectation,
      );
    }

    if (invocation.status === "succeeded") {
      throw new Error("routed_invocation_already_completed");
    }
    if (invocation.status === "failed") {
      throw new Error("routed_invocation_failed");
    }
    throw new Error("outcome_unknown");
  }

  private recordInvocationOutcome(
    startedAt: number,
    outcome: "succeeded" | "failed",
  ): void {
    this.metricsService?.recordHistogram(
      "routed_command_duration_ms",
      Date.now() - startedAt,
      { scope: this.scope, outcome },
    );
  }

  private async beginGuiActivity(request: RoutedSocketInvocationRequest, socket: SocketWrapper,
    invocationId: string): Promise<(() => Promise<void>) | undefined> {
    try { return await beginWorkspaceGuiActivity(request, socket, invocationId, this.guiDeliveryAuthorization); }
    catch (error) {
      if (isWorkspaceGuiControlBeforeSend(error) && isBoundGuiActivity(request)
        && await this.metadataStore?.refuseOriginalGuiActivity?.({ invocationId, targetId: request.targetId,
          action: request.action, requestHash: guiActivityRoutingHash(request) })) throw new WorkspaceGuiControlNotAdmittedError();
      throw error;
    }
  }

  private assertLocalDeliveryOwner(targetId: string, socket: SocketWrapper, owner: RedisOwnerRecord, current: RedisOwnerRecord | null) {
    if (current?.instanceId !== this.runtimeProfile.instanceId || current.generation !== owner.generation) {
      throw new Error('socket_owner_stale');
    }
    if (owner.machineAddress) {
      if (!this.sameMachineAddress(current.machineAddress, owner.machineAddress) ||
          this.machineSockets.get(this.machineKey(owner.machineAddress))?.socket !== socket) throw new Error('socket_owner_stale');
    } else if (this.owners.get(targetId)?.generation !== owner.generation || this.sockets.get(targetId) !== socket) {
      throw new Error('socket_owner_stale');
    }
  }

  private async invokeLocally<T>(
    request: RoutedSocketInvocationRequest,
    invocationId: string,
    owner: RedisOwnerRecord,
    deadlineAt = Date.now() + request.timeoutMs,
    wheel?: RoutedWheel,
  ): Promise<LocalInvocationDelivery<T>> {
    request = copyWorkspaceGuiInvocation(request, this.scope, invocationId);
    if (request.guiActivityAdmission === 1 && owner.guiActivityAdmission !== 1) throw new Error('outcome_unknown');
    const command = workspaceGuiCommand(request);
    const machineSlot = owner.machineAddress ? this.machineSockets.get(this.machineKey(owner.machineAddress)) : undefined;
    const currentOwner = machineSlot ? owner : this.owners.get(request.targetId);
    const socket = machineSlot?.socket ?? this.sockets.get(request.targetId);
    if (
      !socket
      || currentOwner?.generation !== owner.generation
    ) {
      throw new Error(`Socket ownership changed for target: ${request.targetId}`);
    }

    assertWorkspaceGuiSocket(request, socket);
    assertWorkspaceExpectation(this.scope, request.targetId, request.workspaceExpectation, socket);
    await assertSocketAuthorized(socket, deadlineAt, request.abortSignal);
    request.abortSignal?.throwIfAborted();
    if (request.replayOnReconnect
      && await this.sendCommand(['GET', this.invocationCancellationKey(invocationId)])) throw new Error('invocation_cancelled');
    if (request.workspaceGuiDelivery) {
      await authorizeWorkspaceGuiDelivery(request, this.guiDeliveryAuthorization, deadlineAt,
        socket.workspacePrivateGui === true ? 'private' : 'legacy');
    }
    if (request.workspaceGuiDelivery && request.replayOnReconnect
      && await this.sendCommand(['GET', this.invocationCancellationKey(invocationId)])) throw new Error('invocation_cancelled');
    const settleActivity = await this.beginGuiActivity(request, socket, invocationId);
    if (isBoundGuiActivity(request) && this.metadataStore) {
      if (!await this.metadataStore.enterGuiActivityDispatch?.({ invocationId, targetId: request.targetId,
        action: request.action, requestHash: guiActivityRoutingHash(request) })) throw new Error('outcome_unknown');
      await assertSocketAuthorized(socket, deadlineAt, request.abortSignal);
    }
    // Preserve the final shared ownership fence after every asynchronous authority/cancellation read.
    const current = await this.readOwner(request.targetId);
    this.assertLocalDeliveryOwner(request.targetId, socket, owner, current);
    if (owner.machineAddress) {
      await this.machineAuthority!.assertCurrent(owner.machineAddress, 'dispatch');
      if (this.machineSockets.get(this.machineKey(owner.machineAddress))?.socket !== socket) throw new Error('socket_owner_stale');
    }
    assertWorkspaceGuiSocket(request, socket);
    request.abortSignal?.throwIfAborted();
    if (Date.now() >= deadlineAt) throw new Error('invocation_deadline_exceeded');
    assertWorkspaceExpectation(this.scope, request.targetId, request.workspaceExpectation, socket);
    const { failedSend, responseSignal } = socketResponseCancellation(request, socket);
    const responseScope = owner.machineAddress ? 'workspace-machine:' + owner.machineAddress.connection.connectionId
      : workspaceSocketResponseScope(this.scope, socket);
    const response = this.coordinator.waitFor<T>(
      invocationId,
      Math.max(1, Math.min(request.timeoutMs, deadlineAt - Date.now())),
      responseScope,
      responseSignal,
    );
    if (wheel && socket.workspacePrivateGui && socket.expectWheelReceiptReplies) {
      const release = socket.expectWheelReceiptReplies({ ...wheel, readId: invocationId, isCurrent: requirePendingWheel =>
        !this.stopped && !responseSignal?.aborted && Date.now() < deadlineAt
        && this.sockets.get(request.targetId) === socket && this.owners.get(request.targetId)?.generation === owner.generation
        && this.coordinator.isPending(invocationId, responseScope)
        && (!requirePendingWheel || this.coordinator.isPending(wheel.wheelId, responseScope)) });
      if (release) void response.then(release, release);
    }
    try {
      socket.send(JSON.stringify({ id: invocationId, action: command.action, payload: command.payload,
        ...(owner.machineAddress ? { deadlineAt } : {}) }));
    } catch (error) {
      void response.catch(() => undefined);
      failedSend?.abort(error);
      throw error;
    }
    const result = await response;
    if (owner.machineAddress) {
      await this.machineAuthority!.assertCurrent(owner.machineAddress, 'dispatch');
      return { result, machineSource: copyMachineRouteAddress(owner.machineAddress) };
    }
    if (!request.workspaceExpectation && !settleActivity) return { result };
    await assertSocketAuthorized(socket, deadlineAt, request.abortSignal);
    const responseOwner = await this.readOwner(request.targetId);
    if (responseOwner?.instanceId !== this.runtimeProfile.instanceId || responseOwner.generation !== owner.generation
      || this.sockets.get(request.targetId) !== socket) throw new Error('socket_owner_stale');
    assertWorkspaceExpectation(this.scope, request.targetId, request.workspaceExpectation, socket);
    if (settleActivity) await settleActivity();
    return { result, workspaceSource: workspaceSocketSource(socket) };
  }

  private ensureHeartbeat(): void {
    if (this.heartbeatTimer) {
      return;
    }

    this.heartbeatTimer = setInterval(() => {
      void this.refreshOwnership().catch(error => {
        this.loggerService.warn("[SocketRouting] Ownership heartbeat failed", {
          scope: this.scope,
          reason: error instanceof Error ? error.name : "UnknownError",
        });
      });
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();
  }

  private async refreshOwnership(): Promise<void> {
    await Promise.all([...this.owners.entries()].map(async ([targetId, owner]) => {
      const renewed = await this.compareAndExpire(
        this.ownerKey(targetId),
        JSON.stringify(owner),
        this.ownershipTtlMs,
      );
      if (renewed || this.owners.get(targetId)?.generation !== owner.generation) {
        return;
      }

      const socket = this.sockets.get(targetId);
      this.sockets.delete(targetId);
      this.owners.delete(targetId);
      socket?.close(1012, "ownership_lost");
    }));
    this.stopHeartbeatIfIdle();
  }

  private ensureRequestPump(): void {
    if (this.pumpPromise) {
      return;
    }
    this.pumpPromise = this.pumpRequests().finally(() => {
      this.pumpPromise = undefined;
    });
  }

  private requestAdmission(fields: StreamFields) {
    const target = fields.targetId;
    if (this.scope === 'connected-device') {
      // A Code operation can take minutes. Keep reading for other devices, but
      // queue every later command for this device, including a routed close.
      const concurrent = !!target && (fields.action === 'local_agent_code_workspace' || this.deviceTails.has(target));
      return { target, journalRead: false, concurrent, wheelHash: undefined };
    }
    const wheelHash = this.scope === 'workspace-runner' ? humanWheelHash(fields) : undefined;
    const native = this.machineAuthority !== undefined && this.scope === 'workspace-machine'
      && fields.action === 'machine.operation' && fields.replayOnReconnect === 'true'
      && fields.machineRoute !== undefined;
    // A held drag waits for later samples on this same request stream. Keep reading
    // while its original receipt is pending. Every dispatch still checks authority.
    const heldDrag = this.scope === 'workspace-runner' && fields.action === WORKSPACE_GUI_DELIVERY_ACTION
      && fields.interactiveDrag === '1' && fields.replayOnReconnect === 'true';
    // A progress acknowledgement may take a network round trip. The guest
    // validates sequence and immutable edges, so a newer sample can proceed.
    const pointerProgress = this.scope === 'workspace-runner' && fields.action === WORKSPACE_GUI_DELIVERY_ACTION
      && fields.pointerProgress === '1' && fields.replayOnReconnect === 'false';
    // An owner-bound journal lookup only observes an existing command. Its round trip
    // must not stall delivery of later input, including input to another workspace.
    const journalRead = !!target && this.scope === 'workspace-runner' && fields.action === 'command_status'
      && fields.workspaceExpectation !== undefined && fields.replayOnReconnect === 'false'
      && !this.pendingJournalReads.has(target) && this.pendingJournalReads.size < 8;
    const concurrent = native || heldDrag || pointerProgress || journalRead || wheelHash !== undefined;

    return { target, journalRead, concurrent, wheelHash };
  }

  private scheduleDelivery(fields: StreamFields, wheel?: RoutedWheel): Promise<void> {
    if (this.scope !== 'connected-device') return this.handleRoutedRequest(fields, wheel);
    const target = fields.targetId;
    const previous = this.deviceTails.get(target);
    const run = () => this.handleRoutedRequest(fields);
    // Recheck ownership and deadline when the device is free, even if writing
    // its preceding reply to Redis failed. Queued entries count toward capacity.
    const delivery = previous ? previous.then(run, run) : run();
    this.deviceTails.set(target, delivery);
    return delivery;
  }

  private async pumpRequests(): Promise<void> {
    const stream = this.requestStream(this.runtimeProfile.instanceId);
    let wheel: PendingWheel | undefined;
    let cursor = "0-0";

    while (!this.stopped) {
      try {
        const response = await this.sendCommand([
          "XREAD",
          "BLOCK",
          "1000",
          "COUNT",
          "10",
          "STREAMS",
          stream,
          cursor,
        ], await this.getRequestReader());
        for (const entry of this.parseStreamEntries(response)) {
          // Peek at most one entry ahead of a pending human wheel. Leave every other entry
          // in Redis until the original delivery settles, including a second read or another write.
          let precedingWheel: RoutedWheel | undefined;
          if (wheel) {
            if (this.pendingJournalReads.size < 8 && !this.pendingJournalReads.has(entry.fields.targetId)
              && isWheelReceiptRead(wheel, entry.fields)) {
              wheel.reading = true;
              precedingWheel = { wheelId: wheel.original.invocationId, requestHash: wheel.requestHash };
            } else await wheel.completion;
          }
          if (this.stopped) return;
          const { target, journalRead, concurrent, wheelHash } = this.requestAdmission(entry.fields);
          if (concurrent && this.concurrentDeliveries.size >= 1024) {
            await new Promise<void>(resolve => { this.resumeRequestPump = resolve; });
          }
          if (this.stopped) return;
          await this.sendCommand(["XDEL", stream, entry.id]);
          cursor = entry.id;
          if (!concurrent) {
            await this.handleRoutedRequest(entry.fields);
            continue;
          }
          if (journalRead) this.pendingJournalReads.add(target);
          const delivery = this.scheduleDelivery(entry.fields, precedingWheel);
          if (wheelHash !== undefined) wheel = { original: entry.fields, requestHash: wheelHash, completion: delivery, reading: false };
          this.concurrentDeliveries.add(delivery);
          void delivery.finally(() => {
            if (wheel?.completion === delivery) wheel = undefined;
            if (journalRead) this.pendingJournalReads.delete(target);
            if (this.deviceTails.get(target) === delivery) this.deviceTails.delete(target);
            this.concurrentDeliveries.delete(delivery);
            this.resumeRequestPump?.();
            this.resumeRequestPump = undefined;
          }).catch(() => undefined);
        }
      } catch (error) {
        if (this.stopped) {
          break;
        }
        this.destroyRequestReader();
        this.loggerService.warn("[SocketRouting] Request stream read failed", {
          scope: this.scope,
          reason: error instanceof Error ? error.name : "UnknownError",
        });
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
  }

  private async handleRoutedRequest(
    fields: Readonly<Record<string, string>>,
    wheel?: RoutedWheel,
  ): Promise<void> {
    const invocationId = fields.invocationId;
    const requesterInstanceId = fields.requesterInstanceId;
    const targetId = fields.targetId;
    if (!invocationId || !requesterInstanceId || !targetId) {
      return;
    }

    const address = fields.machineRoute ? copyMachineRouteAddress(JSON.parse(fields.machineRoute) as unknown) : undefined;
    let stored: boolean;
    if (address && fields.action === 'machine.operation' && fields.replayOnReconnect === 'true') {
      if (!this.machineAuthority || targetId !== address.connection.machineId || address.ownerInstanceId !== this.runtimeProfile.instanceId
        || Number(fields.ownerGeneration) !== address.connection.generation) return;
      const key = this.machineReplyKey(invocationId, address);
      const command = this.hashValue([targetId, fields.action, fields.payload, fields.deadlineAt, fields.workspaceExpectation, fields.workspaceGuiDelivery]);
      const existing = this.physicalInvocations.get(key);
      if (existing) {
        if (existing.command !== command) return;
        stored = await existing.stored;
      } else {
        const original = this.deliverRoutedRequest(fields, address);
        this.physicalInvocations.set(key, { command, stored: original });
        try { stored = await original; }
        finally { this.physicalInvocations.delete(key); }
      }
    } else {
      stored = await this.deliverRoutedRequest(fields, address, wheel);
    }
    if (stored) await this.appendStream(this.replyStream(requesterInstanceId), { invocationId });
  }

  private routedInvocation(fields: StreamFields, remaining: number, machine: boolean): RoutedSocketInvocationRequest {
    const { targetId, invocationId } = fields;
    const workspaceExpectation = fields.workspaceExpectation === undefined ? undefined
      : copyWorkspaceExpectation(JSON.parse(fields.workspaceExpectation) as RoutedWorkspaceExpectation);
    return {
      targetId,
      action: fields.action,
      payload: JSON.parse(fields.payload ?? "null"),
      idempotencyKey: invocationId,
      ...(fields.workspaceGuiDelivery === undefined ? {} : { workspaceGuiDelivery: JSON.parse(fields.workspaceGuiDelivery) }),
      timeoutMs: machine ? remaining : Math.min(Number(fields.timeoutMs), remaining),
      replayOnReconnect: fields.replayOnReconnect === 'true',
      ...(fields.guiActivityAdmission === '1' ? { guiActivityAdmission: 1 as const } : {}),
      ...(workspaceExpectation ? { workspaceExpectation } : {}),
    };
  }

  private async deliverRoutedRequest(fields: StreamFields, machineAddress?: MachineRouteAddress, wheel?: RoutedWheel): Promise<boolean> {
    const { invocationId, targetId } = fields;
    const owner = machineAddress ? { instanceId: machineAddress.ownerInstanceId, generation: machineAddress.connection.generation,
      machineAddress } : this.owners.get(targetId);
    const requestedGeneration = Number(fields.ownerGeneration);
    let reply: RoutedInvocationReply;

    try {
      if (owner?.generation !== requestedGeneration) {
        throw new Error("socket_owner_stale");
      }
      const currentOwner = await this.readOwner(targetId);
      if (currentOwner?.instanceId !== this.runtimeProfile.instanceId || currentOwner.generation !== owner.generation) {
        throw new Error('socket_owner_stale');
      }
      if (Boolean(machineAddress) !== Boolean(currentOwner.machineAddress)) throw new Error('socket_owner_stale');
      if (machineAddress && (!this.sameMachineAddress(currentOwner.machineAddress, machineAddress)
        || machineAddress.connection.machineId !== targetId)) throw new Error('socket_owner_stale');
      if (fields.deadlineAt !== undefined && (!Number.isSafeInteger(Number(fields.deadlineAt)) || Number(fields.deadlineAt) <= Date.now())) throw new Error('invocation_deadline_exceeded');
      if (fields.action === ROUTED_SOCKET_CLOSE_ACTION) {
        const payload = JSON.parse(fields.payload ?? "{}") as {
          code?: number;
          reason?: string;
        };
        await this.closeLocalSocket({
          targetId,
          timeoutMs: Number(fields.timeoutMs),
          code: payload.code,
          reason: payload.reason,
        }, owner);
        reply = { ok: true };
        await this.storeReply(invocationId, reply);
        return true;
      }
      const deadlineAt = fields.deadlineAt === undefined ? Date.now() + Number(fields.timeoutMs) : Number(fields.deadlineAt);
      const remaining = deadlineAt - Date.now();
      if (!Number.isFinite(remaining) || remaining <= 0) throw new Error('invocation_deadline_exceeded');
      if (machineAddress && await this.readMachineRouteReply(invocationId, machineAddress)) return true;
      const request = this.routedInvocation(fields, remaining, !!machineAddress);
      const delivery = await this.invokeLocally(request, invocationId, owner, deadlineAt, wheel);
      reply = { ok: true, ...delivery };
    } catch (error) {
      // Superseded owners must not overwrite a journal-backed replacement's reply.
      if (this.journalBackedScope() && fields.replayOnReconnect === 'true') {
        const current = await this.readOwner(targetId);
        if (current?.instanceId !== this.runtimeProfile.instanceId || current.generation !== owner?.generation
          || Boolean(machineAddress) !== Boolean(current.machineAddress)
          || (machineAddress && (current.dispatchState === 'quiescing' || !this.sameMachineAddress(current.machineAddress, machineAddress)))) return false;
      }
      if (error instanceof SocketAuthorizationError && error.reason === 'rejected'
        && fields.action === WORKSPACE_GUI_DELIVERY_ACTION) {
        await this.sendCommand(['SET', this.invocationCancellationKey(invocationId), '1', 'PX',
          String(Math.max(1, this.streamRetentionMs))]);
      }
      // Terminal routing diagnostics must survive an error-only log level. Never include request/error bodies.
      this.loggerService.error('[SocketRouting] Owner delivery failed', {
        scope: this.scope, invocationId, ownerGeneration: requestedGeneration,
        stage: error instanceof SocketAuthorizationError ? 'authorization' : 'delivery',
        code: this.toRoutedErrorCode(error),
        ...safeDeliveryCause(error),
      });
      reply = {
        ok: false,
        errorCode: this.toRoutedErrorCode(error),
        ...(machineAddress ? { machineSource: machineAddress } : {}),
      };
    }

    await this.storeReply(invocationId, reply);
    return true;
  }

  private journalBackedScope(): boolean { return this.scope === 'workspace-runner' || this.scope === 'workspace-machine'; }

  private async closeLocalSocket(
    request: RoutedSocketCloseRequest,
    expectedOwner: RedisOwnerRecord,
  ): Promise<void> {
    if (expectedOwner.machineAddress) {
      const address = expectedOwner.machineAddress;
      await this.machineAuthority!.assertCurrent(address, 'close');
      const slot = this.machineSockets.get(this.machineKey(address));
      if (!slot || !this.sameMachineAddress(slot.address, address)) throw new Error('socket_owner_stale');
      this.machineSockets.delete(this.machineKey(address));
      slot.socket.close(request.code, request.reason);
      return;
    }
    const currentOwner = this.owners.get(request.targetId);
    if (currentOwner?.generation !== expectedOwner.generation) {
      throw new Error("socket_owner_stale");
    }
    const socket = this.sockets.get(request.targetId);
    this.sockets.delete(request.targetId);
    this.owners.delete(request.targetId);
    socket?.close(request.code, request.reason);
    await this.compareAndDelete(
      this.ownerKey(request.targetId),
      JSON.stringify(expectedOwner),
    );
    this.stopHeartbeatIfIdle();
  }

  private stopHeartbeatIfIdle(): void {
    if (this.owners.size !== 0 || !this.heartbeatTimer) return;
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;
  }

  private async waitForReply<T>(
    invocationId: string,
    timeoutMs: number,
    abortSignal?: AbortSignal,
    workspaceExpectation?: RoutedWorkspaceExpectation,
  ): Promise<T> {
    const cachedReply = await this.readReply(invocationId);
    if (cachedReply) {
      return this.unwrapReply<T>(cachedReply, workspaceExpectation);
    }

    this.ensureReplyPump();
    const reply = await new Promise<RoutedInvocationReply>((resolve, reject) => {
      const waiter = { resolve, reject };
      const waiters = this.replyWaiters.get(invocationId) ?? new Set();
      waiters.add(waiter);
      this.replyWaiters.set(invocationId, waiters);
      const timeout = setTimeout(() => {
        abortSignal?.removeEventListener('abort', abort);
        this.removeReplyWaiter(invocationId, waiter);
        reject(new Error("outcome_unknown"));
      }, timeoutMs);

      const abort = () => {
        clearTimeout(timeout);
        abortSignal?.removeEventListener('abort', abort);
        this.removeReplyWaiter(invocationId, waiter);
        reject(abortSignal?.reason instanceof Error ? abortSignal.reason : new Error('Invocation cancelled'));
      };

      const resolveOnce = waiter.resolve;
      waiter.resolve = value => {
        clearTimeout(timeout);
        abortSignal?.removeEventListener('abort', abort);
        this.removeReplyWaiter(invocationId, waiter);
        resolveOnce(value);
      };
      const rejectOnce = waiter.reject;
      waiter.reject = error => {
        clearTimeout(timeout);
        abortSignal?.removeEventListener('abort', abort);
        this.removeReplyWaiter(invocationId, waiter);
        rejectOnce(error);
      };
      void this.readReply(invocationId).then(value => {
        if (value) {
          waiter.resolve(value);
        }
      }).catch(() => undefined);
      if (abortSignal?.aborted) abort();
      else abortSignal?.addEventListener('abort', abort, { once: true });
    });
    return this.unwrapReply<T>(reply, workspaceExpectation);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.resumeRequestPump?.();
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }

    const ownership = [...this.owners.entries()];
    this.sockets.clear();
    this.machineSockets.clear();
    this.owners.clear();
    this.destroyRequestReader();
    this.destroyReplyReader();
    for (const waiters of this.replyWaiters.values()) {
      for (const waiter of waiters) {
        waiter.reject(new Error("outcome_unknown"));
      }
    }
    this.replyWaiters.clear();
    await Promise.allSettled(ownership.map(([targetId, owner]) =>
      this.compareAndDelete(this.ownerKey(targetId), JSON.stringify(owner)),
    ));
    await this.pumpPromise?.catch(() => undefined);
    await this.replyPumpPromise?.catch(() => undefined);
    await Promise.allSettled(this.concurrentDeliveries);
  }

  private ensureReplyPump(): void {
    if (this.replyPumpPromise) {
      return;
    }
    this.replyPumpPromise = this.pumpReplies().finally(() => {
      this.replyPumpPromise = undefined;
    });
  }

  private async pumpReplies(): Promise<void> {
    const stream = this.replyStream(this.runtimeProfile.instanceId);
    let cursor = "0-0";
    while (!this.stopped) {
      try {
        const entries = await this.readReplyEntries(stream, cursor);
        for (const entry of entries) {
          cursor = entry.id;
          await this.processReplyEntry(stream, entry);
        }
      } catch (error) {
        if (this.stopped) {
          break;
        }
        this.destroyReplyReader();
        this.loggerService.warn("[SocketRouting] Reply stream read failed", {
          scope: this.scope,
          reason: error instanceof Error ? error.name : "UnknownError",
        });
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
  }

  private async readReplyEntries(
    stream: string,
    cursor: string,
  ): Promise<Array<{ id: string; fields: Record<string, string> }>> {
    const response = await this.sendCommand([
      "XREAD",
      "BLOCK",
      "1000",
      "COUNT",
      "100",
      "STREAMS",
      stream,
      cursor,
    ], await this.getReplyReader());
    return this.parseStreamEntries(response);
  }

  private async processReplyEntry(
    stream: string,
    entry: { id: string; fields: Record<string, string> },
  ): Promise<void> {
    await this.sendCommand(["XDEL", stream, entry.id]);
    const invocationId = entry.fields.invocationId;
    if (!invocationId) return;

    const reply = await this.readReply(invocationId);
    if (reply) {
      this.resolveReplyWaiters(invocationId, reply);
    }
  }

  private resolveReplyWaiters(
    invocationId: string,
    reply: RoutedInvocationReply,
  ): void {
    for (const waiter of this.replyWaiters.get(invocationId) ?? []) {
      waiter.resolve(reply);
    }
  }

  private removeReplyWaiter(
    invocationId: string,
    waiter: {
      resolve: (reply: RoutedInvocationReply) => void;
      reject: (error: Error) => void;
    },
  ): void {
    const waiters = this.replyWaiters.get(invocationId);
    waiters?.delete(waiter);
    if (waiters?.size === 0) {
      this.replyWaiters.delete(invocationId);
    }
  }

  private async publishReply(
    invocationId: string,
    reply: RoutedInvocationReply,
  ): Promise<void> {
    await this.storeReply(invocationId, reply);
    await this.appendStream(this.replyStream(this.runtimeProfile.instanceId), {
      invocationId,
    });
  }

  private async storeReply(
    invocationId: string,
    reply: RoutedInvocationReply,
  ): Promise<void> {
    if (reply.machineSource) {
      const source = copyMachineRouteAddress(reply.machineSource);
      await this.storeReplyAt(this.machineReplyKey(invocationId, source), reply);
      if (reply.ok) {
        // A receipt is recoverable historically only through the durable result digest, not as a current-route reply.
        await this.storeReplyAt(this.machineResultReplyKey(invocationId, this.hashValue(reply.result)), reply);
      }
      return;
    }
    await this.storeReplyAt(this.invocationReplyKey(invocationId), reply);
  }

  private async storeReplyAt(key: string, reply: RoutedInvocationReply): Promise<void> {
    await this.sendCommand([
      'EVAL',
      'local old=redis.call("GET",KEYS[1]); if old then local ok,value=pcall(cjson.decode,old); if ok and value.ok==true then return 0 end end; redis.call("SET",KEYS[1],ARGV[1],"PX",ARGV[2]); return 1',
      '1',
      key,
      JSON.stringify(reply),
      String(this.streamRetentionMs),
    ]);
  }

  private async readReply(
    invocationId: string,
  ): Promise<RoutedInvocationReply | null> {
    const target = this.machineInvocations.get(invocationId);
    const current = target && this.machineAuthority ? await this.machineAuthority.resolve(target.targetId) : undefined;
    if (current?.kind === 'unavailable' || current && (current.kind === 'current-v3') !== target?.native) return null;
    if (current?.kind === 'current-v3') {
      if (current.dispatchState !== 'active' || current.handoverId !== null || current.commitId !== null) return null;
      return this.readMachineRouteReply(invocationId, current.address);
    }
    const raw = await this.sendCommand(['GET', this.invocationReplyKey(invocationId)]);
    if (typeof raw !== "string") {
      return null;
    }

    try {
      const reply = JSON.parse(raw) as RoutedInvocationReply;
      if (reply.machineSource || (current?.kind === 'legacy' &&
        (await this.machineAuthority!.resolve(target!.targetId)).kind !== 'legacy')) return null;
      return typeof reply.ok === "boolean" ? reply : null;
    } catch {
      return null;
    }
  }

  private async readMachineRouteReply(invocationId: string, address: MachineRouteAddress): Promise<RoutedInvocationReply | null> {
    const raw = await this.sendCommand(['GET', this.machineReplyKey(invocationId, address)]);
    if (typeof raw !== 'string') return null;
    try {
      const reply = JSON.parse(raw) as RoutedInvocationReply;
      if (typeof reply.ok !== 'boolean' || !reply.machineSource || !this.sameMachineAddress(address, reply.machineSource)) return null;
      await this.machineAuthority!.assertCurrent(address, 'dispatch');
      return reply;
    } catch { return null; }
  }

  private async readCompletedMachineReply(invocation: RoutedInvocationBeginResult, targetId: string): Promise<RoutedInvocationReply | null> {
    if (!invocation.resultHash || !/^[a-f0-9]{64}$/.test(invocation.resultHash)) return null;
    const current = await this.machineAuthority!.resolve(targetId);
    if (current.kind !== 'current-v3' || current.dispatchState !== 'active' || current.handoverId !== null || current.commitId !== null) return null;
    const raw = await this.sendCommand(['GET', this.machineResultReplyKey(invocation.invocationId, invocation.resultHash)]);
    if (typeof raw !== 'string') return null;
    try {
      const reply = JSON.parse(raw) as RoutedInvocationReply;
      if (reply.ok !== true || !reply.machineSource
        || copyMachineRouteAddress(reply.machineSource).connection.machineId !== targetId
        || this.hashValue(reply.result) !== invocation.resultHash) return null;
      // Current SQL authority authorizes recovery of the durable completed result; its historical source is never a dispatch owner.
      await this.machineAuthority!.assertCurrent(current.address, 'dispatch');
      return reply;
    } catch { return null; }
  }

  private machineReplyKey(invocationId: string, address: MachineRouteAddress): string {
    return this.invocationReplyKey(invocationId) + ':route:' + this.hashValue(copyMachineRouteAddress(address));
  }

  private machineResultReplyKey(invocationId: string, resultHash: string): string {
    return this.invocationReplyKey(invocationId) + ':result:' + resultHash;
  }

  private unwrapReply<T>(reply: RoutedInvocationReply, workspaceExpectation?: RoutedWorkspaceExpectation): T {
    if (reply.ok) {
      if (workspaceExpectation) assertWorkspaceSource(workspaceExpectation, reply.workspaceSource);
      return reply.result as T;
    }
    if (reply.errorCode === GUI_CONTROL_NOT_ADMITTED) throw new WorkspaceGuiControlNotAdmittedError();
    if (reply.errorCode === 'socket_authorization_unavailable') throw new SocketAuthorizationError('unavailable');
    if (reply.errorCode === 'socket_authorization_rejected') throw new SocketAuthorizationError('rejected');
    throw new Error(reply.errorCode ?? "routed_invocation_failed");
  }

  private toRoutedErrorCode(error: unknown): string {
    if (error instanceof WorkspaceGuiControlNotAdmittedError) return GUI_CONTROL_NOT_ADMITTED;
    if (error instanceof SocketAuthorizationError) return error.code;
    if (!(error instanceof Error)) {
      return "outcome_unknown";
    }
    if (error.message === "socket_owner_stale") {
      return "socket_owner_stale";
    }
    if (error.message.toLowerCase().includes("timed")) {
      return "timed_out";
    }
    return "outcome_unknown";
  }

  private async updateMetadataAfterDelivery(
    invocationId: string,
    status: RoutedInvocationStatus,
    result?: unknown,
    sanitizedErrorCode?: string,
  ): Promise<void> {
    try {
      await this.metadataStore?.update({
        invocationId,
        status,
        resultHash: result === undefined ? undefined : this.hashValue(result),
        sanitizedErrorCode,
        completedAt: new Date(),
      });
    } catch (error) {
      this.loggerService.warn("[SocketRouting] Invocation metadata update failed", {
        scope: this.scope,
        status,
        reason: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  private async appendStream(
    stream: string,
    fields: Readonly<Record<string, string>>,
    requestDeadlineAt?: number,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.scope === 'workspace-machine' && requestDeadlineAt !== undefined) {
      // Requesters on every instance share the same bound. XADD MAXLEN could evict unread work.
      const args = Object.entries(fields).flat();
      while (!this.stopped && Date.now() < requestDeadlineAt) {
        signal?.throwIfAborted();
        const accepted = await this.sendCommand(['EVAL', APPEND_MACHINE_REQUEST, '1', stream,
          String(requestDeadlineAt), String(this.streamRetentionMs), ...args]);
        if (accepted === 1) return;
        if (accepted !== 0) throw new Error('invocation_deadline_exceeded');
        await delay(Math.max(1, Math.min(25, requestDeadlineAt - Date.now())), undefined, { signal });
      }
      throw new Error('outcome_unknown');
    }
    const command = ["XADD", stream, "MAXLEN", "~", "1000", "*"];
    for (const [key, value] of Object.entries(fields)) {
      command.push(key, value);
    }
    await this.sendCommand(command);
    await this.sendCommand(["PEXPIRE", stream, String(this.streamRetentionMs)]);
  }

  private async readOwner(targetId: string): Promise<RedisOwnerRecord | null> {
    if (this.scope === 'workspace-machine' && this.machineAuthority) {
      const current = await this.machineAuthority.resolve(targetId);
      if (current.kind === 'unavailable') return null;
      if (current.kind === 'current-v3') {
        if (current.dispatchState !== 'active' || current.handoverId !== null || current.commitId !== null) return null;
        return { instanceId: current.address.ownerInstanceId, generation: current.address.connection.generation,
          machineAddress: current.address, dispatchState: current.dispatchState };
      }
    }
    return this.readRedisOwner(targetId);
  }

  private async readRedisOwner(targetId: string): Promise<RedisOwnerRecord | null> {
    const raw = await this.sendCommand(["GET", this.ownerKey(targetId)]);
    if (typeof raw !== "string") {
      return null;
    }

    try {
      const owner = JSON.parse(raw) as RedisOwnerRecord;
      return typeof owner.instanceId === "string" && owner.machineAddress === undefined && owner.dispatchState === undefined
        && Number.isSafeInteger(owner.generation)
        ? owner
        : null;
    } catch {
      return null;
    }
  }

  private async compareAndDelete(key: string, expected: string): Promise<void> {
    await this.sendCommand([
      "EVAL",
      "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0",
      "1",
      key,
      expected,
    ]);
  }

  private async compareAndExpire(
    key: string,
    expected: string,
    ttlMs: number,
  ): Promise<boolean> {
    const result = await this.sendCommand([
      "EVAL",
      "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end return 0",
      "1",
      key,
      expected,
      String(ttlMs),
    ]);
    return Number(result) === 1;
  }

  private async compareAndRelease(
    key: string,
    expected: string,
  ): Promise<boolean> {
    const result = await this.sendCommand([
      "EVAL",
      "local current = redis.call('GET', KEYS[1]); if not current then return 1 end; if current == ARGV[1] then redis.call('DEL', KEYS[1]); return 1 end; return 0",
      "1",
      key,
      expected,
    ]);
    return Number(result) === 1;
  }

  private parseStreamEntries(
    response: unknown,
  ): Array<{ id: string; fields: Record<string, string> }> {
    const entries: Array<{ id: string; fields: Record<string, string> }> = [];
    const streamEntryGroups = extractRedisStreamEntryGroups(response);
    for (const streamEntries of streamEntryGroups) {
      if (!Array.isArray(streamEntries)) {
        continue;
      }
      for (const rawEntry of streamEntries as unknown[][]) {
        const id = String(rawEntry[0]);
        const values = rawEntry[1];
        if (!Array.isArray(values)) {
          continue;
        }
        const fields: Record<string, string> = {};
        for (let index = 0; index + 1 < values.length; index += 2) {
          fields[String(values[index])] = String(values[index + 1]);
        }
        entries.push({ id, fields });
      }
    }
    return entries;
  }

  private async getRequestReader(): Promise<RedisConnection> {
    this.requestReader ??= this.createReader('request');
    if (!this.requestReader.isOpen) {
      await this.requestReader.connect();
    }
    return this.requestReader;
  }

  private async getReplyReader(): Promise<RedisConnection> {
    this.replyReader ??= this.createReader('reply');
    if (!this.replyReader.isOpen) {
      await this.replyReader.connect();
    }
    return this.replyReader;
  }

  private createReader(direction: 'request' | 'reply'): RedisConnection {
    const client = this.redisClientManager.getClient().duplicate() as RedisConnection;
    // Duplicates do not inherit the manager's error listener. Observe socket errors
    // before connecting; the read loop still owns retries and uncertain outcomes.
    client.on('error', (error: unknown) => {
      this.loggerService.warn('[SocketRouting] Redis reader connection error', {
        scope: this.scope, reader: direction,
        category: error instanceof Error ? error.name : 'UnknownError',
      });
    });
    return client;
  }

  private destroyRequestReader(): void {
    this.requestReader?.destroy();
    this.requestReader = undefined;
  }

  private destroyReplyReader(): void {
    this.replyReader?.destroy();
    this.replyReader = undefined;
  }

  private async sendCommand(
    command: string[],
    connection?: RedisConnection,
  ): Promise<unknown> {
    const client = connection ?? this.redisClientManager.getClient();
    if (this.configService.getString("cache.redis.mode") === "cluster") {
      const clusterClient = client as unknown as {
        sendCommand(
          firstKey: string | undefined,
          readonly: boolean,
          args: string[],
        ): Promise<unknown>;
      };
      return clusterClient.sendCommand(this.resolveFirstKey(command), false, command);
    }
    const standaloneClient = client as unknown as {
      sendCommand(args: string[]): Promise<unknown>;
    };
    return standaloneClient.sendCommand(command);
  }

  private resolveFirstKey(command: readonly string[]): string | undefined {
    const operation = command[0]?.toUpperCase();
    if (operation === "EVAL") {
      return command[3];
    }
    if (operation === "XREAD") {
      return command.at(-2);
    }
    return command[1];
  }

  private ownerKey(targetId: string): string {
    return `gaia:routing:${this.scope}:owner:${targetId}`;
  }

  private generationKey(targetId: string): string {
    return `gaia:routing:${this.scope}:generation:${targetId}`;
  }

  private invocationClaimKey(invocationId: string): string {
    return `gaia:routing:${this.scope}:invocation:${invocationId}`;
  }

  private invocationReplyKey(invocationId: string): string {
    return `gaia:routing:${this.scope}:reply:${invocationId}`;
  }

  private invocationCancellationKey(invocationId: string): string {
    return `gaia:routing:${this.scope}:cancelled:${invocationId}`;
  }

  private requestStream(instanceId: string): string {
    return `gaia:routing:${this.scope}:requests:${instanceId}`;
  }

  private replyStream(instanceId: string): string {
    return `gaia:routing:${this.scope}:replies:${instanceId}`;
  }

  private hashValue(value: unknown): string {
    return createHash("sha256")
      .update(JSON.stringify(value))
      .digest("hex");
  }
}

function safeDeliveryCause(error: unknown): { causeName: string; causeCode: string } {
  const cause = error instanceof SocketAuthorizationError ? error.cause : error;
  const names = new Set(['Error', 'TypeError', 'TimeoutError', 'AbortError', 'TokenExpiredError',
    'JsonWebTokenError', 'WorkspaceRunAuthenticationError', 'KnexTimeoutError', 'SqliteError']);
  const codes = new Set(['SQLITE_BUSY', 'SQLITE_LOCKED', '40001', '40P01', '08003', '08006', '57P01',
    'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT']);
  const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
  return { causeName: cause instanceof Error && names.has(cause.name) ? cause.name : 'OtherError',
    causeCode: typeof code === 'string' && codes.has(code) ? code : 'unclassified' };
}

function extractRedisStreamEntryGroups(response: unknown): unknown[] {
  if (Array.isArray(response)) {
    const groups: unknown[] = [];
    for (const streamResult of response) {
      if (Array.isArray(streamResult)) {
        groups.push(streamResult[1]);
      }
    }
    return groups;
  }
  if (response && typeof response === "object") {
    return Object.values(response as Record<string, unknown>);
  }
  return [];
}
