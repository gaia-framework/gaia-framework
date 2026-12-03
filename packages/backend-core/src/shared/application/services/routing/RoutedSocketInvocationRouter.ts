import type { MachineChannelConnectionFence } from '@gaia-framework/workspace-machine-protocol';
import type { MachineRouteAddress, MachineRoutedConnectionAuthority } from './MachineRoutedConnectionAuthority.js';
import type { WorkspaceGuiDeliveryRequest } from '../workspaces/desktop/WorkspaceGuiDeliveryAuthorization.js';
import { SocketWrapper } from "../../../types/SocketWrapper.js";

/** Initial-only exact physical route capability. No renewal, hosted-power or transition controls. */
export interface RoutedMachineSlots {
  readyMachineSlots(): Promise<void>;
  bindMachineAuthority(authority: MachineRoutedConnectionAuthority): void;
  bindMachineMetadata(store: RoutedInvocationMetadataStore): void;
  prepareMachineSlot(connection: MachineChannelConnectionFence, socket: SocketWrapper): Promise<MachineRouteAddress>;
  retireMachineSlot(expected: MachineRouteAddress): Promise<void>;
}

export interface RoutedWorkspaceExpectation {
  readonly workspaceId: string;
  readonly userId: string;
  readonly parentRunId: string;
  readonly generation: number;
}

export interface RoutedSocketInvocationRequest {
  readonly targetId: string;
  readonly action: string;
  readonly payload?: unknown;
  readonly timeoutMs: number;
  readonly workspaceExpectation?: RoutedWorkspaceExpectation;
  /** Versioned backend-only GUI admission; never forwarded to the guest. */
  readonly workspaceGuiDelivery?: WorkspaceGuiDeliveryRequest;
  /** Opaque new-checkpoint-claim custody, consumed locally and never sent to a guest or Redis. */
  readonly workspaceGuiFreshClaim?: object;
  /** Backend owner capability; only capable owners may receive this fresh admission. */
  readonly guiActivityAdmission?: 1;
  readonly idempotencyKey?: string;
  /** Only journal-backed workspace actions may redeliver the same ID after reconnect. */
  readonly replayOnReconnect?: boolean;
  /** Transient caller cancellation. This value is never serialized or persisted. */
  readonly abortSignal?: AbortSignal;
}

export interface RoutedSocketCloseRequest {
  readonly targetId: string;
  readonly code?: number;
  readonly reason?: string;
  readonly timeoutMs: number;
}

export type RoutedSocketScope = 'connected-device' | 'workspace-runner' | 'workspace-machine' | 'bot-delivery';

export interface RoutedSocketInvocationRouter {
  readonly machineSlots?: RoutedMachineSlots;
  /** Current server-registered physical private GUI connection, independent of guest reply contents. */
  hasCurrentPrivateGuiConnection?(targetId: string, connectionId: string): Promise<boolean>;
  register(targetId: string, socket: SocketWrapper): Promise<number>;
  unregister(targetId: string, socket?: SocketWrapper): Promise<boolean>;
  isConnected(targetId: string): Promise<boolean>;
  invoke<T = unknown>(request: RoutedSocketInvocationRequest): Promise<T>;
  close(request: RoutedSocketCloseRequest): Promise<void>;
  stop(): Promise<void>;
}

export type ConnectedDeviceCommandRouter = RoutedSocketInvocationRouter;

export type WorkspaceRunnerInvocationRouter = RoutedSocketInvocationRouter;

export type WorkspaceMachineInvocationRouter = RoutedSocketInvocationRouter;

export type BotDeliveryInvocationRouter = RoutedSocketInvocationRouter;

export type RoutedInvocationStatus =
  | "pending"
  | "dispatched"
  | "succeeded"
  | "failed"
  | "timed_out"
  | "outcome_unknown";

export interface RoutedInvocationBeginResult {
  readonly created: boolean;
  readonly invocationId: string;
  readonly requestHash: string;
  readonly status: RoutedInvocationStatus;
  readonly deadlineAt: Date;
  /** Durable successful receipt digest; never an authorization grant. */
  readonly resultHash?: string;
  readonly sanitizedErrorCode?: string;
}

export interface WorkspaceGuiDispatchIdentity {
  readonly invocationId: string; readonly targetId: string; readonly action: string; readonly requestHash: string;
}

export interface RoutedInvocationMetadataStore {
  begin(input: {
    readonly invocationId: string;
    readonly targetId: string;
    readonly action: string;
    readonly idempotencyKey: string;
    readonly requestHash: string;
    readonly ownerGeneration: number;
    readonly deadlineAt: Date;
    readonly freshGuiActivity?: true;
  }): Promise<RoutedInvocationBeginResult>;
  enterGuiActivityDispatch?(input: WorkspaceGuiDispatchIdentity): Promise<boolean>;
  refuseOriginalGuiActivity?(input: WorkspaceGuiDispatchIdentity): Promise<boolean>;
  update(input: {
    readonly invocationId: string;
    readonly status: RoutedInvocationStatus;
    readonly resultHash?: string;
    readonly sanitizedErrorCode?: string;
    readonly completedAt?: Date;
  }): Promise<void>;
}
