import type { ActionResponse } from "@gaia-framework/action-executor-core";
import type {
  DeviceArtifactCancelControlMessage,
  DeviceArtifactCompleteControlMessage,
  DeviceArtifactControlMessage,
  DeviceArtifactStartControlMessage,
  JsonObject,
  RealtimeMediaLeaseControlMessage,
  RealtimeMediaStartControlMessage,
  RealtimeMediaStopControlMessage,
  RealtimeMediaControlStatus,
  RealtimeMediaSessionState,
} from "@gaia-framework/connected-device-protocol";
import type {
  DeviceEventAcknowledgment,
  DeviceEventEnvelope,
  LocalAgentCapabilitySnapshot,
  LocalAgentHelloPayload,
} from "../runtime/types.js";

export type RuntimeTransportCloseHandler = (code?: number, reason?: string) => void;

export interface DeviceLifecycleChannel {
  sendHello(payload: LocalAgentHelloPayload): Promise<void>;
  sendHeartbeat(payload: JsonObject): Promise<void>;
  sendCapabilitySnapshot(snapshot: LocalAgentCapabilitySnapshot): Promise<void>;
  onRegistered(handler: (payload: JsonObject) => void | Promise<void>): void;
  onCapabilityAcknowledgment(handler: (payload: JsonObject) => void): void;
  onProtocolError(handler: (message: string) => void): void;
  onConnectivityChanged(handler: (connected: boolean) => void): void;
}

export interface DeviceEventChannel {
  send(event: DeviceEventEnvelope, signal?: AbortSignal): Promise<boolean>;
  onAcknowledgment(handler: (acknowledgment: DeviceEventAcknowledgment) => void): void;
}

export interface RuntimeDeviceCommand {
  id: string;
  action: string;
  payload?: Record<string, unknown>;
  commandHash?: string;
  expiresAt?: string;
}

export interface DeviceCommandChannel {
  onCommand(handler: (command: RuntimeDeviceCommand) => void | Promise<void>): void;
  onCancellation(handler: (commandId: string, commandHash: string) => void | Promise<void>): void;
  sendReceipt(commandId: string): Promise<void>;
  sendCancellationAcknowledgment(
    commandId: string,
    commandHash: string,
    status: "applied" | "already_terminal" | "not_active" | "conflict",
  ): Promise<void>;
  sendResult(response: ActionResponse, commandHash?: string, certainty?: "known" | "outcome_unknown"): Promise<void>;
}

export interface DeviceArtifactChannel {
  sendControl(message: DeviceArtifactStartControlMessage | DeviceArtifactCancelControlMessage | DeviceArtifactCompleteControlMessage): Promise<void>;
  sendChunk(frame: Uint8Array, transferId: string, sequence: number): Promise<void>;
  onControl(handler: (message: DeviceArtifactControlMessage) => void): void;
}

export interface DeviceRealtimeMediaChannel {
  onStart(handler: (message: RealtimeMediaStartControlMessage) => void | Promise<void>): void;
  onLease(handler: (message: RealtimeMediaLeaseControlMessage) => void | Promise<void>): void;
  onStop(handler: (message: RealtimeMediaStopControlMessage) => void | Promise<void>): void;
  sendStartAcknowledgment(
    sessionId: string,
    revision: number,
    controlHash: string,
    status: RealtimeMediaControlStatus,
  ): Promise<void>;
  sendState(
    sessionId: string,
    revision: number,
    state: RealtimeMediaSessionState,
    reason?: string,
  ): Promise<void>;
  sendStopAcknowledgment(sessionId: string, revision: number, status: RealtimeMediaControlStatus): Promise<void>;
}

export interface ConnectedDeviceTransportSession {
  readonly kind: "local_agent_websocket" | "mqtt";
  readonly lifecycle: DeviceLifecycleChannel;
  readonly events: DeviceEventChannel;
  readonly commands: DeviceCommandChannel;
  readonly artifacts: DeviceArtifactChannel;
  readonly realtimeMedia: DeviceRealtimeMediaChannel;
  readonly rawWebSocket?: import("ws").default;
  onClose(handler: RuntimeTransportCloseHandler): void;
  close(): Promise<void>;
}

export interface ConnectedDeviceRuntimeTransport {
  readonly kind: "local_agent_websocket" | "mqtt";
  connect(signal?: AbortSignal): Promise<ConnectedDeviceTransportSession>;
}
