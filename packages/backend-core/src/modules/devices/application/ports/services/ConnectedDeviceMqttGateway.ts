import type { ArtifactChunkFrame, JsonObject } from "@gaia-framework/connected-device-protocol";
import type { ConnectedDeviceCommand, ConnectedDeviceEvent } from "../../../domain/entities/ConnectedDevice.js";
import type {
  ArtifactChunkResult,
  ArtifactCommitResult,
  ArtifactStartResult,
} from "./ConnectedDeviceArtifactIngress.js";

export interface ConnectedDeviceMqttGateway {
  start(): Promise<void>;
  stop(): Promise<void>;
  readiness(): Readonly<{ ready: boolean; reason?: string }>;
}

export interface ConnectedDeviceMqttGatewayApplication {
  acceptHello(deviceId: string, payload: JsonObject): Promise<{ sessionId: string; deviceId: string }>;
  acceptHeartbeat(deviceId: string, payload: JsonObject): Promise<string>;
  acceptCapabilitySnapshot(deviceId: string, sessionId: string, payload: JsonObject): Promise<void>;
  acceptDisconnect(deviceId: string, sessionId: string): Promise<void>;
  resolveActiveSession(deviceId: string): Promise<string>;
  ingestEvent(
    deviceId: string,
    sessionId: string,
    payload: JsonObject,
  ): Promise<{ status: "accepted" | "duplicate" | "expired" | "rejected"; event?: ConnectedDeviceEvent }>;
  leaseCommands(limit?: number): Promise<ConnectedDeviceCommand[]>;
  leaseCommandCancellations(limit?: number): Promise<ConnectedDeviceCommand[]>;
  markCommandCancellationDispatched(commandId: string): Promise<boolean>;
  acceptCommandCancellationAcknowledgment(deviceId: string, input: {
    commandId: string;
    commandHash: string;
    status: "applied" | "already_terminal" | "not_active" | "conflict";
  }): Promise<void>;
  acceptCommandReceipt(deviceId: string, commandId: string): Promise<void>;
  acceptCommandResult(deviceId: string, input: {
    commandId: string;
    commandHash: string;
    certainty: "known" | "outcome_unknown";
    success: boolean;
    result?: unknown;
    error?: string;
  }): Promise<void>;
  startArtifact(deviceId: string, sessionId: string, payload: JsonObject): Promise<ArtifactStartResult>;
  acceptArtifactChunk(deviceId: string, sessionId: string, frame: ArtifactChunkFrame): Promise<ArtifactChunkResult>;
  completeArtifact(deviceId: string, sessionId: string, transferId: string): Promise<ArtifactCommitResult>;
  cancelArtifact(deviceId: string, sessionId: string, transferId: string): Promise<void>;
}

export interface ConnectedDeviceMqttGatewayFactoryRuntime {
  readonly configuration: Readonly<{
    internalBrokerUrl: string;
    topicRoot: string;
    keepAliveSeconds: number;
    sessionExpirySeconds: number;
    maximumPacketBytes: number;
    artifactChunkBytes: number;
  }>;
  readonly gateway: ConnectedDeviceMqttGatewayApplication;
}

export type ConnectedDeviceMqttGatewayFactory = (
  runtime: ConnectedDeviceMqttGatewayFactoryRuntime,
) => ConnectedDeviceMqttGateway | Promise<ConnectedDeviceMqttGateway>;

export class ConnectedDeviceMqttGatewayFactoryRegistry {
  private factory?: ConnectedDeviceMqttGatewayFactory;

  register(factory: ConnectedDeviceMqttGatewayFactory): void {
    if (this.factory === factory) return;
    if (this.factory) throw new Error("An MQTT connected-device gateway factory is already registered");
    this.factory = factory;
  }

  get(): ConnectedDeviceMqttGatewayFactory | undefined {
    return this.factory;
  }
}
